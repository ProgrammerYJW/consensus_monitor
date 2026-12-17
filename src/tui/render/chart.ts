/**
 * Stock trend charts for the TUI (/stock). Data-focused types live here so
 * both the command layer and the renderer can share them.
 *
 * Two chart families mirror the Web detail page:
 *  - dual: consensus net profit (left axis) vs daily close price (right axis)
 *  - hk_price_targets: close price vs broker target prices / rating events
 */
import { formatPriceByCurrency, getCurrencyUnitZh } from '../../shared/valuation.js';
import { clipAnsiToWidth, displayWidth, padToWidth, wrapText } from './width.js';
import { paint, type ColorScheme, type Tone } from './theme.js';

export interface ChartPoint {
  date: string;
  netProfit: number | null;
  price: number | null;
}

export interface HkChartPricePoint {
  date: string;
  price: number;
}

export interface HkChartEventPoint {
  date: string;
  brokerName: string;
  rating: string | null;
  targetPrice: number | null;
}

export interface DualAxisChartMode {
  kind: 'dual';
  id: string;
  /** Short tab label, e.g. 滚动一致预期（TTM） / FY2027 */
  label: string;
  title: string;
  subtitle: string;
  points: ChartPoint[];
  seriesLabel: string;
  profitCurrency: string;
  priceCurrency: string;
}

export interface HkPriceTargetChartMode {
  kind: 'hk_price_targets';
  id: 'hk_price_targets';
  label: string;
  title: string;
  subtitle: string;
  prices: HkChartPricePoint[];
  events: HkChartEventPoint[];
  consensusTargetPrice: number | null;
  priceCurrency: string;
}

export type StockChartMode = DualAxisChartMode | HkPriceTargetChartMode;

export interface ChartBlock {
  type: 'chart';
  modes: StockChartMode[];
  /** Current 0-based mode (updated in place by TuiApp's ←/→ keys). */
  activeIndex: number;
}

const PLOT_ROWS = 12;
const MIN_PLOT_COLS = 12;

interface Axis {
  min: number;
  max: number;
  step: number;
  ticks: number[];
}

interface TickEntry {
  row: number;
  label: string;
}

const BRAILLE_DOT_BITS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

/** 2×4 dot grid per terminal cell (Unicode braille U+2800..U+28FF). */
class BrailleCanvas {
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  private readonly cells: number[][];

  constructor(readonly rows: number, readonly cols: number) {
    this.pixelWidth = cols * 2;
    this.pixelHeight = rows * 4;
    this.cells = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  }

  point(px: number, py: number): void {
    if (this.pixelWidth === 0 || this.pixelHeight === 0) return;
    const x = Math.max(0, Math.min(this.pixelWidth - 1, Math.round(px)));
    const y = Math.max(0, Math.min(this.pixelHeight - 1, Math.round(py)));
    const cx = Math.floor(x / 2);
    const cy = Math.floor(y / 4);
    this.cells[cy][cx] |= BRAILLE_DOT_BITS[y % 4][x % 2];
  }

  line(x0: number, y0: number, x1: number, y1: number): void {
    let x = Math.round(x0);
    let y = Math.round(y0);
    const ex = Math.round(x1);
    const ey = Math.round(y1);
    const dx = Math.abs(ex - x);
    const dy = -Math.abs(ey - y);
    const sx = x < ex ? 1 : -1;
    const sy = y < ey ? 1 : -1;
    let err = dx + dy;
    let guard = 0;
    while (guard++ < 10000) {
      this.point(x, y);
      if (x === ex && y === ey) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
  }

  maskAt(row: number, col: number): number {
    return this.cells[row]?.[col] ?? 0;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isNum(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const exp = Math.floor(Math.log10(raw));
  const frac = raw / 10 ** exp;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
  return nice * 10 ** exp;
}

function roundToStep(v: number, step: number): number {
  const digits = clamp(Math.ceil(-Math.log10(step)) + 2, 0, 12);
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

function niceAxis(values: number[], targetTicks = 5): Axis | null {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return null;
  let min = Math.min(...finite);
  let max = Math.max(...finite);
  if (min === max) {
    const pad = Math.abs(min) * 0.05 || 1;
    min -= pad;
    max += pad;
  }
  const step = niceStep((max - min) / Math.max(1, targetTicks - 1));
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const safeLo = Number.isFinite(lo) ? lo : min;
  const safeHi = Number.isFinite(hi) && hi > safeLo ? hi : max === safeLo ? safeLo + step : max;
  const ticks: number[] = [];
  for (let v = safeLo, i = 0; v <= safeHi + step * 1e-6 && i < 20; v += step, i++) {
    ticks.push(roundToStep(v, step));
  }
  return { min: safeLo, max: safeHi, step, ticks };
}

function valueToPixel(v: number, axis: Axis, heightPixels: number): number {
  const ratio = (v - axis.min) / (axis.max - axis.min);
  return clamp(Math.round((1 - ratio) * (heightPixels - 1)), 0, heightPixels - 1);
}

function valueToRow(v: number, axis: Axis, rows: number): number {
  const ratio = (v - axis.min) / (axis.max - axis.min);
  return clamp(Math.round((1 - ratio) * (rows - 1)), 0, rows - 1);
}

function buildTickEntries(
  axis: Axis | null,
  rows: number,
  format: (v: number) => string
): { entries: TickEntry[]; width: number } {
  if (!axis) return { entries: [], width: 0 };
  const usedRows = new Set<number>();
  const entries: TickEntry[] = [];
  for (const tick of axis.ticks) {
    const row = valueToRow(tick, axis, rows);
    if (usedRows.has(row)) continue;
    usedRows.add(row);
    entries.push({ row, label: format(tick) });
  }
  const width = entries.reduce((m, e) => Math.max(m, displayWidth(e.label)), 0);
  return { entries, width };
}

function formatProfitTick(v: number, axis: Axis, divisor: number, useYi: boolean): string {
  const scaled = v / divisor;
  const stepScaled = Math.abs(axis.step / divisor);
  let decimals = useYi ? 1 : 0;
  if (stepScaled > 0 && stepScaled < 1) {
    decimals = Math.max(decimals, Math.min(4, Math.ceil(-Math.log10(stepScaled))));
  }
  const zero = Math.abs(scaled) < 10 ** -(decimals + 2);
  return (zero ? 0 : scaled).toFixed(decimals);
}

function formatPriceTick(v: number, axis: Axis): string {
  const step = Math.abs(axis.step);
  const decimals = step < 0.001 ? 4 : step < 0.01 ? 3 : 2;
  const zero = Math.abs(v) < 10 ** -(decimals + 2);
  return (zero ? 0 : v).toFixed(decimals);
}

function dateLabelRow(dates: string[], width: number): string {
  if (width <= 0 || dates.length === 0) return ' '.repeat(Math.max(0, width));
  const first = dates[0];
  const last = dates[dates.length - 1];
  const firstMs = Date.parse(`${first}T00:00:00`);
  const lastMs = Date.parse(`${last}T00:00:00`);
  const spanDays = Number.isFinite(firstMs) && Number.isFinite(lastMs) ? (lastMs - firstMs) / 86400000 : Infinity;
  const shortRange = spanDays <= 45;
  const labelOf = (d: string) => (shortRange ? d.slice(0, 10) : d.slice(0, 7));
  const labelWidth = shortRange ? 10 : 7;
  if (width < labelWidth) return ' '.repeat(width);
  const maxLabels = Math.max(2, Math.min(6, Math.floor((width + 2) / (labelWidth + 2))));
  const count = Math.min(dates.length, maxLabels);
  const indices: number[] = [];
  for (let i = 0; i < count; i++) {
    const idx = count === 1 ? 0 : Math.round((i * (dates.length - 1)) / (count - 1));
    if (indices[indices.length - 1] !== idx) indices.push(idx);
  }
  const chars = new Array<string>(width).fill(' ');
  let lastEnd = -2;
  for (const idx of indices) {
    const label = labelOf(dates[idx]);
    const pos =
      dates.length <= 1 ? 0 : Math.round((idx / (dates.length - 1)) * Math.max(0, width - labelWidth));
    const start = clamp(pos, 0, Math.max(0, width - labelWidth));
    if (start <= lastEnd + 1) continue;
    for (let i = 0; i < label.length && start + i < width; i++) chars[start + i] = label[i];
    lastEnd = start + label.length - 1;
  }
  return chars.join('');
}

function layoutTokens(tokens: string[], width: number): string[] {
  const lines: string[] = [];
  let current = '';
  let currentW = 0;
  for (const token of tokens) {
    const tw = displayWidth(token);
    if (tw === 0) continue;
    if (currentW > 0 && currentW + 2 + tw > width) {
      lines.push(current);
      current = '';
      currentW = 0;
    }
    if (tw > width) {
      if (currentW > 0) {
        lines.push(current);
        current = '';
        currentW = 0;
      }
      lines.push(clipAnsiToWidth(token, width));
      continue;
    }
    current += `${currentW > 0 ? '  ' : ''}${token}`;
    currentW += (currentW > 0 ? 2 : 0) + tw;
  }
  if (currentW > 0) lines.push(current);
  return lines.map((l) => padToWidth(l, width));
}

function reportLines(text: string, width: number, colorScheme: ColorScheme, tone: Tone = 'dim'): string[] {
  return wrapText(text, Math.max(1, width)).map((line) => paint(padToWidth(line, width), tone, colorScheme));
}

function renderTitleLines(title: string, width: number, colorScheme: ColorScheme): string[] {
  const inner = Math.max(1, width - 2);
  return wrapText(title, inner).map((line, i) =>
    padToWidth(
      (i === 0 ? paint('▍ ', 'accent', colorScheme) : '  ') + paint(line, 'title', colorScheme),
      width
    )
  );
}

function renderSides(left: string, right: string, width: number): string {
  const lw = displayWidth(left);
  const rw = displayWidth(right);
  if (rw === 0) return padToWidth(clipAnsiToWidth(left, width), width);
  if (lw + 1 + rw <= width) {
    return padToWidth(left, width - rw - 1) + ' ' + right;
  }
  if (width - rw - 1 >= 18) {
    return padToWidth(clipAnsiToWidth(left, width - rw - 1), width - rw - 1) + ' ' + right;
  }
  return padToWidth(clipAnsiToWidth(left, width), width);
}

function renderModeTabs(block: ChartBlock, active: number, width: number, colorScheme: ColorScheme): string {
  const tokens = block.modes.map((m, i) =>
    i === active ? paint(` ${m.label} `, 'badge', colorScheme) : paint(m.label, 'muted', colorScheme)
  );
  const left = tokens.join('  ');
  const right = paint(`←/→ 切换图表（${active + 1}/${block.modes.length}）`, 'dim', colorScheme);
  return renderSides(left, right, width);
}

function drawLineSeries(canvas: BrailleCanvas, values: Array<number | null>, axis: Axis | null): void {
  if (!axis) return;
  let prev: { x: number; y: number } | null = null;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (!isNum(value)) continue;
    const x = values.length <= 1 ? 0 : Math.round((i * (canvas.pixelWidth - 1)) / (values.length - 1));
    const y = valueToPixel(value, axis, canvas.pixelHeight);
    if (prev) canvas.line(prev.x, prev.y, x, y);
    else canvas.point(x, y);
    prev = { x, y };
  }
}

function renderDualMode(mode: DualAxisChartMode, width: number, colorScheme: ColorScheme): string[] {
  const points = mode.points
    .filter((p) => p.date && (isNum(p.netProfit) || isNum(p.price)))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (points.length <= 1) {
    return reportLines(
      points.length === 1
        ? '当前该口径仅积累 1 个交易日快照，持续每日同步后将自动绘出连续走势曲线。'
        : '暂无历史走势数据',
      width,
      colorScheme
    );
  }

  const profitValues = points.map((p) => p.netProfit).filter((v): v is number => isNum(v));
  const priceValues = points.map((p) => p.price).filter((v): v is number => isNum(v));
  const profitAxis = niceAxis(profitValues, 5);
  const priceAxis = niceAxis(priceValues, 5);
  if (!profitAxis && !priceAxis) {
    return reportLines('暂无历史走势数据', width, colorScheme);
  }

  const maxAbsProfit = profitValues.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const useYi = profitValues.length === 0 ? true : maxAbsProfit >= 1e8;
  const profitDivisor = useYi ? 1e8 : 1e4;
  const left = buildTickEntries(profitAxis, PLOT_ROWS, (v) => formatProfitTick(v, profitAxis!, profitDivisor, useYi));
  const right = buildTickEntries(priceAxis, PLOT_ROWS, (v) => formatPriceTick(v, priceAxis!));
  const leftW = left.width;
  const rightW = right.width;
  const plotW = width - leftW - rightW - 2;
  if (plotW < MIN_PLOT_COLS) {
    return reportLines('终端宽度不足，无法绘制走势图（请加宽终端）', width, colorScheme);
  }

  const profitCanvas = new BrailleCanvas(PLOT_ROWS, plotW);
  const priceCanvas = new BrailleCanvas(PLOT_ROWS, plotW);
  drawLineSeries(
    profitCanvas,
    points.map((p) => p.netProfit),
    profitAxis
  );
  drawLineSeries(
    priceCanvas,
    points.map((p) => p.price),
    priceAxis
  );

  const leftByRow = new Map(left.entries.map((e) => [e.row, e.label]));
  const rightByRow = new Map(right.entries.map((e) => [e.row, e.label]));
  const gridRows = new Set(
    (profitAxis ? left.entries : right.entries)
      .map((e) => e.row)
      .filter((row) => row > 0 && row < PLOT_ROWS - 1)
  );

  const plotLines: string[] = [];
  for (let r = 0; r < PLOT_ROWS; r++) {
    let content = '';
    for (let c = 0; c < plotW; c++) {
      const profitMask = profitCanvas.maskAt(r, c);
      const priceMask = priceCanvas.maskAt(r, c);
      const mask = profitMask | priceMask;
      if (mask) {
        content += paint(String.fromCodePoint(0x2800 + mask), priceMask ? 'warning' : 'accent', colorScheme);
      } else if (gridRows.has(r) && c % 2 === 0) {
        content += paint('·', 'dim', colorScheme);
      } else {
        content += ' ';
      }
    }
    plotLines.push(
      paint(padToWidth(leftByRow.get(r) ?? '', leftW, 'right'), 'muted', colorScheme) +
        paint('│', 'dim', colorScheme) +
        content +
        paint('│', 'dim', colorScheme) +
        paint(padToWidth(rightByRow.get(r) ?? '', rightW), 'muted', colorScheme)
    );
  }

  const bottom =
    ' '.repeat(leftW) +
    paint(`└${'─'.repeat(plotW)}┘`, 'dim', colorScheme) +
    ' '.repeat(rightW);
  const dateText = dateLabelRow(
    points.map((p) => p.date),
    plotW
  );
  const dateLine =
    ' '.repeat(leftW + 1) +
    paint(padToWidth(dateText, plotW), 'muted', colorScheme) +
    ' '.repeat(1 + rightW);

  const profitUnit = `${useYi ? '亿' : '万'}${getCurrencyUnitZh(mode.profitCurrency)}`;
  const priceUnit = getCurrencyUnitZh(mode.priceCurrency);
  const legend: string[] = [
    `${paint('●', 'accent', colorScheme)} ${mode.seriesLabel}（左轴，${profitUnit}）${
      profitAxis ? '' : paint('（无数据）', 'muted', colorScheme)
    }`,
    `${paint('●', 'warning', colorScheme)} 日频收盘价（右轴，${priceUnit}）${
      priceAxis ? '' : paint('（无数据）', 'muted', colorScheme)
    }`,
  ];

  return [...layoutTokens(legend, width), ...plotLines, bottom, dateLine];
}

/** Snap an event date to the first trading date on/after it (same rule as the Web HK chart). */
function snapToTradingDate(targetDate: string, tradingDates: string[]): string | null {
  if (tradingDates.length === 0) return null;
  const first = tradingDates[0];
  const last = tradingDates[tradingDates.length - 1];
  if (targetDate < first) {
    const diff = (Date.parse(`${first}T00:00:00`) - Date.parse(`${targetDate}T00:00:00`)) / 86400000;
    return Number.isFinite(diff) && diff <= 5 ? first : null;
  }
  if (targetDate > last) {
    const diff = (Date.parse(`${targetDate}T00:00:00`) - Date.parse(`${last}T00:00:00`)) / 86400000;
    return Number.isFinite(diff) && diff <= 5 ? last : null;
  }
  let lo = 0;
  let hi = tradingDates.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tradingDates[mid] < targetDate) lo = mid + 1;
    else hi = mid;
  }
  return tradingDates[lo];
}

function renderHkMode(mode: HkPriceTargetChartMode, width: number, colorScheme: ColorScheme): string[] {
  const prices = mode.prices
    .filter((p) => p.date && isNum(p.price) && p.price > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (prices.length <= 1) {
    return reportLines(
      prices.length === 1
        ? '当前该口径仅积累 1 个交易日快照，持续每日同步后将自动绘出连续走势曲线。'
        : '暂无历史走势数据',
      width,
      colorScheme
    );
  }

  const tradingDates = prices.map((p) => p.date);
  const priceByDate = new Map(prices.map((p) => [p.date, p.price]));
  const eventTargets = mode.events
    .map((e) => e.targetPrice)
    .filter((v): v is number => isNum(v) && v > 0);
  const consensusTarget = isNum(mode.consensusTargetPrice) && mode.consensusTargetPrice > 0 ? mode.consensusTargetPrice : null;
  const axis = niceAxis(
    [...prices.map((p) => p.price), ...eventTargets, ...(consensusTarget != null ? [consensusTarget] : [])],
    5
  );
  if (!axis) return reportLines('暂无历史走势数据', width, colorScheme);

  const left = buildTickEntries(axis, PLOT_ROWS, (v) => formatPriceTick(v, axis));
  const leftW = left.width;
  const rightW = 0;
  const plotW = width - leftW - rightW - 2;
  if (plotW < MIN_PLOT_COLS) {
    return reportLines('终端宽度不足，无法绘制走势图（请加宽终端）', width, colorScheme);
  }

  const priceCanvas = new BrailleCanvas(PLOT_ROWS, plotW);
  drawLineSeries(
    priceCanvas,
    prices.map((p) => p.price),
    axis
  );

  const markers = new Map<number, { char: string; tone: Tone }>();
  let hasTargetMarker = false;
  let hasRatingMarker = false;
  for (const event of mode.events) {
    const snapped = snapToTradingDate(event.date, tradingDates);
    if (!snapped) continue;
    const idx = tradingDates.indexOf(snapped);
    if (idx < 0) continue;
    const col = prices.length <= 1 ? 0 : Math.round((idx * (plotW - 1)) / (prices.length - 1));
    if (isNum(event.targetPrice) && event.targetPrice > 0) {
      const row = valueToRow(event.targetPrice, axis, PLOT_ROWS);
      const key = row * plotW + col;
      const existing = markers.get(key);
      if (!existing || existing.char !== '●') markers.set(key, { char: '●', tone: 'accent' });
      hasTargetMarker = true;
    } else {
      const px = priceByDate.get(snapped);
      if (px == null) continue;
      const row = valueToRow(px, axis, PLOT_ROWS);
      const key = row * plotW + col;
      if (!markers.has(key)) markers.set(key, { char: '◆', tone: 'success' });
      hasRatingMarker = true;
    }
  }
  const targetRow = consensusTarget != null ? valueToRow(consensusTarget, axis, PLOT_ROWS) : null;
  const leftByRow = new Map(left.entries.map((e) => [e.row, e.label]));
  const gridRows = new Set(
    left.entries.map((e) => e.row).filter((row) => row > 0 && row < PLOT_ROWS - 1)
  );

  const plotLines: string[] = [];
  for (let r = 0; r < PLOT_ROWS; r++) {
    let content = '';
    for (let c = 0; c < plotW; c++) {
      const marker = markers.get(r * plotW + c);
      const mask = priceCanvas.maskAt(r, c);
      if (marker) {
        content += paint(marker.char, marker.tone, colorScheme);
      } else if (mask) {
        content += paint(String.fromCodePoint(0x2800 + mask), 'warning', colorScheme);
      } else if (targetRow === r) {
        content += paint('┄', 'accent', colorScheme);
      } else if (gridRows.has(r) && c % 2 === 0) {
        content += paint('·', 'dim', colorScheme);
      } else {
        content += ' ';
      }
    }
    plotLines.push(
      paint(padToWidth(leftByRow.get(r) ?? '', leftW, 'right'), 'muted', colorScheme) +
        paint('│', 'dim', colorScheme) +
        content +
        paint('│', 'dim', colorScheme)
    );
  }

  const bottom = ' '.repeat(leftW) + paint(`└${'─'.repeat(plotW)}┘`, 'dim', colorScheme);
  const dateText = dateLabelRow(tradingDates, plotW);
  const dateLine = ' '.repeat(leftW + 1) + paint(padToWidth(dateText, plotW), 'muted', colorScheme) + ' ';
  const unit = getCurrencyUnitZh(mode.priceCurrency);
  const legend: string[] = [
    `${paint('●', 'warning', colorScheme)} 日频收盘价（${unit}）`,
  ];
  if (hasTargetMarker) legend.push(`${paint('●', 'accent', colorScheme)} 机构目标价`);
  if (hasRatingMarker) legend.push(`${paint('◆', 'success', colorScheme)} 评级发布（无目标价）`);
  if (consensusTarget != null) {
    legend.push(
      `${paint('┄', 'accent', colorScheme)} 一致预期目标价 ${formatPriceByCurrency(consensusTarget, mode.priceCurrency)}`
    );
  }

  return [...layoutTokens(legend, width), ...plotLines, bottom, dateLine];
}

/**
 * Render a stock chart block to fixed-width ANSI lines. The title/subtitle
 * reflect the active mode; when there is more than one mode, a tab row shows
 * all modes and the ←/→ switching hint.
 */
export function renderChartBlock(block: ChartBlock, width: number, colorScheme: ColorScheme): string[] {
  const w = Math.max(1, width);
  if (!block.modes || block.modes.length === 0) {
    return reportLines('暂无历史走势数据', w, colorScheme);
  }
  const active = clamp(Math.round(block.activeIndex), 0, block.modes.length - 1);
  const mode = block.modes[active];
  const lines: string[] = [];
  lines.push(...renderTitleLines(mode.title, w, colorScheme));
  if (mode.subtitle) {
    lines.push(...wrapText(mode.subtitle, w).map((l) => padToWidth(paint(l, 'dim', colorScheme), w)));
  }
  if (block.modes.length > 1) {
    lines.push(renderModeTabs(block, active, w, colorScheme));
  }
  lines.push(
    ...(mode.kind === 'dual'
      ? renderDualMode(mode, w, colorScheme)
      : renderHkMode(mode as HkPriceTargetChartMode, w, colorScheme))
  );
  return lines.map((line) => padToWidth(clipAnsiToWidth(line, w), w));
}
