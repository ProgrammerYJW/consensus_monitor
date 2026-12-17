/**
 * Structured output blocks returned by command handlers, and their renderer
 * into fixed-width ANSI lines. Pure: (blocks, width, colorScheme) -> string[]
 * (plus clickable link spans for table cells with a `link` URL).
 */
import { clipAnsiToWidth, displayWidth, padToWidth, stripAnsi, truncateToWidth, wrapText } from './width.js';
import { paint, type ColorScheme, type Tone } from './theme.js';
import { renderChartBlock, type ChartBlock } from './chart.js';

export interface Cell {
  text: string;
  tone?: Tone;
  /** when set, the rendered cell is clickable and opens this URL */
  link?: string;
}

export type CellInput = string | Cell;

export interface TableColumn {
  header: string;
  align?: 'left' | 'right' | 'center';
  /** hard cap used during width allocation */
  maxWidth?: number;
  /** minimum width kept while shrinking; defaults to min(header width, 6) */
  minWidth?: number;
  /** wrap cell text onto multiple lines instead of truncating (for full titles) */
  wrap?: boolean;
}

export interface TableBlock {
  type: 'table';
  columns: TableColumn[];
  rows: CellInput[][];
  footnote?: string;
  emptyText?: string;
  /** When set, render one page of rows at a time; the app flips pages with ←/→. */
  pagination?: { pageSize: number };
  /** Current 0-based page (updated in place by TuiApp; defaults to 0). */
  page?: number;
  /** Optional navigation hint; defaults to ←/→ when no other widget owns the arrows. */
  pageHint?: string;
  /** Keep this table fully expanded (e.g. the income statement must not paginate). */
  noAutoPagination?: boolean;
}

export interface TextBlock {
  type: 'text';
  text: string;
  tone?: Tone;
}

export interface KVItem {
  label: string;
  value: string;
  tone?: Tone;
}

export interface KVBlock {
  type: 'kv';
  title?: string;
  items: KVItem[];
}

export interface DividerBlock {
  type: 'divider';
  label?: string;
}

export type OutputBlock = TableBlock | TextBlock | KVBlock | DividerBlock | ChartBlock;

/** Clickable span in a block's rendered lines (line/col are 0-based cells). */
export interface LinkSpan {
  line: number;
  colStart: number;
  colEnd: number;
  url: string;
}

export interface PagedTableRange {
  block: TableBlock;
  /** First rendered content line of the table block (0-based). */
  startLine: number;
  /** Last rendered content line of the table block (0-based). */
  endLine: number;
}

export interface RenderedBlock {
  lines: string[];
  links: LinkSpan[];
  /** Paged tables with their line ranges inside this rendered block. */
  pagedTables?: PagedTableRange[];
}

export function text(value: string, tone?: Tone): TextBlock {
  return { type: 'text', text: value, tone };
}

export function kv(items: Array<[string, string, Tone?]>, title?: string): KVBlock {
  return {
    type: 'kv',
    title,
    items: items.map(([label, value, tone]) => ({ label, value, tone })),
  };
}

function toCell(input: CellInput): Cell {
  return typeof input === 'string' ? { text: input } : input;
}

function allocateWidths(columns: TableColumn[], rows: Cell[][], avail: number): number[] {
  const sep = 2;
  const natural: number[] = [];
  const mins: number[] = [];
  columns.forEach((col, ci) => {
    const headerW = displayWidth(col.header);
    let maxW = headerW;
    for (const row of rows) {
      const cell = row[ci];
      if (cell) maxW = Math.max(maxW, displayWidth(cell.text));
    }
    if (col.maxWidth && maxW > col.maxWidth) maxW = col.maxWidth;
    const minW = Math.max(1, Math.min(col.minWidth ?? Math.min(headerW, 6), col.maxWidth ?? Infinity));
    natural.push(Math.max(maxW, minW));
    mins.push(minW);
  });

  const totalFor = (ws: number[]) => ws.reduce((a, b) => a + b, 0) + sep * Math.max(0, columns.length - 1);
  const widths = natural.slice();
  let guard = 0;
  while (totalFor(widths) > avail && guard++ < 2000) {
    // shrink the widest column that is still above its minimum
    let best = -1;
    let bestSlack = 0;
    for (let i = 0; i < widths.length; i++) {
      const slack = widths[i] - mins[i];
      if (slack > bestSlack) {
        bestSlack = slack;
        best = i;
      }
    }
    if (best >= 0) {
      widths[best] -= 1;
      continue;
    }
    // all columns at minimum: squeeze the widest further (down to 1)
    let widest = -1;
    let widestW = 1;
    for (let i = 0; i < widths.length; i++) {
      if (widths[i] > widestW) {
        widestW = widths[i];
        widest = i;
      }
    }
    if (widest < 0) break;
    widths[widest] -= 1;
  }
  return widths;
}

function renderTableWithLinks(block: TableBlock, width: number, colorScheme: ColorScheme): RenderedBlock {
  const allRows: Cell[][] = block.rows.map((r) => r.map(toCell));
  const lines: string[] = [];
  const links: LinkSpan[] = [];
  const cols = block.columns;
  if (cols.length === 0) return { lines, links };

  const pageSize = block.pagination ? Math.max(1, Math.round(block.pagination.pageSize)) : 0;
  const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(allRows.length / pageSize)) : 1;
  const page = pageSize > 0 ? Math.max(0, Math.min(totalPages - 1, Math.round(block.page ?? 0))) : 0;
  const rows = pageSize > 0 ? allRows.slice(page * pageSize, (page + 1) * pageSize) : allRows;

  // Widths are allocated from *all* rows so the column layout stays stable across pages.
  const widths = allocateWidths(cols, allRows, width);
  const offsets: number[] = [];
  let cursor = 0;
  for (const w of widths) {
    offsets.push(cursor);
    cursor += w + 2;
  }
  const sep = '  ';

  // header
  const headerCells = cols.map((col, i) =>
    paint(padToWidth(truncateToWidth(col.header, widths[i]), widths[i], col.align ?? 'left'), 'title', colorScheme)
  );
  lines.push(clipAnsiToWidth(headerCells.join(sep), width));
  lines.push(paint('─'.repeat(Math.max(0, width)), 'dim', colorScheme));

  if (rows.length === 0) {
    const msg = block.emptyText ?? '暂无数据';
    for (const l of wrapText(msg, Math.max(1, width))) {
      lines.push(paint(padToWidth(l, width), 'muted', colorScheme));
    }
  } else {
    for (const row of rows) {
      const cellLines: string[][] = cols.map((col, i) => {
        const cell = row[i] ?? { text: '' };
        if (col.wrap) {
          const wrapped = wrapText(cell.text === '' ? '—' : cell.text, Math.max(1, widths[i]));
          return wrapped.length > 0 ? wrapped : [''];
        }
        return [truncateToWidth(cell.text, widths[i])];
      });
      const rowH = Math.max(1, ...cellLines.map((ls) => ls.length));
      for (let li = 0; li < rowH; li++) {
        const parts: string[] = [];
        for (let ci = 0; ci < cols.length; ci++) {
          const col = cols[ci];
          const cell = row[ci] ?? { text: '' };
          const raw = cellLines[ci][li] ?? '';
          const padded = padToWidth(raw, widths[ci], col.align ?? 'left');
          const tone = cell.tone ?? (cell.link ? 'link' : undefined);
          parts.push(paint(padded, tone, colorScheme));
          if (cell.link && li < cellLines[ci].length) {
            links.push({
              line: lines.length,
              colStart: offsets[ci],
              colEnd: offsets[ci] + widths[ci],
              url: cell.link,
            });
          }
        }
        lines.push(clipAnsiToWidth(parts.join(sep), width));
      }
    }
  }

  if (block.footnote) {
    const note = block.footnote.startsWith('注：') ? block.footnote : `注：${block.footnote}`;
    for (const l of wrapText(note, Math.max(1, width))) {
      lines.push(paint(padToWidth(l, width), 'dim', colorScheme));
    }
  }
  if (pageSize > 0 && totalPages > 1) {
    const nav = `第 ${page + 1}/${totalPages} 页 · 共 ${allRows.length} 条 · ${
      block.pageHint ?? '输入框为空时按 ←/→ 翻页'
    }`;
    lines.push(paint(padToWidth(truncateToWidth(nav, Math.max(1, width)), width), 'accent', colorScheme));
  }
  return { lines, links };
}

function renderTitleLines(title: string, width: number, colorScheme: ColorScheme): string[] {
  const inner = Math.max(1, width - 2);
  const wrapped = wrapText(title, inner);
  return wrapped.map((l, idx) => {
    const prefix = idx === 0 ? paint('▍ ', 'accent', colorScheme) : '  ';
    return padToWidth(prefix + paint(l, 'title', colorScheme), width);
  });
}

function renderKV(block: KVBlock, width: number, colorScheme: ColorScheme): string[] {
  const lines: string[] = [];
  if (block.title) {
    lines.push(...renderTitleLines(block.title, width, colorScheme));
  }
  const labelW = Math.min(
    16,
    block.items.reduce((m, it) => Math.max(m, displayWidth(it.label)), 0)
  );
  for (const item of block.items) {
    const prefix = paint(padToWidth(item.label, labelW), 'muted', colorScheme) + '  ';
    const valueW = Math.max(1, width - labelW - 2);
    const valueLines = wrapText(item.value, valueW);
    valueLines.forEach((vl, idx) => {
      if (idx === 0) {
        lines.push(padToWidth(prefix + paint(vl, item.tone, colorScheme), width));
      } else {
        lines.push(padToWidth(' '.repeat(labelW + 2) + paint(vl, item.tone, colorScheme), width));
      }
    });
  }
  return lines;
}

function renderDivider(block: DividerBlock, width: number, colorScheme: ColorScheme): string[] {
  if (block.label) {
    const label = ` ${block.label} `;
    const lw = displayWidth(label);
    const fill = Math.max(0, width - 2 - lw);
    const line = paint('──', 'dim', colorScheme) + paint(label, 'title', colorScheme) + paint('─'.repeat(fill), 'dim', colorScheme);
    return [clipAnsiToWidth(padToWidth(line, width), width)];
  }
  return [paint('─'.repeat(Math.max(0, width)), 'dim', colorScheme)];
}

export function renderBlockWithLinks(
  block: OutputBlock,
  width: number,
  colorScheme: ColorScheme = 'cn'
): RenderedBlock {
  const w = Math.max(10, width);
  switch (block.type) {
    case 'text': {
      if (block.tone === 'title') {
        return { lines: renderTitleLines(block.text, w, colorScheme), links: [] };
      }
      const lines = wrapText(block.text, w);
      return { lines: lines.map((l) => paint(padToWidth(l, w), block.tone, colorScheme)), links: [] };
    }
    case 'table': {
      const r = renderTableWithLinks(block, w, colorScheme);
      return { lines: r.lines.map((l) => padToWidth(l, w)), links: r.links };
    }
    case 'kv':
      return { lines: renderKV(block, w, colorScheme).map((l) => padToWidth(l, w)), links: [] };
    case 'divider':
      return { lines: renderDivider(block, w, colorScheme), links: [] };
    case 'chart':
      return { lines: renderChartBlock(block, w, colorScheme).map((l) => padToWidth(l, w)), links: [] };
  }
}

export function renderBlock(block: OutputBlock, width: number, colorScheme: ColorScheme = 'cn'): string[] {
  return renderBlockWithLinks(block, width, colorScheme).lines;
}

export function renderBlocksWithLinks(
  blocks: OutputBlock[],
  width: number,
  colorScheme: ColorScheme = 'cn'
): RenderedBlock {
  const lines: string[] = [];
  const links: LinkSpan[] = [];
  const pagedTables: PagedTableRange[] = [];
  for (const b of blocks) {
    const startsSection =
      (b.type === 'text' && b.tone === 'title') || (b.type === 'kv' && Boolean(b.title)) || b.type === 'chart';
    if (startsSection && lines.length > 0) lines.push(' '.repeat(width));
    const startLine = lines.length;
    const r = renderBlockWithLinks(b, width, colorScheme);
    const offset = lines.length;
    for (const link of r.links) links.push({ ...link, line: link.line + offset });
    lines.push(...r.lines);
    if (b.type === 'table' && b.pagination) {
      const pageSize = Math.max(1, Math.round(b.pagination.pageSize));
      const pageCount = Math.max(1, Math.ceil(b.rows.length / pageSize));
      if (pageCount > 1) {
        pagedTables.push({ block: b, startLine, endLine: lines.length - 1 });
      }
    }
  }
  return { lines, links, pagedTables };
}

export function renderBlocks(blocks: OutputBlock[], width: number, colorScheme: ColorScheme = 'cn'): string[] {
  return renderBlocksWithLinks(blocks, width, colorScheme).lines;
}

export function blocksToPlainText(blocks: OutputBlock[], width: number): string {
  return renderBlocks(blocks, width, 'cn')
    .map((l) => stripAnsi(l).replace(/\s+$/, ''))
    .join('\n');
}
