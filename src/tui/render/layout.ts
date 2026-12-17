/**
 * Pure full-screen layout: (state, width, height) -> array of ANSI lines.
 * Every returned line is padded to exactly `width` display cells and the
 * array has exactly `height` rows, so TerminalScreen can diff/overwrite rows.
 *
 * Visual design follows Pi / OpenCode: a compact status bar with a brand chip,
 * a scrollable transcript with a slim scrollbar, a rounded input box with a
 * floating rounded completion palette, a live Chinese hint line and a footer
 * with key hints / progress.
 */
import type { CompletionItem } from '../commands/completions.js';
import { getInputHint } from '../commands/hint.js';
import {
  renderBlocksWithLinks,
  type LinkSpan,
  type OutputBlock,
  type PagedTableRange,
  type TableBlock,
} from './blocks.js';
import { clipAnsiToWidth, displayWidth, padToWidth, truncateToWidth, windowAroundCursor, wrapText } from './width.js';
import {
  ACCENT_BORDER_SGR,
  BAR_SGR,
  BORDER_SGR,
  BRAND_SGR,
  POPUP_TITLE_SGR,
  RESET,
  paint,
  toneSgr,
  type ColorScheme,
} from './theme.js';

export type TranscriptEntry =
  | { kind: 'echo'; text: string }
  | { kind: 'blocks'; blocks: OutputBlock[] };

export interface HeaderInfo {
  left: string;
  right: string;
}

export interface PagerState {
  title: string;
  blocks: OutputBlock[];
  offset: number;
}

export interface ChooserView {
  title: string;
  items: CompletionItem[];
  selectedIndex: number;
}

export interface LayoutState {
  width: number;
  height: number;
  header: HeaderInfo;
  transcript: TranscriptEntry[];
  scrollOffset: number;
  input: string;
  cursor: number;
  popup: CompletionItem[] | null;
  popupIndex: number;
  busy: { label: string; percent: number | null } | null;
  spinner: string;
  pager: PagerState | null;
  /** step-by-step picker (e.g. /financial); overrides the completion popup */
  chooser?: ChooserView | null;
}

export interface ScreenLink {
  /** 0-based screen row */
  row: number;
  /** 0-based display cell columns [colStart, colEnd) */
  colStart: number;
  colEnd: number;
  url: string;
}

/** Screen geometry of the transcript scrollbar, used for mouse drag scrolling. */
export interface ScrollbarGeometry {
  /** 0-based screen column of the scrollbar */
  col: number;
  /** 0-based screen row of the track's first row */
  top: number;
  /** track height in rows (same as the transcript viewport height) */
  height: number;
  /** thumb top relative to `top` (0..height - thumbHeight) */
  thumbTop: number;
  /** thumb height in rows */
  thumbHeight: number;
  /** maximum scroll offset (0 = latest/bottom, maxScroll = oldest/top) */
  maxScroll: number;
}

export interface LayoutResult {
  lines: string[];
  cursor: { row: number; col: number } | null;
  maxScroll: number;
  totalOutputLines: number;
  links: ScreenLink[];
  /** Paginated table blocks that currently intersect the visible transcript viewport. */
  visiblePagedTables?: TableBlock[];
  /** Transcript scrollbar hit/drag geometry (main view only; undefined when not scrollable). */
  scrollbar?: ScrollbarGeometry;
}

const MIN_WIDTH = 30;
const MIN_HEIGHT = 9;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function renderTranscriptWithLinks(
  transcript: TranscriptEntry[],
  width: number,
  colorScheme: ColorScheme
): { lines: string[]; links: LinkSpan[]; pagedTables: PagedTableRange[] } {
  const lines: string[] = [];
  const links: LinkSpan[] = [];
  const pagedTables: PagedTableRange[] = [];
  transcript.forEach((entry, idx) => {
    if (entry.kind === 'echo') {
      const wrapped = wrapText(entry.text, Math.max(1, width - 2));
      wrapped.forEach((l, i) => {
        const prefix = paint(i === 0 ? '❯ ' : '  ', 'accent', colorScheme);
        const line = prefix + paint(l, 'normal', colorScheme);
        lines.push(padToWidth(line, width));
      });
    } else {
      const rendered = renderBlocksWithLinks(entry.blocks, width, colorScheme);
      const offset = lines.length;
      for (const link of rendered.links) links.push({ ...link, line: link.line + offset });
      for (const table of rendered.pagedTables ?? []) {
        pagedTables.push({
          block: table.block,
          startLine: table.startLine + offset,
          endLine: table.endLine + offset,
        });
      }
      lines.push(...rendered.lines);
    }
    if (idx < transcript.length - 1) {
      lines.push(' '.repeat(width));
    }
  });
  return { lines, links, pagedTables };
}

export function renderTranscriptLines(transcript: TranscriptEntry[], width: number, colorScheme: ColorScheme): string[] {
  return renderTranscriptWithLinks(transcript, width, colorScheme).lines;
}

/** Top status bar: brand chip + "TUI" tag on the left, live stats on the right. */
function renderHeader(header: HeaderInfo, width: number, colorScheme: ColorScheme): string {
  const maxBrand = Math.max(6, Math.min(28, width - 14));
  const brandText = truncateToWidth(header.left || 'consensus_monitor', maxBrand);
  const brand = ` ${brandText} `;
  const brandW = displayWidth(brand);
  const tag = ' TUI ';
  const tagW = displayWidth(tag);
  const dotW = 2;
  const rightRaw = header.right ?? '';

  let showTag = true;
  let availRight = width - brandW - tagW - dotW;
  if (availRight < 8) {
    showTag = false;
    availRight = width - brandW - dotW;
  }
  let right = '';
  if (rightRaw) {
    if (displayWidth(rightRaw) + 2 <= availRight) {
      right = ` ${rightRaw} `;
    } else if (availRight > 3) {
      right = ` ${truncateToWidth(rightRaw, availRight - 2)} `;
    }
  }
  const rightW = displayWidth(right);
  const used = brandW + (showTag ? tagW : 0) + dotW + rightW;
  const gap = Math.max(0, width - used);

  let dotColor = '\x1b[38;5;245m';
  if (rightRaw.includes('部分成功')) dotColor = '\x1b[38;5;179m';
  else if (rightRaw.includes('失败')) dotColor = '\x1b[38;5;203m';
  else if (rightRaw.includes('成功')) dotColor = '\x1b[38;5;114m';

  const dot = dotColor + '● ' + RESET;
  const line =
    BRAND_SGR +
    brand +
    RESET +
    BAR_SGR +
    (showTag ? tag : '') +
    ' '.repeat(gap) +
    RESET +
    dot +
    BAR_SGR +
    right +
    RESET;
  return padToWidth(clipAnsiToWidth(line, width), width);
}

function boxTop(width: number, label: string, colorScheme: ColorScheme, accent: boolean): string {
  const w = Math.max(6, width);
  const lbl = truncateToWidth(` ${label} `, Math.max(1, w - 6));
  const lblW = displayWidth(lbl);
  const fill = Math.max(0, w - 3 - lblW - 1);
  const sgr = accent ? ACCENT_BORDER_SGR : BORDER_SGR;
  const line = sgr + '╭─' + RESET + paint(lbl, 'muted', colorScheme) + sgr + '─'.repeat(fill) + '╮' + RESET;
  return padToWidth(clipAnsiToWidth(line, w), w);
}

function boxBottom(width: number, accent = false): string {
  const sgr = accent ? ACCENT_BORDER_SGR : BORDER_SGR;
  return sgr + '╰' + '─'.repeat(Math.max(0, width - 2)) + '╯' + RESET;
}

/** Floating rounded completion palette (box width = terminal width - 2, with 1-col margins). */
function renderPopupBox(
  items: CompletionItem[],
  selectedIndex: number,
  width: number,
  colorScheme: ColorScheme,
  title = '命令补全'
): string[] {
  const boxW = Math.max(20, width - 2);
  const innerW = Math.max(8, boxW - 4);
  const label = title;
  const topFill = Math.max(0, boxW - 3 - displayWidth(label) - 2);
  const top =
    ' ' +
    ACCENT_BORDER_SGR +
    '╭─ ' +
    RESET +
    POPUP_TITLE_SGR +
    `${label} ` +
    RESET +
    ACCENT_BORDER_SGR +
    '─'.repeat(topFill) +
    '╮' +
    RESET;
  const bottom = ' ' + ACCENT_BORDER_SGR + '╰' + '─'.repeat(Math.max(0, boxW - 2)) + '╯' + RESET + ' ';
  const labelW = Math.min(22, items.reduce((m, it) => Math.max(m, displayWidth(it.label)), 0));
  const rows = items.map((item, i) => {
    const selected = i === selectedIndex;
    const labelText = padToWidth(truncateToWidth(item.label, labelW), labelW);
    const marker = selected ? '› ' : '  ';
    const descW = Math.max(0, innerW - 2 - labelW - 2);
    const desc = truncateToWidth(item.description ?? '', descW);
    const plain = padToWidth(marker + labelText + '  ' + desc, innerW);
    let content: string;
    if (selected) {
      content = paint(plain, 'selected', colorScheme);
    } else {
      content =
        paint(marker, 'muted', colorScheme) +
        paint(labelText, 'accent', colorScheme) +
        '  ' +
        paint(desc, 'dim', colorScheme);
      content = padToWidth(content, innerW);
    }
    return (
      ' ' +
      ACCENT_BORDER_SGR +
      '│ ' +
      RESET +
      content +
      ACCENT_BORDER_SGR +
      ' │' +
      RESET +
      ' '
    );
  });
  return [
    padToWidth(clipAnsiToWidth(top, width), width),
    ...rows.map((r) => padToWidth(clipAnsiToWidth(r, width), width)),
    padToWidth(clipAnsiToWidth(bottom, width), width),
  ];
}

function renderFooter(
  left: string,
  leftTone: 'dim' | 'accent' | 'muted',
  right: string,
  rightTone: 'dim' | 'accent' | 'muted',
  width: number,
  colorScheme: ColorScheme
): string {
  const rightW = displayWidth(right);
  const maxLeft = Math.max(0, width - rightW - (rightW > 0 ? 1 : 0));
  const l = truncateToWidth(left, maxLeft);
  const lw = displayWidth(l);
  const gap = Math.max(0, width - lw - rightW);
  const line = paint(l, leftTone, colorScheme) + ' '.repeat(gap) + paint(right, rightTone, colorScheme);
  return padToWidth(line, width);
}

function renderPager(state: LayoutState, width: number, height: number, colorScheme: ColorScheme): LayoutResult {
  const pager = state.pager!;
  const header = renderHeader({ left: 'consensus_monitor', right: `分页查看 · ${pager.title}` }, width, colorScheme);
  const bodyH = Math.max(1, height - 2);
  const rendered = renderBlocksWithLinks(pager.blocks, width, colorScheme);
  const content = rendered.lines;
  const maxOff = Math.max(0, content.length - bodyH);
  const off = clamp(pager.offset, 0, maxOff);
  const lines: string[] = [header];

  for (let i = 0; i < bodyH; i++) {
    lines.push(content[off + i] ?? ' '.repeat(width));
  }
  const links: ScreenLink[] = [];
  for (const l of rendered.links) {
    if (l.line >= off && l.line < Math.min(content.length, off + bodyH)) {
      links.push({
        row: 1 + (l.line - off),
        colStart: l.colStart,
        colEnd: Math.min(l.colEnd, width),
        url: l.url,
      });
    }
  }

  const rangeStart = content.length === 0 ? 0 : off + 1;
  const rangeEnd = Math.min(content.length, off + bodyH);
  const left = '空格/←→ 翻页 · k/J/滚轮 滚动 · g/G 顶底 · q/Esc 返回';
  const right = content.length > bodyH ? `第 ${rangeStart}-${rangeEnd} 行 / 共 ${content.length} 行` : '';
  lines.push(renderFooter(left, 'muted', right, 'muted', width, colorScheme));

  return {
    lines,
    cursor: null,
    maxScroll: maxOff,
    totalOutputLines: content.length,
    links,
    visiblePagedTables: [],
  };
}

export function renderLayout(state: LayoutState, colorScheme: ColorScheme = 'cn'): LayoutResult {
  const width = Math.max(MIN_WIDTH, state.width);
  const height = Math.max(MIN_HEIGHT, state.height);

  if (state.pager) {
    return renderPager({ ...state, width, height }, width, height, colorScheme);
  }

  const header = renderHeader(state.header, width, colorScheme);
  // rows: header(1) + output + boxTop + input + boxBottom + hint + footer = height
  const outputH = Math.max(1, height - 6);
  const contentW = Math.max(10, width - 2); // leave 2 columns on the right: gap + scrollbar

  const renderedTranscript = renderTranscriptWithLinks(state.transcript, contentW, colorScheme);
  const transcriptLines = renderedTranscript.lines;
  const total = transcriptLines.length;
  const maxScroll = Math.max(0, total - outputH);
  const off = clamp(state.scrollOffset, 0, maxScroll);
  const end = total - off;
  const start = Math.max(0, end - outputH);
  const slice = transcriptLines.slice(start, Math.min(total, end));
  const thumb = computeScrollbarThumb(start, outputH, total, maxScroll);
  const scrollbar = renderScrollbar(thumb.thumbTop, thumb.thumbHeight, outputH, colorScheme);
  const scrollbarGeometry: ScrollbarGeometry | undefined =
    maxScroll > 0
      ? {
          col: width - 1,
          top: 1,
          height: outputH,
          thumbTop: thumb.thumbTop,
          thumbHeight: thumb.thumbHeight,
          maxScroll,
        }
      : undefined;
  const view: string[] = slice.map((line, i) => padToWidth(line, contentW) + ' ' + scrollbar[i]);
  while (view.length < outputH) {
    view.push(' '.repeat(contentW) + ' ' + scrollbar[view.length]);
  }
  const visiblePagedTables = renderedTranscript.pagedTables
    .filter((table) => table.startLine < end && table.endLine >= start)
    .map((table) => table.block);

  const screenLinks: ScreenLink[] = [];
  for (const l of renderedTranscript.links) {
    if (l.line >= start && l.line < Math.min(total, end)) {
      screenLinks.push({
        row: 1 + (l.line - start),
        colStart: l.colStart,
        colEnd: Math.min(l.colEnd, contentW),
        url: l.url,
      });
    }
  }

  // Completion popup / step chooser overlay near the bottom of the output area
  const chooser = state.chooser && state.chooser.items.length > 0 ? state.chooser : null;
  const popup = chooser ? chooser.items : state.popup && state.popup.length > 0 ? state.popup : null;
  if (popup) {
    const maxRows = Math.max(1, Math.min(popup.length, 8, outputH - 3));
    const selected = clamp(
      chooser ? chooser.selectedIndex : state.popupIndex,
      0,
      popup.length - 1
    );
    const windowStart = clamp(selected - maxRows + 1, 0, Math.max(0, popup.length - maxRows));
    const visible = popup.slice(windowStart, windowStart + maxRows);
    const boxLines = renderPopupBox(
      visible,
      selected - windowStart,
      width,
      colorScheme,
      chooser ? chooser.title : '命令补全'
    );
    if (boxLines.length <= outputH - 1) {
      const overlayStart = outputH - boxLines.length;
      boxLines.forEach((line, i) => {
        view[overlayStart + i] = line;
      });
      // links hidden underneath the popup are not clickable
      for (let i = screenLinks.length - 1; i >= 0; i--) {
        if (screenLinks[i].row >= 1 + overlayStart) screenLinks.splice(i, 1);
      }
    }
  }

  // Rounded input box
  const boxTopLine = boxTop(width, '输入命令', colorScheme, true);
  const innerW = Math.max(1, width - 4);
  const availInput = Math.max(1, innerW - 2);
  const win = windowAroundCursor(state.input, clamp(state.cursor, 0, Array.from(state.input).length), availInput);
  let inner: string;
  if (state.input === '') {
    const placeholder = truncateToWidth('输入 / 唤起命令…（如 /radar、/stock 600519）', availInput);
    inner = paint('❯ ', 'accent', colorScheme) + paint(placeholder, 'dim', colorScheme);
  } else {
    inner = paint('❯ ', 'accent', colorScheme) + paint(win.text, 'normal', colorScheme);
  }
  const inputLine = BORDER_SGR + '│ ' + RESET + padToWidth(inner, innerW) + BORDER_SGR + ' │' + RESET;
  const boxBottomLine = boxBottom(width, true);
  const cursorCol = clamp(4 + win.cursorCol, 0, width - 1);

  // Live Chinese hint line
  const hint = getInputHint(state.input);
  const hintText = truncateToWidth(`  ${hint.text}`, width);
  const hintLine = paint(padToWidth(hintText, width), hint.tone, colorScheme);

  // Footer
  let footerLine: string;
  if (state.busy) {
    const pct = state.busy.percent != null ? clamp(Math.round(state.busy.percent), 0, 100) : null;
    let bar = '';
    if (pct != null) {
      const barW = 16;
      const filled = Math.round((pct / 100) * barW);
      bar = ` [${'█'.repeat(filled)}${'░'.repeat(barW - filled)}] ${pct}%`;
    }
    footerLine = renderFooter(`${state.spinner} ${state.busy.label}${bar}`, 'accent', '', 'muted', width, colorScheme);
  } else {
    const keys = 'Tab 补全 · ↑↓ 选择候选 · PgUp/PgDn/滚轮 滚动 · Ctrl+L 清屏 · Ctrl+C 退出';
    const right =
      total > outputH
        ? `${off > 0 ? '↑已上滚 · ' : ''}${start + 1}-${Math.min(total, end)} / ${total} 行`
        : '';
    footerLine = renderFooter(keys, 'muted', right, off > 0 ? 'accent' : 'muted', width, colorScheme);
  }

  const lines = [header, ...view, boxTopLine, inputLine, boxBottomLine, hintLine, footerLine];
  const fixed = lines.map((l) => padToWidth(clipAnsiToWidth(l, width), width));
  while (fixed.length > height) fixed.pop();
  while (fixed.length < height) fixed.push(' '.repeat(width));

  return {
    lines: fixed,
    cursor: { row: outputH + 2, col: cursorCol },
    maxScroll,
    totalOutputLines: total,
    links: screenLinks,
    visiblePagedTables,
    scrollbar: scrollbarGeometry,
  };
}

function computeScrollbarThumb(
  start: number,
  outputH: number,
  total: number,
  maxScroll: number
): { thumbTop: number; thumbHeight: number } {
  if (total <= outputH) return { thumbTop: 0, thumbHeight: 0 };
  const thumbHeight = Math.max(1, Math.round((outputH * outputH) / total));
  const denom = Math.max(1, maxScroll);
  const thumbTop = Math.min(outputH - thumbHeight, Math.round((start / denom) * (outputH - thumbHeight)));
  return { thumbTop, thumbHeight };
}

function renderScrollbar(
  thumbTop: number,
  thumbHeight: number,
  outputH: number,
  colorScheme: ColorScheme
): string[] {
  const out = new Array<string>(outputH).fill(' ');
  if (thumbHeight <= 0) return out;
  for (let i = 0; i < outputH; i++) {
    if (i >= thumbTop && i < thumbTop + thumbHeight) {
      out[i] = paint('▐', 'accent', colorScheme);
    } else {
      out[i] = paint('│', 'dim', colorScheme);
    }
  }
  return out;
}

export { toneSgr, RESET };
