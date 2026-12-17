import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/server/db/client.js';
import { upsertBrokerEvents, upsertForecastSnapshots, upsertStocks } from '../../src/server/db/repositories.js';
import { computeForecastChangesForDate } from '../../src/server/services/diff.js';
import { DEFAULT_CONFIG } from '../../src/server/config.js';
import { getCompletions } from '../../src/tui/commands/completions.js';
import { TuiApp } from '../../src/tui/app.js';
import { renderBlocks, text as textBlock, kv, type OutputBlock, type TableBlock } from '../../src/tui/render/blocks.js';
import { renderLayout, type LayoutResult, type LayoutState } from '../../src/tui/render/layout.js';
import { displayWidth, stripAnsi } from '../../src/tui/render/width.js';

function assertFrame(lines: string[], width: number, height: number) {
  expect(lines).toHaveLength(height);
  for (const line of lines) {
    expect(displayWidth(line)).toBe(width);
  }
}

function plainFrame(lines: string[]): string {
  return lines.map((l) => stripAnsi(l)).join('\n');
}

describe('TUI block rendering', () => {
  it('renders tables with CJK alignment and exact width', () => {
    const blocks: OutputBlock[] = [
      textBlock('一致预期异动榜', 'title'),
      {
        type: 'table',
        columns: [
          { header: '代码' },
          { header: '名称', maxWidth: 10 },
          { header: '变动', align: 'right' },
        ],
        rows: [
          ['600519', '贵州茅台', { text: '+5.00%', tone: 'up' }],
          ['00700', '腾讯控股', { text: '-1.20%', tone: 'down' }],
        ],
        footnote: '变动幅度为相对窗口基期的 EPS 变动。',
      },
      kv([['截止日期', '2026-12-14'], ['覆盖机构', '31 家']]),
    ];
    const lines = renderBlocks(blocks, 44, 'cn');
    for (const l of lines) expect(displayWidth(l)).toBe(44);
    const plain = lines.map((l) => stripAnsi(l)).join('\n');
    expect(plain).toContain('一致预期异动榜');
    expect(plain).toContain('600519  贵州茅台');
    expect(plain).toContain('+5.00%');
    expect(plain).toContain('注：变动幅度为相对窗口基期的 EPS 变动。');
    expect(plain).toContain('截止日期');
  });

  it('wraps long text and handles narrow widths without exceeding them', () => {
    const blocks: OutputBlock[] = [
      textBlock('首日基线模式：暂无历史变动记录，以下按覆盖机构数展示一致预期总览。', 'warning'),
    ];
    const lines = renderBlocks(blocks, 24, 'cn');
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(displayWidth(l)).toBe(24);
  });
});

describe('TUI full-screen layout', () => {
  it('lays out header, transcript, popup, input, hint and footer with exact dimensions', () => {
    const popup = getCompletions('/rad', 4);
    const state: LayoutState = {
      width: 100,
      height: 30,
      header: { left: 'consensus_monitor TUI', right: 'A股 2380 · 港股 30 · 上次同步 12-15 15:10 成功' },
      transcript: [
        { kind: 'echo', text: '/radar --window 1' },
        { kind: 'blocks', blocks: [textBlock('一致预期异动榜 · 1 日窗口', 'title'), { type: 'table', columns: [{ header: '代码' }, { header: '名称' }], rows: [['600519', '贵州茅台']] }] },
      ],
      scrollOffset: 0,
      input: '/rad',
      cursor: 4,
      popup,
      popupIndex: 0,
      busy: null,
      spinner: '⠋',
      pager: null,
    };
    const res = renderLayout(state, 'cn');
    assertFrame(res.lines, 100, 30);
    const plain = plainFrame(res.lines);
    expect(plain).toContain('consensus_monitor');
    expect(plain).toContain('TUI');
    expect(plain).toContain('A股 2380');
    expect(plain).toContain('❯ /radar --window 1');
    expect(plain).toContain('贵州茅台');
    expect(plain).toContain('› /radar');
    expect(plain).toContain('一致预期异动榜：按一致预期 EPS 变动幅度排序');
    expect(plain).toContain('Tab 补全');
    // input row is below header + output area (height-6) + box top border
    const outputH = 30 - 6;
    expect(res.cursor).toEqual({ row: outputH + 2, col: 8 });
  });

  it('supports scrolling through long transcripts and reports scroll state', () => {
    const longLines = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行输出内容`).join('\n');
    const base: LayoutState = {
      width: 80,
      height: 20,
      header: { left: 'consensus_monitor TUI', right: '' },
      transcript: [{ kind: 'blocks', blocks: [textBlock(longLines)] }],
      scrollOffset: 0,
      input: '',
      cursor: 0,
      popup: null,
      popupIndex: 0,
      busy: null,
      spinner: '⠋',
      pager: null,
    };
    const bottom = renderLayout(base, 'cn');
    assertFrame(bottom.lines, 80, 20);
    expect(bottom.maxScroll).toBeGreaterThan(0);
    expect(plainFrame(bottom.lines)).toContain('第 40 行输出内容');
    expect(plainFrame(bottom.lines)).toContain(' / ');
    expect(plainFrame(bottom.lines)).toContain('行');
    // slim scrollbar is drawn on the reserved right-most column
    expect(plainFrame(bottom.lines)).toMatch(/[▐│]/);
    expect(bottom.scrollbar).toBeDefined();
    expect(bottom.scrollbar!.col).toBe(79);
    expect(bottom.scrollbar!.top).toBe(1);
    expect(bottom.scrollbar!.height).toBe(14);
    expect(bottom.scrollbar!.maxScroll).toBe(bottom.maxScroll);

    const scrolled = renderLayout({ ...base, scrollOffset: bottom.maxScroll }, 'cn');
    assertFrame(scrolled.lines, 80, 20);
    const scrolledPlain = plainFrame(scrolled.lines);
    expect(scrolledPlain).toContain('第 1 行输出内容');
    expect(scrolledPlain).toContain('↑已上滚');
    expect(scrolledPlain).not.toContain('第 40 行输出内容');
  });

  it('renders busy progress bar in the footer', () => {
    const state: LayoutState = {
      width: 80,
      height: 15,
      header: { left: 'consensus_monitor TUI', right: '' },
      transcript: [],
      scrollOffset: 0,
      input: '',
      cursor: 0,
      popup: null,
      popupIndex: 0,
      busy: { label: 'A 股东财一致预期：第 2/5 页', percent: 40 },
      spinner: '⠹',
      pager: null,
    };
    const res = renderLayout(state, 'cn');
    assertFrame(res.lines, 80, 15);
    const plain = plainFrame(res.lines);
    expect(plain).toContain('40%');
    expect(plain).toContain('A 股东财一致预期');
    expect(plain).not.toContain('Tab 补全');
  });

  it('renders the built-in pager as a full-screen overlay', () => {
    const body = Array.from({ length: 50 }, (_, i) => `数据行 ${String(i + 1).padStart(2, '0')}`).join('\n');
    const state: LayoutState = {
      width: 80,
      height: 20,
      header: { left: 'consensus_monitor TUI', right: '' },
      transcript: [],
      scrollOffset: 0,
      input: '',
      cursor: 0,
      popup: null,
      popupIndex: 0,
      busy: null,
      spinner: '⠋',
      pager: { title: '一致预期异动榜 · 1日窗口', blocks: [textBlock(body)], offset: 5 },
    };
    const res = renderLayout(state, 'cn');
    assertFrame(res.lines, 80, 20);
    expect(res.cursor).toBeNull();
    const plain = plainFrame(res.lines);
    expect(plain).toContain('分页查看 · 一致预期异动榜');
    expect(plain).toContain('数据行 06');
    expect(plain).toContain('q/Esc 返回');
    expect(plain).toContain('第 6-');
  });
});

function seedAppDb() {
  const db = createDatabase(':memory:', true);
  const now = new Date().toISOString();
  const Y = new Date().getFullYear();
  upsertStocks(db, [
    { market: 'CN', symbol: '600519', name: '贵州茅台', industry: '白酒', priceCurrency: 'CNY', latestPrice: 1500, totalShares: 1.25e9, marketCap: 1.875e12, updatedAt: now },
  ]);
  upsertForecastSnapshots(db, [
    { market: 'CN', symbol: '600519', fiscalYear: Y, isActual: false, metric: 'eps', value: 65, currency: 'CNY', analystCount: 30, source: 'eastmoney', snapshotDate: '2026-12-13' },
    { market: 'CN', symbol: '600519', fiscalYear: Y, isActual: false, metric: 'eps', value: 68.25, currency: 'CNY', analystCount: 31, source: 'eastmoney', snapshotDate: '2026-12-14' },
  ]);
  computeForecastChangesForDate(db, '2026-12-14', ['CN']);
  upsertBrokerEvents(db, [
    {
      eventUid: 'em:click1',
      market: 'CN',
      symbol: '600519',
      stockName: '贵州茅台',
      brokerName: '中信证券',
      publishDate: '2026-12-14',
      title: '贵州茅台深度跟踪报告：量价齐升逻辑持续验证，上调盈利预测，维持买入评级并重点推荐',
      rating: '买入',
      ratingChange: 'upgrade',
      fiscalYear: Y,
      epsForecast: 68.25,
      netProfit: 8.0e10,
      targetPrice: 1900,
      currency: 'CNY',
      reportUrl: 'https://data.eastmoney.com/report/zw_stock.jshtml?infocode=click1',
      pdfUrl: 'https://pdf.dfcfw.com/pdf/H3_click1_1.pdf',
      source: 'eastmoney_report',
    },
  ]);
  return db;
}

function makeApp(db?: ReturnType<typeof createDatabase>, scheme: 'cn' | 'us' = 'cn'): TuiApp {
  const database = db ?? seedAppDb();
  const config = structuredClone(DEFAULT_CONFIG);
  config.ui.colorScheme = scheme;
  return new TuiApp({ db: database, config, projectRoot: process.cwd(), offline: true });
}

function lastBlocksPlain(app: TuiApp): string {
  for (let i = app.transcript.length - 1; i >= 0; i--) {
    const entry = app.transcript[i];
    if (entry.kind === 'blocks') {
      return renderBlocks(entry.blocks, 140, 'cn')
        .map((l) => stripAnsi(l))
        .join('\n');
    }
  }
  return '';
}

describe('TuiApp interaction (headless)', () => {
  it('completes commands with Tab, applies on Enter for partial input, dismisses popup on Esc', () => {
    const app = makeApp();
    expect(app.transcript.length).toBe(1); // welcome

    app.setInputForTest('/rad');
    expect(app.completions[0].label).toBe('/radar');
    const res = app.handleKey({ name: 'tab' });
    expect(res).toBe('render');
    expect(app.input).toBe('/radar ');
    // Bare command + trailing space still previews its flags.
    expect(app.completions[0].label).toBe('--window');

    // Esc dismisses a popup while typing a flag; a second Esc clears the input
    app.setInputForTest('/radar --wi');
    expect(app.completions[0].label).toBe('--window');
    app.handleKey({ name: 'escape' });
    expect(app.completions).toHaveLength(0);
    app.handleKey({ name: 'escape' });
    expect(app.input).toBe('');

    // Enter auto-completes an incomplete command token instead of submitting
    app.setInputForTest('/hel');
    app.handleKey({ name: 'return' });
    expect(app.input).toBe('/help ');
    expect(app.transcript.length).toBe(1);
  });

  it('shows a non-insertable argument hint for /financial and /stock before flags', () => {
    const app = makeApp();
    app.setInputForTest('/financial ');
    expect(app.completions).toHaveLength(1);
    expect(app.completions[0].kind).toBe('hint');
    expect(app.completions[0].label).toBe('<股票代码或证券简称>');
    const res = app.handleKey({ name: 'tab' });
    expect(res).toBe('render');
    expect(app.input).toBe('/financial ');
    const layout = renderLayout(app.getLayoutState(80, 24), 'cn');
    expect(plainFrame(layout.lines)).toContain('<股票代码或证券简称>');

    app.setInputForTest('/stock ');
    expect(app.completions).toHaveLength(1);
    expect(app.completions[0].kind).toBe('hint');
    expect(app.completions.some((i) => i.label === '--events')).toBe(false);

    // Complete structure + trailing space: no popup at all.
    app.setInputForTest('/financial 600519 ');
    expect(app.completions).toHaveLength(0);
    app.setInputForTest('/stock 600519 ');
    expect(app.completions).toHaveLength(0);
  });

  it('Tab-completes a command then Enter submits it (does not auto-insert a flag)', async () => {
    const app = makeApp();
    app.setInputForTest('/rad');
    app.handleKey({ name: 'tab' });
    expect(app.input).toBe('/radar ');
    expect(app.completions[0].label).toBe('--window');
    app.handleKey({ name: 'return' });
    for (let i = 0; i < 100 && app.busy; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
    expect(app.input).toBe('');
    expect(lastBlocksPlain(app)).toContain('一致预期异动榜');
    expect(lastBlocksPlain(app)).toContain('贵州茅台');
  });

  it('selects completion candidates with ↑/↓ without recalling history or scrolling, and still edits the input', async () => {
    const app = makeApp();
    const longText = Array.from({ length: 30 }, (_, i) => `长输出第 ${i + 1} 行`).join('\n');
    app.transcript.push({ kind: 'blocks', blocks: [textBlock(longText)] });
    await app.submitInput('/help');
    const layout = renderLayout(app.getLayoutState(80, 24), 'cn');
    app.noteLayout(layout, 24, false);
    expect(layout.maxScroll).toBeGreaterThan(0);

    // Without an open completion popup, ↑/↓ do nothing: no history recall and no scrolling.
    expect(app.handleKey({ name: 'up' })).toBe('noop');
    expect(app.input).toBe('');
    expect(app.scrollOffset).toBe(0);

    // Typing /s shows several matching commands; ↑/↓ move the highlighted candidate and wrap around.
    app.setInputForTest('/s');
    const total = app.completions.length;
    expect(total).toBeGreaterThan(1);
    expect(app.popupIndex).toBe(0);
    // ↑ at the top wraps to the last candidate
    expect(app.handleKey({ name: 'up' })).toBe('render');
    expect(app.popupIndex).toBe(total - 1);
    // ↓ at the bottom wraps back to the first candidate
    expect(app.handleKey({ name: 'down' })).toBe('render');
    expect(app.popupIndex).toBe(0);
    expect(app.handleKey({ name: 'down' })).toBe('render');
    expect(app.popupIndex).toBe(1);
    expect(app.input).toBe('/s');
    expect(app.scrollOffset).toBe(0);
    const picked = app.completions[app.popupIndex];
    expect(app.handleKey({ name: 'up' })).toBe('render');
    expect(app.popupIndex).toBe(0);
    app.handleKey({ name: 'down' });
    app.handleKey({ name: 'return' });
    expect(app.input).toBe(picked.insertText);
    expect(app.scrollOffset).toBe(0);

    app.setInputForTest('radr');
    app.handleKey({ name: 'left' });
    app.handleKey({ name: 'backspace' });
    expect(app.input).toBe('rar');
  });

  it('executes /radar, /help, /watch, /export-free commands and renders output', async () => {
    const app = makeApp();
    await app.submitInput('/radar');
    const plain = lastBlocksPlain(app);
    expect(plain).toContain('一致预期异动榜');
    expect(plain).toContain('贵州茅台');
    expect(plain).toContain('+5.00%');
    expect(app.busy).toBeNull();
    expect(app.input).toBe('');

    await app.submitInput('/help');
    expect(lastBlocksPlain(app)).toContain('命令速查');

    await app.submitInput('/unknown-cmd');
    expect(lastBlocksPlain(app)).toContain('未知命令');
  });

  it('opens pager for --page results and handles pager keys', async () => {
    const app = makeApp();
    await app.submitInput('/radar --page');
    expect(app.pager).not.toBeNull();
    expect(app.pager!.title).toContain('一致预期异动榜');

    // feed layout info so pager knows viewport size
    const layout = renderLayout(app.getLayoutState(80, 24), 'cn');
    app.noteLayout(layout, 24, true);
    expect(layout.cursor).toBeNull();
    const before = app.pager!.offset;
    app.handleKey({ name: 'space' });
    expect(app.pager!.offset).toBeGreaterThanOrEqual(before);
    app.handleKey({ sequence: 'q' });
    expect(app.pager).toBeNull();
    expect(app.input).toBe('');
  });

  it('supports /clear, /quit, Ctrl+C, Ctrl+L and locks input while busy', async () => {
    const app = makeApp();
    await app.submitInput('/help');
    expect(app.transcript.length).toBeGreaterThan(1);
    await app.submitInput('/clear');
    expect(app.transcript).toEqual([]);

    await app.submitInput('/help');
    app.handleKey({ name: 'l', ctrl: true });
    expect(app.transcript).toEqual([]);

    app.busy = { label: '同步中', percent: 10 };
    expect(app.handleKey({ name: 'return' })).toBe('noop');
    expect(app.handleKey({ name: 'a', sequence: 'a' })).toBe('noop');
    app.busy = null;

    const quit = app.handleKey({ name: 'c', ctrl: true });
    expect(quit).toBe('quit');
    expect(app.shouldQuit).toBe(true);

    const app2 = makeApp();
    await app2.submitInput('/quit');
    expect(app2.shouldQuit).toBe(true);
  });

  it('honours green-up/red-down scheme when requested and keeps frames valid', () => {
    const app = makeApp(undefined, 'us');
    app.setInputForTest('/rad');
    const res = renderLayout(app.getLayoutState(90, 28), 'us');
    assertFrame(res.lines, 90, 28);
    const plain = plainFrame(res.lines);
    expect(plain).toContain('consensus_monitor');
    expect(plain).toContain('输入 / 唤起命令');
  });
});

describe('TUI scrolling with mouse wheel and page keys', () => {
  it('scrolls transcript on wheelUp/wheelDown and clamps to bounds', () => {
    const app = makeApp();
    const longText = Array.from({ length: 30 }, (_, i) => `历史记录第 ${i + 1} 行`).join('\n');
    app.transcript.push({ kind: 'blocks', blocks: [textBlock(longText)] });
    const layout = renderLayout(app.getLayoutState(80, 24), 'cn');
    app.noteLayout(layout, 24, false);
    expect(layout.maxScroll).toBeGreaterThan(0);

    expect(app.handleMouse('wheelUp')).toBe('render');
    expect(app.scrollOffset).toBe(3);
    app.handleMouse('wheelUp');
    app.handleMouse('wheelUp');
    expect(app.scrollOffset).toBe(9);
    app.handleMouse('wheelDown');
    expect(app.scrollOffset).toBe(6);
    for (let i = 0; i < 20; i++) app.handleMouse('wheelDown');
    expect(app.scrollOffset).toBe(0);

    // PgUp/PgDn also scroll, even while the completion popup is open
    app.setInputForTest('/rad');
    expect(app.completions.length).toBeGreaterThan(0);
    expect(app.handleKey({ name: 'pageup' })).toBe('render');
    expect(app.scrollOffset).toBeGreaterThan(0);
    expect(app.handleKey({ name: 'pagedown' })).toBe('render');
    expect(app.scrollOffset).toBe(0);

    const scrolledState = app.getLayoutState(80, 24);
    scrolledState.scrollOffset = 3;
    const res = renderLayout(scrolledState, 'cn');
    expect(plainFrame(res.lines)).toContain('↑已上滚');
  });

  it('scrolls inside the pager with mouse wheel and keys', async () => {
    const app = makeApp();
    const body = Array.from({ length: 40 }, (_, i) => `分页行 ${i + 1}`).join('\n');
    app.openPager('测试分页', [textBlock(body)]);
    const layout = renderLayout(app.getLayoutState(80, 20), 'cn');
    app.noteLayout(layout, 20, true);
    expect(layout.maxScroll).toBeGreaterThan(3);
    expect(app.handleMouse('wheelDown')).toBe('render');
    expect(app.pager!.offset).toBe(3);
    expect(app.handleMouse('wheelUp')).toBe('render');
    expect(app.pager!.offset).toBe(0);
    app.handleKey({ name: 'space' });
    expect(app.pager!.offset).toBeGreaterThan(0);
    app.handleKey({ sequence: 'q' });
    expect(app.pager).toBeNull();
  });

  it('drags the transcript scrollbar thumb to scroll to top/bottom and jumps on track clicks', () => {
    const app = makeApp();
    const longText = Array.from({ length: 30 }, (_, i) => `历史记录第 ${i + 1} 行`).join('\n');
    app.transcript.push({ kind: 'blocks', blocks: [textBlock(longText)] });
    const layout = renderLayout(app.getLayoutState(80, 24), 'cn');
    app.noteLayout(layout, 24, false);
    const sb = layout.scrollbar!;
    expect(sb).toBeDefined();
    expect(app.scrollOffset).toBe(0); // starts at latest/bottom; thumb at bottom of track

    // grab the thumb and drag it upward -> scrolls toward older output
    const grabRow = sb.top + sb.thumbTop + 2;
    expect(app.handleClick(sb.col, grabRow)).toBe('noop');
    expect(app.handleDrag(sb.col, sb.top + 6)).toBe('render');
    expect(app.scrollOffset).toBeGreaterThan(0);
    expect(app.scrollOffset).toBeLessThan(layout.maxScroll);
    // horizontal drift while dragging still moves the thumb
    const midOffset = app.scrollOffset;
    expect(app.handleDrag(sb.col + 20, sb.top + 5)).toBe('render');
    expect(app.scrollOffset).toBeGreaterThan(midOffset);
    // drag to the top of the track -> oldest output, clamped even if pointer goes further up
    expect(app.handleDrag(sb.col, sb.top)).toBe('render');
    expect(app.scrollOffset).toBe(layout.maxScroll);
    expect(app.handleDrag(sb.col, sb.top - 5)).toBe('noop');
    // drag back to bottom -> latest output
    expect(app.handleDrag(sb.col, sb.top + sb.height - 1)).toBe('render');
    expect(app.scrollOffset).toBe(0);
    app.handleMouseUp();
    expect(app.handleDrag(sb.col, sb.top)).toBe('noop'); // release stops dragging

    // clicking the empty track jumps to that position and begins a drag
    const l2 = renderLayout(app.getLayoutState(80, 24), 'cn');
    app.noteLayout(l2, 24, false);
    const sb2 = l2.scrollbar!;
    expect(app.handleClick(sb2.col, sb2.top)).toBe('render');
    expect(app.scrollOffset).toBe(layout.maxScroll);
    expect(app.handleDrag(sb2.col, sb2.top + sb2.height - 1)).toBe('render');
    expect(app.scrollOffset).toBe(0);
    app.handleMouseUp();

    // clicking the scrollbar column outside the track does not scroll
    expect(app.handleClick(sb.col, 0)).toBe('noop');
    expect(app.scrollOffset).toBe(0);
  });
});

describe('Clickable research-report titles (mouse click opens default browser)', () => {
  it('opens the PDF URL when clicking a linked title and ignores clicks elsewhere', async () => {
    const opened: string[] = [];
    const config = structuredClone(DEFAULT_CONFIG);
    const db = seedAppDb();
    const app = new TuiApp({
      db,
      config,
      projectRoot: process.cwd(),
      offline: true,
      openUrl: (url) => opened.push(url),
    });
    await app.submitInput('/stock 600519 --changes 0 --events 5');
    const layout = renderLayout(app.getLayoutState(110, 50), 'cn');
    app.noteLayout(layout, 50, false);

    const link = layout.links.find((l) => l.url === 'https://pdf.dfcfw.com/pdf/H3_click1_1.pdf');
    expect(link).toBeDefined();
    const rowText = stripAnsi(layout.lines[link!.row]);
    expect(rowText).not.toContain('[PDF]');
    expect(rowText).toContain('贵州茅台深度跟踪报告');
    // full title wraps across multiple linked lines
    const linkedRows = layout.links.filter((l) => l.url === link!.url);
    expect(linkedRows.length).toBeGreaterThan(1);

    expect(app.handleClick(0, 0)).toBe('noop');
    expect(app.handleClick(link!.colStart, 0)).toBe('noop');
    expect(opened).toEqual([]);

    app.handleClick(link!.colStart + 2, link!.row);
    expect(opened).toEqual(['https://pdf.dfcfw.com/pdf/H3_click1_1.pdf']);
  });

  it('links remain clickable inside the pager (--page)', async () => {
    const opened: string[] = [];
    const config = structuredClone(DEFAULT_CONFIG);
    const app = new TuiApp({
      db: seedAppDb(),
      config,
      projectRoot: process.cwd(),
      offline: true,
      openUrl: (url) => opened.push(url),
    });
    await app.submitInput('/events --page');
    expect(app.pager).not.toBeNull();
    const layout = renderLayout(app.getLayoutState(110, 24), 'cn');
    app.noteLayout(layout, 24, true);
    const link = layout.links.find((l) => l.url === 'https://pdf.dfcfw.com/pdf/H3_click1_1.pdf');
    expect(link).toBeDefined();
    app.handleClick(link!.colStart + 1, link!.row);
    expect(opened).toEqual(['https://pdf.dfcfw.com/pdf/H3_click1_1.pdf']);
  });

  it('reports an error block if the opener throws', async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const app = new TuiApp({
      db: seedAppDb(),
      config,
      projectRoot: process.cwd(),
      offline: true,
      openUrl: () => {
        throw new Error('boom');
      },
    });
    await app.submitInput('/stock 600519 --changes 0 --events 5');
    const layout = renderLayout(app.getLayoutState(110, 50), 'cn');
    app.noteLayout(layout, 50, false);
    const link = layout.links[0];
    expect(link).toBeDefined();
    expect(app.handleClick(link.colStart, link.row)).toBe('render');
    expect(lastBlocksPlain(app)).toContain('打开链接失败');
  });
});

describe('Stock chart switching with ←/→ keys', () => {
  it('switches /stock chart modes with left/right and keeps table paging on Shift+left/right', async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const db = seedAppDb();
    const extraEvents = Array.from({ length: 10 }, (_, i) => ({
      eventUid: `em:pg${i + 2}`,
      market: 'CN' as const,
      symbol: '600519',
      stockName: '贵州茅台',
      brokerName: `分页券商${i + 2}`,
      publishDate: `2026-10-${String(20 - i).padStart(2, '0')}`,
      title: `分页标题 ${i + 2}`,
      rating: '买入',
      ratingChange: 'maintain' as const,
      fiscalYear: new Date().getFullYear(),
      currency: 'CNY',
      source: 'eastmoney_report' as const,
    }));
    upsertBrokerEvents(db, extraEvents);

    const app = new TuiApp({ db, config, projectRoot: process.cwd(), offline: true });
    await app.submitInput('/stock 600519 --changes 0');

    const first = renderLayout(app.getLayoutState(120, 60), 'cn');
    app.noteLayout(first, 60, false);
    const firstPlain = plainFrame(first.lines);
    expect(firstPlain).toContain('第 1/2 页');
    expect(firstPlain).toContain('分页标题 2');
    expect(firstPlain).not.toContain('分页标题 11');
    expect(firstPlain).toContain('←/→ 切换图表（1/2）');
    expect(firstPlain).toContain('滚动一致预期归母净利润（TTM）与日频收盘价走势');
    expect(firstPlain).toContain('Shift+←/→ 翻页');

    // Right arrow switches the chart mode; the broker table stays on page 1
    expect(app.handleKey({ name: 'right' })).toBe('render');
    const second = renderLayout(app.getLayoutState(120, 60), 'cn');
    app.noteLayout(second, 60, false);
    const secondPlain = plainFrame(second.lines);
    expect(secondPlain).toContain('←/→ 切换图表（2/2）');
    expect(secondPlain).toContain('FY2026 固定财年一致预期净利润');
    expect(secondPlain).toContain('第 1/2 页');
    expect(secondPlain).toContain('分页标题 2');

    // Shift+→ pages the broker table while the chart mode stays selected
    expect(app.handleKey({ name: 'right', shift: true })).toBe('render');
    const thirdPlain = plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines);
    expect(thirdPlain).toContain('第 2/2 页');
    expect(thirdPlain).toContain('分页标题 11');
    expect(thirdPlain).toContain('←/→ 切换图表（2/2）');

    // Plain right wraps the chart back to the first mode; the table stays on page 2
    expect(app.handleKey({ name: 'right' })).toBe('render');
    const fourthPlain = plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines);
    expect(fourthPlain).toContain('←/→ 切换图表（1/2）');
    expect(fourthPlain).toContain('第 2/2 页');

    // Shift+← pages the table back
    expect(app.handleKey({ name: 'left', shift: true })).toBe('render');
    const back = plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines);
    expect(back).toContain('第 1/2 页');

    // Shift+→ on the last page wraps directly to the first page
    expect(app.handleKey({ name: 'right', shift: true })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines)).toContain('第 2/2 页');
    expect(app.handleKey({ name: 'right', shift: true })).toBe('render');
    const wrapped = plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines);
    expect(wrapped).toContain('第 1/2 页');
    expect(wrapped).toContain('分页标题 2');
    expect(wrapped).toContain('←/→ 切换图表（1/2）');

    // Shift+← on the first page wraps directly to the last page
    expect(app.handleKey({ name: 'left', shift: true })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines)).toContain('第 2/2 页');
    expect(app.handleKey({ name: 'right', shift: true })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines)).toContain('第 1/2 页');

    // With text in the input, left/right arrows move the cursor instead of switching chart/paging
    app.setInputForTest('abc');
    app.handleKey({ name: 'left' });
    expect(app.cursor).toBe(2);
    const stillFirst = plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines);
    expect(stillFirst).toContain('第 1/2 页');
  });

  it('keeps plain ←/→ table paging when a stock has no chart history', async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const db = seedAppDb();
    upsertStocks(db, [
      {
        market: 'CN',
        symbol: '900001',
        name: '无图测试',
        priceCurrency: 'CNY',
        latestPrice: 10,
        updatedAt: new Date().toISOString(),
      },
    ]);
    upsertBrokerEvents(
      db,
      Array.from({ length: 11 }, (_, i) => ({
        eventUid: `em:nochart${i + 1}`,
        market: 'CN' as const,
        symbol: '900001',
        stockName: '无图测试',
        brokerName: `无图券商${i + 1}`,
        publishDate: `2026-10-${String(20 - i).padStart(2, '0')}`,
        title: `无图分页标题 ${i + 1}`,
        rating: '买入',
        ratingChange: 'maintain' as const,
        fiscalYear: new Date().getFullYear(),
        currency: 'CNY',
        source: 'eastmoney_report' as const,
      }))
    );
    const app = new TuiApp({ db, config, projectRoot: process.cwd(), offline: true });
    await app.submitInput('/stock 900001 --changes 0');
    const firstPlain = plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines);
    expect(firstPlain).toContain('第 1/2 页');
    expect(firstPlain).toContain('输入框为空时按 ←/→ 翻页');
    expect(firstPlain).not.toContain('切换图表');

    expect(app.handleKey({ name: 'right' })).toBe('render');
    const secondPlain = plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines);
    expect(secondPlain).toContain('第 2/2 页');
    expect(secondPlain).toContain('无图分页标题 11');
    // Right arrow on the last page wraps to the first page as well
    expect(app.handleKey({ name: 'right' })).toBe('render');
    const wrappedPlain = plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines);
    expect(wrappedPlain).toContain('第 1/2 页');
    expect(wrappedPlain).toContain('无图分页标题 1');
    // Left arrow on the first page wraps to the last page as well
    expect(app.handleKey({ name: 'left' })).toBe('render');
    const backToLast = plainFrame(renderLayout(app.getLayoutState(120, 60), 'cn').lines);
    expect(backToLast).toContain('第 2/2 页');
    expect(backToLast).toContain('无图分页标题 11');
  });

  it('paginates large index constituent lists by default and keeps the command input usable', async () => {
    const app = makeApp();
    await app.submitInput('/index 中证500');
    expect(app.pager).toBeNull();
    const layout = renderLayout(app.getLayoutState(130, 70), 'cn');
    app.noteLayout(layout, 70, false);
    const firstPlain = plainFrame(layout.lines);
    const match = firstPlain.match(/第 1\/(\d+) 页/);
    expect(match).not.toBeNull();
    const pages = Number(match![1]);
    expect(pages).toBeGreaterThan(1);
    expect(firstPlain).toContain('输入框为空时按 ←/→ 翻页');

    // Typing still shows completion candidates after a large constituent table.
    app.setInputForTest('/s');
    expect(app.completions.length).toBeGreaterThan(1);
    app.setInputForTest('');

    expect(app.handleKey({ name: 'right' })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(130, 70), 'cn').lines)).toContain(`第 2/${pages} 页`);
    expect(app.handleKey({ name: 'left' })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(130, 70), 'cn').lines)).toContain(`第 1/${pages} 页`);

    // Same wrap-around rules as the broker forecast table.
    expect(app.handleKey({ name: 'left' })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(130, 70), 'cn').lines)).toContain(
      `第 ${pages}/${pages} 页`
    );
    expect(app.handleKey({ name: 'right' })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(130, 70), 'cn').lines)).toContain(`第 1/${pages} 页`);

    // A new command can still be typed and executed.
    app.setInputForTest('/help');
    app.handleKey({ name: 'return' });
    for (let i = 0; i < 100 && app.busy; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 20));
    expect(lastBlocksPlain(app)).toContain('命令速查');
  });

  it('auto-paginates a long /events table and wraps with ←/→ like the index table', async () => {
    const db = seedAppDb();
    upsertBrokerEvents(
      db,
      Array.from({ length: 10 }, (_, i) => ({
        eventUid: `em:layoutpage${i + 1}`,
        market: 'CN' as const,
        symbol: '600519',
        stockName: '贵州茅台',
        brokerName: `布局券商${i + 1}`,
        publishDate: `2026-10-${String(20 - i).padStart(2, '0')}`,
        title: `布局分页标题 ${i + 1}`,
        rating: '买入',
        ratingChange: 'maintain' as const,
        fiscalYear: new Date().getFullYear(),
        currency: 'CNY',
        source: 'eastmoney_report' as const,
      }))
    );
    const app = new TuiApp({
      db,
      config: structuredClone(DEFAULT_CONFIG),
      projectRoot: process.cwd(),
      offline: true,
    });
    await app.submitInput('/events --limit 12');
    const layout = renderLayout(app.getLayoutState(130, 70), 'cn');
    app.noteLayout(layout, 70, false);
    const firstPlain = plainFrame(layout.lines);
    expect(firstPlain).toContain('第 1/2 页');
    expect(firstPlain).toContain('输入框为空时按 ←/→ 翻页');

    expect(app.handleKey({ name: 'right' })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(130, 70), 'cn').lines)).toContain('第 2/2 页');
    expect(app.handleKey({ name: 'right' })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(130, 70), 'cn').lines)).toContain('第 1/2 页');
    expect(app.handleKey({ name: 'left' })).toBe('render');
    expect(plainFrame(renderLayout(app.getLayoutState(130, 70), 'cn').lines)).toContain('第 2/2 页');
  });

  it('focuses the paginated table visible on screen when one output has several tables', () => {
    const app = makeApp();
    const makeTable = (label: string): TableBlock => ({
      type: 'table',
      columns: [{ header: '序号' }, { header: '名称' }],
      rows: Array.from({ length: 21 }, (_, i) => [String(i + 1), `${label}${i + 1}`]),
      pagination: { pageSize: 10 },
      page: 0,
    });
    const a = makeTable('A');
    const b = makeTable('B');
    const layoutWith = (visiblePagedTables: TableBlock[]): LayoutResult => ({
      lines: [],
      cursor: null,
      maxScroll: 0,
      totalOutputLines: 0,
      links: [],
      visiblePagedTables,
    });

    app.noteLayout(layoutWith([a]), 20, false);
    expect(app.handleKey({ name: 'right' })).toBe('render');
    expect(a.page).toBe(1);
    expect(b.page ?? 0).toBe(0);

    // Scrolling the first table out of view moves ←/→ to the visible table.
    app.noteLayout(layoutWith([b]), 20, false);
    expect(app.handleKey({ name: 'right' })).toBe('render');
    expect(b.page).toBe(1);
    expect(a.page).toBe(1);

    // While the active table is still visible, it keeps the focus.
    app.noteLayout(layoutWith([b, a]), 20, false);
    expect(app.handleKey({ name: 'right' })).toBe('render');
    expect(b.page).toBe(2);
    expect(a.page).toBe(1);
  });

  it('left/right arrows also page inside the full-screen pager', async () => {
    const app = makeApp();
    const body = Array.from({ length: 60 }, (_, i) => `分页行 ${i + 1}`).join('\n');
    app.openPager('测试分页', [textBlock(body)]);
    const layout = renderLayout(app.getLayoutState(80, 20), 'cn');
    app.noteLayout(layout, 20, true);
    expect(layout.maxScroll).toBeGreaterThan(0);
    app.handleKey({ name: 'right' });
    expect(app.pager!.offset).toBeGreaterThan(0);
    const afterRight = app.pager!.offset;
    app.handleKey({ name: 'left' });
    expect(app.pager!.offset).toBeLessThan(afterRight);
    expect(app.pager!.offset).toBe(0);
  });
});

describe('/financial step chooser', () => {
  it('walks statement → period → view and submits the resolved command', async () => {
    const app = makeApp();
    app.openChooser({
      title: '财务报表',
      positional: '00700',
      statements: [
        { label: '利润表', description: '', value: 'income' },
        { label: '资产负债表', description: '', value: 'balance' },
        { label: '现金流量表', description: '', value: 'cashflow' },
      ],
      periods: [
        { label: '2026中报（2026-06-30）', description: '', value: '2026-06-30' },
        { label: '2025年报（2025-12-31）', description: '', value: '2025-12-31' },
      ],
      views: [
        { label: '本财年截止这一期（累计）', description: '', value: 'cumulative' },
        { label: '单独看这一期', description: '', value: 'single' },
      ],
    });

    const step1 = app.getLayoutState(100, 30).chooser!;
    expect(step1.title).toContain('选择报表');
    expect(step1.items.map((i) => i.label)).toEqual(['利润表', '资产负债表', '现金流量表']);

    app.handleKey({ name: 'down' });
    app.handleKey({ name: 'down' });
    app.handleKey({ name: 'return' });
    const step2 = app.getLayoutState(100, 30).chooser!;
    expect(step2.title).toContain('选择报告期');
    expect(step2.items[0].label).toContain('2026中报');

    app.handleKey({ name: 'down' });
    app.handleKey({ name: 'return' });
    const step3 = app.getLayoutState(100, 30).chooser!;
    expect(step3.title).toContain('选择口径');

    app.handleKey({ name: 'down' });
    app.handleKey({ name: 'return' });
    expect(app.getLayoutState(100, 30).chooser).toBeNull();
    const echo = app.transcript.filter((e) => e.kind === 'echo').slice(-1)[0] as { text: string };
    expect(echo.text).toBe('/financial 00700 --statement cashflow --period 2025-12-31 --view single');
  });

  it('skips the view step for the balance sheet and cancels on Esc', () => {
    const app = makeApp();
    const flow = {
      title: '财务报表',
      positional: '00700',
      statements: [{ label: '资产负债表', description: '', value: 'balance' }],
      periods: [{ label: '2025年报（2025-12-31）', description: '', value: '2025-12-31' }],
      views: [{ label: '累计', description: '', value: 'cumulative' }],
    };
    app.openChooser(flow);
    app.handleKey({ name: 'return' });
    app.handleKey({ name: 'return' });
    expect(app.getLayoutState(100, 30).chooser).toBeNull();
    const echo = app.transcript.filter((e) => e.kind === 'echo').slice(-1)[0] as { text: string };
    expect(echo.text).toContain('--statement balance');
    expect(echo.text).toContain('--view cumulative');

    app.openChooser(flow);
    app.handleKey({ name: 'escape' });
    expect(app.getLayoutState(100, 30).chooser).toBeNull();
  });
});
