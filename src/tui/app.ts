/**
 * TUI application state machine. Terminal I/O lives in main.ts; everything here
 * is deterministic and can be driven by tests (submitInput / handleKey) without
 * a real TTY.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig, SyncRunRecord } from '../shared/types.js';
import { getDashboardSummary } from '../server/db/repositories.js';
import { getCompletions, type CompletionItem } from './commands/completions.js';
import {
  executeCommand,
  type ChooserItem,
  type CommandContext,
  type FinancialChooser,
} from './commands/handlers.js';
import { parseCommandLine } from './commands/parse.js';
import { getCommand } from './commands/registry.js';
import { kv, text, type OutputBlock, type TableBlock } from './render/blocks.js';
import type { ChartBlock } from './render/chart.js';
import type {
  HeaderInfo,
  LayoutResult,
  LayoutState,
  PagerState,
  ScreenLink,
  ScrollbarGeometry,
  TranscriptEntry,
} from './render/layout.js';
import { openInDefaultBrowser } from './open.js';
import type { ColorScheme } from './render/theme.js';

export interface KeyInput {
  sequence?: string;
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
}

export interface TuiAppOptions {
  db: DatabaseSync;
  config: AppConfig;
  projectRoot: string;
  colorScheme?: ColorScheme;
  offline?: boolean;
  /** initial transcript override (tests) */
  welcome?: boolean;
  /** override for opening links in tests */
  openUrl?: (url: string) => void;
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function formatLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ');
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export class TuiApp {
  readonly db: DatabaseSync;
  readonly config: AppConfig;
  readonly projectRoot: string;
  readonly colorScheme: ColorScheme;
  readonly offline: boolean;
  private readonly opener: (url: string) => void;
  private lastLinks: ScreenLink[] = [];
  private chooser: {
    flow: FinancialChooser;
    step: 'statement' | 'period' | 'view';
    selected: number;
    picks: { statement?: string; period?: string; view?: string };
  } | null = null;
  /** Latest output table with `pagination`; ←/→ flip its page when the input is empty (Shift+←/→ while a chart owns the arrows). */
  private activePagedTable: { block: TableBlock; page: number; pageCount: number } | null = null;
  /** Latest /stock chart block; ←/→ cycle its modes when the input is empty. */
  private activeChart: ChartBlock | null = null;

  transcript: TranscriptEntry[] = [];
  input = '';
  /** cursor in Unicode code points */
  cursor = 0;
  scrollOffset = 0;
  completions: CompletionItem[] = [];
  popupIndex = 0;
  popupDismissed = false;
  busy: { label: string; percent: number | null } | null = null;
  spinnerIdx = 0;
  pager: PagerState | null = null;
  shouldQuit = false;

  headerLeft = 'consensus_monitor';
  headerRight = '';

  onUpdate?: () => void;

  // info from the last layout pass, used by paging keys
  private lastHeight = 30;
  private lastMaxScroll = 0;
  private lastPagerMode = false;
  private lastScrollbar: ScrollbarGeometry | null = null;
  /** Active mouse drag on the transcript scrollbar (grab offset in rows). */
  private scrollbarDrag: { grabOffset: number } | null = null;

  constructor(opts: TuiAppOptions) {
    this.db = opts.db;
    this.config = opts.config;
    this.projectRoot = opts.projectRoot;
    this.colorScheme = opts.colorScheme ?? opts.config.ui.colorScheme ?? 'cn';
    this.offline = Boolean(opts.offline);
    this.opener = opts.openUrl ?? openInDefaultBrowser;
    this.refreshHeader();
    if (opts.welcome !== false) this.seedWelcome();
  }

  private context(): CommandContext {
    return {
      db: this.db,
      colorScheme: this.colorScheme,
      projectRoot: this.projectRoot,
      offline: this.offline,
      progress: (label, percent) => {
        if (this.busy) {
          this.busy = { label, percent };
        }
        this.emit();
      },
    };
  }

  private emit(): void {
    this.onUpdate?.();
  }

  refreshHeader(): void {
    try {
      const summary = getDashboardSummary(this.db);
      const t = summary.totalStocks;
      const sync = summary.lastSync;
      let syncText = '尚未同步';
      if (sync) {
        const when = formatLocalDateTime(sync.finishedAt || sync.startedAt);
        const mark = sync.status === 'success' ? '成功' : sync.status === 'partial' ? '部分成功' : sync.status === 'failed' ? '失败' : '进行中';
        syncText = `上次同步 ${when} ${mark}`;
      }
      const parts = [`A股 ${t.CN}`, `港股 ${t.HK}`];
      if (t.US > 0 || this.config.markets.us.enabled) parts.push(`美股 ${t.US}`);
      parts.push(`关注池 ${summary.watchlistCount}`);
      parts.push(syncText);
      this.headerRight = parts.join(' · ');
    } catch {
      this.headerRight = '';
    }
  }

  private seedWelcome(): void {
    const blocks: OutputBlock[] = [];
    blocks.push(text('一致预期监控 · 终端交互界面', 'title'));
    blocks.push(text('输入 / 唤起命令，Tab 补全；命令旁均有中文注释。输入 /help 查看完整速查表，/quit 或 Ctrl+C 退出。', 'muted'));
    try {
      const summary = getDashboardSummary(this.db);
      const t = summary.totalStocks;
      const sync = summary.lastSync;
      const syncText = sync
        ? `${formatLocalDateTime(sync.finishedAt || sync.startedAt)} · ${
            sync.status === 'success' ? '成功' : sync.status === 'partial' ? '部分成功' : sync.status === 'failed' ? '失败' : '进行中'
          }`
        : '尚未同步';
      const items: Array<[string, string]> = [
        ['已覆盖标的', `A股 ${t.CN} 家 · 港股 ${t.HK} 家${t.US ? ` · 美股 ${t.US} 家` : ''}`],
        ['关注池', `${summary.watchlistCount} 只标的`],
        ['最新同步', syncText],
        ['数据口径', '与 Web 看板共用相同数据源'],
      ];
      blocks.push(kv(items, '数据概览'));
      if (t.CN === 0 && t.HK === 0) {
        blocks.push(text('数据库暂无一致预期数据，先执行 /sync 同步后再查询。', 'warning'));
      }
    } catch {
      // ignore header stats failure
    }
    blocks.push(text('快捷入口', 'title'));
    blocks.push({
      type: 'table',
      columns: [{ header: '命令', maxWidth: 30 }, { header: '用途' }],
      rows: [
        ['/radar --window 7 --market CN', '一致预期异动榜（1/7/30 日窗口，支持 --page 分页）'],
        ['/stock 600519', '个股档案：多财年一致预期、评级、目标价与逐券商研报'],
        ['/watch add 600519 00700', '维护关注池（关注池标的在 /radar 中无门槛全显）'],
        ['/events --rating upgrade', '券商评级变动与最新研报动态流'],
        ['/index 沪深300', '查看核心指数当前成分股与权重（20 个 CN/HK/US 指数）'],
        ['/financial 00700', '公司财报：先选表 → 选报告期 → 利润表/现金流量表可选累计或单期'],
        ['/sync', '同步一致预期数据（实时进度条）'],
      ],
      footnote: '滚轮 / 拖拽右侧滚动条 / PgUp / PgDn 滚动输出；↑↓ 选择补全候选；/stock 走势图 ←/→ 切换、研报表格 Shift+←/→ 翻页；Ctrl+L 清屏。',
    });
    this.transcript.push({ kind: 'blocks', blocks });
  }

  isBusy(): boolean {
    return this.busy !== null;
  }

  tickSpinner(): void {
    this.spinnerIdx = (this.spinnerIdx + 1) % SPINNER_FRAMES.length;
  }

  noteLayout(layout: LayoutResult, height: number, pagerMode: boolean): void {
    this.lastMaxScroll = layout.maxScroll;
    this.lastHeight = height;
    this.lastPagerMode = pagerMode;
    this.lastLinks = layout.links ?? [];
    this.lastScrollbar = layout.scrollbar ?? null;
    // When the transcript contains several paginated tables (e.g. /analyst),
    // ←/→ page the table currently visible on screen. Keep the current table
    // while it remains visible; if it scrolled out of view, focus the lowest
    // visible paginated table. The pager mode handles its own keys.
    if (!pagerMode && layout.visiblePagedTables && layout.visiblePagedTables.length > 0) {
      const visible = layout.visiblePagedTables;
      const stillVisible = this.activePagedTable && visible.includes(this.activePagedTable.block);
      if (!stillVisible) {
        const block = visible[visible.length - 1];
        if (block.pagination) {
          const pageSize = Math.max(1, Math.round(block.pagination.pageSize));
          const pageCount = Math.max(1, Math.ceil(block.rows.length / pageSize));
          this.activePagedTable = {
            block,
            page: Math.max(0, Math.min(pageCount - 1, block.page ?? 0)),
            pageCount,
          };
        }
      }
    }
  }

  /** Register the last paginated table in a fresh output so ←/→ can flip pages. */
  private registerPagedTable(blocks: OutputBlock[]): void {
    this.activePagedTable = null;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if (b.type !== 'table' || !b.pagination) continue;
      const pageSize = Math.max(1, Math.round(b.pagination.pageSize));
      const pageCount = Math.max(1, Math.ceil(b.rows.length / pageSize));
      const page = Math.max(0, Math.min(pageCount - 1, b.page ?? 0));
      b.page = page;
      this.activePagedTable = { block: b, page, pageCount };
      return;
    }
  }

  /** Register the last chart block in a fresh output so ←/→ can switch modes. */
  private registerChart(blocks: OutputBlock[]): void {
    this.activeChart = null;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if (b.type !== 'chart') continue;
      this.activeChart = b;
      return;
    }
  }

  getLayoutState(width: number, height: number): LayoutState {
    const header: HeaderInfo = { left: this.headerLeft, right: this.headerRight };
    return {
      width,
      height,
      header,
      transcript: this.transcript,
      scrollOffset: this.scrollOffset,
      input: this.input,
      cursor: this.cursor,
      popup: this.completions.length > 0 && !this.popupDismissed ? this.completions : null,
      popupIndex: this.popupIndex,
      busy: this.busy,
      spinner: SPINNER_FRAMES[this.spinnerIdx],
      pager: this.pager,
      chooser: this.chooserView(),
    };
  }

  // ------------------------------------------------------------ chooser

  private chooserItems(): ChooserItem[] {
    const c = this.chooser;
    if (!c) return [];
    if (c.step === 'statement') return c.flow.statements;
    if (c.step === 'period') return c.flow.periods;
    return c.flow.views;
  }

  private chooserTitle(): string {
    const c = this.chooser;
    if (!c) return '';
    if (c.step === 'statement') return '① 选择报表';
    if (c.step === 'period') return '② 选择报告期';
    return '③ 选择口径（累计 / 单期）';
  }

  private chooserView() {
    const c = this.chooser;
    if (!c) return null;
    const items = this.chooserItems().map((it) => ({
      label: it.label,
      insertText: it.value,
      description: it.description,
      kind: 'value' as const,
    }));
    return { title: this.chooserTitle(), items, selectedIndex: c.selected };
  }

  /** Open the /financial step picker (statement → period → view). */
  openChooser(flow: FinancialChooser): void {
    this.chooser = { flow, step: 'statement', selected: 0, picks: {} };
  }

  private finishChooser(): 'render' {
    const c = this.chooser;
    this.chooser = null;
    if (!c) return 'noop' as never;
    const statement = c.picks.statement || 'income';
    const period = c.picks.period || '';
    const view = c.picks.view || 'cumulative';
    const positional = c.flow.positional.includes(' ')
      ? `"${c.flow.positional.replace(/"/g, '\\"')}"`
      : c.flow.positional;
    const raw = `/financial ${positional} --statement ${statement} --period ${period} --view ${view}`;
    void this.submitInput(raw);
    return 'render';
  }

  private handleChooserKey(name: string, sequence: string): 'render' | 'noop' {
    const c = this.chooser;
    if (!c) return 'noop';
    const items = this.chooserItems();
    if (name === 'escape' || sequence === 'q') {
      this.chooser = null;
      return 'render';
    }
    if (name === 'up' || sequence === 'k') {
      c.selected = Math.max(0, c.selected - 1);
      return 'render';
    }
    if (name === 'down' || sequence === 'j') {
      c.selected = Math.min(Math.max(0, items.length - 1), c.selected + 1);
      return 'render';
    }
    if (name === 'return' || name === 'enter') {
      const pick = items[c.selected];
      if (!pick) return 'noop';
      if (c.step === 'statement') {
        c.picks.statement = pick.value;
        c.step = 'period';
        c.selected = 0;
        return 'render';
      }
      if (c.step === 'period') {
        c.picks.period = pick.value;
        if (c.picks.statement === 'balance') return this.finishChooser();
        c.step = 'view';
        c.selected = 0;
        return 'render';
      }
      c.picks.view = pick.value;
      return this.finishChooser();
    }
    return 'noop';
  }

  // ------------------------------------------------------------ editing

  private chars(): string[] {
    return Array.from(this.input);
  }

  private setInput(textValue: string, cursor?: number): void {
    this.input = textValue;
    const len = Array.from(textValue).length;
    this.cursor = cursor === undefined ? len : Math.max(0, Math.min(cursor, len));
    this.afterInputChange();
  }

  private afterInputChange(): void {
    this.popupDismissed = false;
    this.popupIndex = 0;
    this.refreshCompletions();
  }

  private refreshCompletions(): void {
    if (this.popupDismissed) {
      this.completions = [];
      return;
    }
    this.completions = getCompletions(this.input, this.cursor);
    if (this.completions.length === 0) {
      this.popupIndex = 0;
    } else if (this.popupIndex >= this.completions.length) {
      this.popupIndex = this.completions.length - 1;
    }
  }

  setInputForTest(value: string): void {
    this.setInput(value);
  }

  private insertText(raw: string): void {
    const clean = raw.replace(/[\r\n\t]+/g, ' ');
    if (!clean) return;
    const arr = Array.from(clean);
    const chars = this.chars();
    chars.splice(this.cursor, 0, ...arr);
    this.setInput(chars.join(''), this.cursor + arr.length);
  }

  private backspace(): void {
    const chars = this.chars();
    if (this.cursor <= 0) return;
    chars.splice(this.cursor - 1, 1);
    this.setInput(chars.join(''), this.cursor - 1);
  }

  private deleteForward(): void {
    const chars = this.chars();
    if (this.cursor >= chars.length) return;
    chars.splice(this.cursor, 1);
    this.setInput(chars.join(''), this.cursor);
  }

  private deleteWordBefore(): void {
    if (this.cursor <= 0) return;
    const chars = this.chars();
    let i = this.cursor;
    while (i > 0 && /\s/.test(chars[i - 1])) i--;
    while (i > 0 && !/\s/.test(chars[i - 1])) i--;
    chars.splice(i, this.cursor - i);
    this.setInput(chars.join(''), i);
  }

  private applyCompletion(item: CompletionItem): void {
    // Argument hint prompts are informational only — never insert placeholder text.
    if (item.kind === 'hint') return;
    const before = this.chars().slice(0, this.cursor).join('');
    const m = before.match(/(\S*)$/);
    const current = m ? m[1] : '';
    const start = this.cursor - Array.from(current).length;
    const chars = this.chars();
    const insert = Array.from(item.insertText);
    chars.splice(start, this.cursor - start, ...insert);
    this.setInput(chars.join(''), start + insert.length);
  }

  /**
   * Enter auto-applies the highlighted completion only when the user is in the
   * middle of a partially typed token. With an empty token (e.g. right after a
   * Tab-completed command, when the popup previews flags) Enter submits instead.
   */
  private shouldAutoCompleteOnEnter(): boolean {
    if (this.completions.length === 0) return false;
    const item = this.completions[this.popupIndex];
    if (!item) return false;
    const before = this.chars().slice(0, this.cursor).join('');
    const m = before.match(/(\S*)$/);
    const current = m ? m[1] : '';
    if (current === '') return false;
    return current !== item.label;
  }

  // ------------------------------------------------------------ pager

  openPager(title: string, blocks: OutputBlock[]): void {
    this.pager = { title, blocks, offset: 0 };
  }

  closePager(): void {
    this.pager = null;
  }

  private handlePagerKey(key: KeyInput, sequence: string): boolean {
    const pager = this.pager;
    if (!pager) return false;
    const page = Math.max(1, this.lastHeight - 4);
    const maxOff = this.lastMaxScroll;
    const name = key.name;
    if (name === 'escape' || sequence === 'q' || sequence === 'Q') {
      this.closePager();
      return true;
    }
    if (name === 'right') {
      pager.offset = Math.min(maxOff, pager.offset + page);
      return true;
    }
    if (name === 'left') {
      pager.offset = Math.max(0, pager.offset - page);
      return true;
    }
    if (name === 'space' || name === 'return' || name === 'pagedown' || sequence === 'j') {
      pager.offset = Math.min(maxOff, pager.offset + page);
      return true;
    }
    if (name === 'pageup' || sequence === 'b' || sequence === 'k') {
      pager.offset = Math.max(0, pager.offset - (sequence === 'k' ? 1 : page));
      return true;
    }
    if (sequence === 'J') {
      pager.offset = Math.min(maxOff, pager.offset + 1);
      return true;
    }
    if (sequence === 'g') {
      pager.offset = 0;
      return true;
    }
    if (sequence === 'G') {
      pager.offset = maxOff;
      return true;
    }
    return true; // swallow other keys while pager is open
  }

  // ------------------------------------------------------------ scrolling

  /** Scroll the transcript (positive = older/up) or the pager. */
  scrollBy(lines: number): 'render' | 'noop' {
    if (lines === 0) return 'noop';
    if (this.pager) {
      const maxOff = this.lastMaxScroll;
      const prev = this.pager.offset;
      const next = Math.max(0, Math.min(maxOff, prev - lines));
      this.pager.offset = next;
      return next === prev ? 'noop' : 'render';
    }
    const prev = this.scrollOffset;
    const next = Math.max(0, Math.min(this.lastMaxScroll, prev + lines));
    this.scrollOffset = next;
    return next === prev ? 'noop' : 'render';
  }

  /** Mouse wheel: wheelUp scrolls toward older output, wheelDown toward the latest. */
  handleMouse(kind: 'wheelUp' | 'wheelDown'): 'render' | 'noop' {
    this.scrollbarDrag = null;
    return this.scrollBy(kind === 'wheelUp' ? 3 : -3);
  }

  /** Left mouse press at 0-based (col, row): scrollbar drag start or open a linked report title. */
  handleClick(col: number, row: number): 'render' | 'noop' {
    const sb = this.lastScrollbar;
    if (sb && col === sb.col && row >= sb.top && row < sb.top + sb.height) {
      const localRow = row - sb.top;
      const onThumb = localRow >= sb.thumbTop && localRow < sb.thumbTop + sb.thumbHeight;
      this.scrollbarDrag = {
        grabOffset: onThumb ? localRow - sb.thumbTop : Math.max(0, Math.floor(sb.thumbHeight / 2)),
      };
      // Clicking the empty track jumps the thumb centre to the pointer and begins dragging.
      return onThumb ? 'noop' : this.applyScrollbarDrag(row);
    }
    this.scrollbarDrag = null;
    const hit = this.lastLinks.find((l) => l.row === row && col >= l.colStart && col < l.colEnd);
    if (!hit) return 'noop';
    try {
      this.opener(hit.url);
      return 'noop';
    } catch (err) {
      this.transcript.push({
        kind: 'blocks',
        blocks: [text(`打开链接失败：${err instanceof Error ? err.message : String(err)}`, 'error')],
      });
      this.scrollOffset = 0;
      return 'render';
    }
  }

  /** Mouse drag with the left button held: move the scrollbar thumb to the pointer row. */
  handleDrag(_col: number, row: number): 'render' | 'noop' {
    if (!this.scrollbarDrag) return 'noop';
    return this.applyScrollbarDrag(row);
  }

  /** Left mouse button released: stop scrollbar dragging. */
  handleMouseUp(): 'render' | 'noop' {
    this.scrollbarDrag = null;
    return 'noop';
  }

  private applyScrollbarDrag(row: number): 'render' | 'noop' {
    const sb = this.lastScrollbar;
    const drag = this.scrollbarDrag;
    if (!sb || !drag || sb.maxScroll <= 0) return 'noop';
    const maxThumbTop = sb.height - sb.thumbHeight;
    if (maxThumbTop <= 0) return 'noop';
    const localRow = Math.max(0, Math.min(sb.height - 1, row - sb.top));
    const thumbTop = Math.max(0, Math.min(maxThumbTop, localRow - drag.grabOffset));
    // Scrollbar maps top = oldest (offset maxScroll), bottom = latest (offset 0).
    const start = Math.round((thumbTop / maxThumbTop) * sb.maxScroll);
    const next = Math.max(0, Math.min(this.lastMaxScroll, sb.maxScroll - start));
    const prev = this.scrollOffset;
    this.scrollOffset = next;
    return next === prev ? 'noop' : 'render';
  }

  // ------------------------------------------------------------ keys

  /** Returns 'quit' when the app should exit; otherwise 'render'. */
  handleKey(key: KeyInput): 'quit' | 'render' | 'noop' {
    const sequence = key.sequence ?? '';
    const name = key.name;

    if (key.ctrl && (name === 'c' || sequence === '\x03')) {
      this.shouldQuit = true;
      return 'quit';
    }

    if (this.chooser) {
      return this.handleChooserKey(name || '', sequence);
    }

    if (this.pager) {
      const handled = this.handlePagerKey(key, sequence);
      return handled ? 'render' : 'noop';
    }

    if (this.busy) {
      // Input is locked while a command is running, but scrolling stays available
      if (name === 'pageup') return this.scrollBy(Math.max(1, this.lastHeight - 7));
      if (name === 'pagedown') return this.scrollBy(-Math.max(1, this.lastHeight - 7));
      return 'noop';
    }

    // Page keys scroll the transcript; vertical line scrolling is handled by the mouse wheel.
    if (name === 'pageup') return this.scrollBy(Math.max(1, this.lastHeight - 7));
    if (name === 'pagedown') return this.scrollBy(-Math.max(1, this.lastHeight - 7));

    if (key.ctrl && name === 'l') {
      this.transcript = [];
      this.scrollOffset = 0;
      this.activePagedTable = null;
      this.activeChart = null;
      this.chooser = null;
      return 'render';
    }

    if (name === 'escape') {
      if (this.completions.length > 0 && !this.popupDismissed) {
        this.popupDismissed = true;
        this.completions = [];
        return 'render';
      }
      if (this.input !== '') {
        this.setInput('', 0);
        return 'render';
      }
      return 'noop';
    }

    if (name === 'return' || name === 'enter') {
      if (this.completions.length > 0 && !this.popupDismissed && this.shouldAutoCompleteOnEnter()) {
        this.applyCompletion(this.completions[this.popupIndex]);
        return 'render';
      }
      void this.submitInput();
      return 'render';
    }

    if (name === 'tab') {
      if (this.completions.length === 0) {
        this.popupDismissed = false;
        this.refreshCompletions();
      }
      if (this.completions.length > 0) {
        this.applyCompletion(this.completions[this.popupIndex]);
      }
      return 'render';
    }

    // ↑/↓ select among the completion candidates (commands / flags / values)
    // shown for the current input. History recall was removed; without an open
    // popup these keys do nothing and no longer scroll the transcript.
    if (name === 'up' || name === 'down') {
      const popupActive = this.completions.length > 0 && !this.popupDismissed;
      if (!popupActive) return 'noop';
      const delta = name === 'up' ? -1 : 1;
      const total = this.completions.length;
      // Wrap around both ends: ↑ at the top goes to the bottom, ↓ at the bottom goes to the top.
      this.popupIndex = ((this.popupIndex + delta) % total + total) % total;
      return 'render';
    }

    // Left/right arrows while the input is empty: switch the active stock chart
    // (plain arrows, wrapping around), or flip the latest paged table. When a
    // chart owns the plain arrows, Shift+←/→ flips the table instead.
    if (!key.ctrl && !key.meta && (name === 'left' || name === 'right') && this.input === '') {
      const dir = name === 'right' ? 1 : -1;
      const chart = this.activeChart;
      const chartSwitchable = Boolean(chart && chart.modes.length > 1);
      if (chart && chartSwitchable && !key.shift) {
        const total = chart.modes.length;
        chart.activeIndex = ((chart.activeIndex + dir) % total + total) % total;
        return 'render';
      }
      const pt = this.activePagedTable;
      if (pt && pt.pageCount > 1 && (key.shift || !chartSwitchable)) {
        // Both ends wrap: next on the last page goes to page 1, previous on page 1 goes to the last page.
        const next =
          dir > 0
            ? pt.page + 1 >= pt.pageCount
              ? 0
              : pt.page + 1
            : pt.page - 1 < 0
              ? pt.pageCount - 1
              : pt.page - 1;
        if (next === pt.page) return 'noop';
        pt.page = next;
        pt.block.page = next;
        return 'render';
      }
    }
    if (name === 'left') {
      this.cursor = Math.max(0, this.cursor - 1);
      this.refreshCompletions();
      return 'render';
    }
    if (name === 'right') {
      this.cursor = Math.min(this.chars().length, this.cursor + 1);
      this.refreshCompletions();
      return 'render';
    }
    if (name === 'home') {
      this.cursor = 0;
      this.refreshCompletions();
      return 'render';
    }
    if (name === 'end') {
      this.cursor = this.chars().length;
      this.refreshCompletions();
      return 'render';
    }

    if (key.ctrl && name === 'a') {
      this.cursor = 0;
      return 'render';
    }
    if (key.ctrl && name === 'e') {
      this.cursor = this.chars().length;
      return 'render';
    }
    if (key.ctrl && name === 'u') {
      const chars = this.chars();
      chars.splice(0, this.cursor);
      this.setInput(chars.join(''), 0);
      return 'render';
    }
    if (key.ctrl && name === 'k') {
      const chars = this.chars();
      chars.splice(this.cursor);
      this.setInput(chars.join(''), this.cursor);
      return 'render';
    }
    if (key.ctrl && name === 'w') {
      this.deleteWordBefore();
      return 'render';
    }

    if (name === 'backspace') {
      this.backspace();
      return 'render';
    }
    if (name === 'delete') {
      this.deleteForward();
      return 'render';
    }

    // Printable input (including pasted chunks and CJK/IME input)
    if (!key.ctrl && !key.meta && sequence) {
      // Filter out pure terminal escape sequences / function keys without a name
      if (sequence.startsWith('\x1b')) return 'noop';
      const cleaned = sequence.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
      if (cleaned) {
        this.insertText(cleaned);
        return 'render';
      }
    }
    return 'noop';
  }

  // ------------------------------------------------------------ submit

  /** Parse + execute whatever is in the input box (also used directly by tests). */
  async submitInput(rawOverride?: string): Promise<void> {
    const raw = rawOverride !== undefined ? rawOverride : this.input;
    if (!raw.trim()) return;

    this.input = '';
    this.cursor = 0;
    this.completions = [];
    this.popupDismissed = false;
    this.popupIndex = 0;
    this.scrollOffset = 0;
    this.activePagedTable = null;
    this.activeChart = null;
    this.transcript.push({ kind: 'echo', text: raw });
    this.emit();

    const parsed = parseCommandLine(raw);
    if (!parsed.ok) {
      this.transcript.push({ kind: 'blocks', blocks: [text(parsed.error, 'error')] });
      this.scrollOffset = 0;
      this.emit();
      return;
    }

    this.busy = { label: `正在执行 /${parsed.value.def.name}...`, percent: null };
    this.emit();
    try {
      const outcome = await executeCommand(this.context(), parsed.value);
      this.busy = null;
      if (outcome.clear) {
        this.transcript = [];
        this.scrollOffset = 0;
        this.activeChart = null;
        this.refreshHeader();
        this.emit();
        return;
      }
      if (outcome.quit) {
        this.shouldQuit = true;
        this.emit();
        return;
      }
      if (outcome.chooser) {
        if (outcome.blocks.length > 0) {
          this.transcript.push({ kind: 'blocks', blocks: outcome.blocks });
        }
        this.openChooser(outcome.chooser);
        this.scrollOffset = 0;
        this.refreshHeader();
        this.emit();
        return;
      }
      if (outcome.pager) {
        this.openPager(outcome.pager.title, outcome.pager.blocks);
        this.emit();
        return;
      }
      if (outcome.blocks.length > 0) {
        this.transcript.push({ kind: 'blocks', blocks: outcome.blocks });
        this.registerPagedTable(outcome.blocks);
        this.registerChart(outcome.blocks);
      }
      this.scrollOffset = 0;
      this.refreshHeader();
      this.emit();
    } catch (err) {
      this.busy = null;
      this.transcript.push({
        kind: 'blocks',
        blocks: [text(`命令执行出错：${err instanceof Error ? err.message : String(err)}`, 'error')],
      });
      this.scrollOffset = 0;
      this.emit();
    }
  }
}

export { getCommand };
