import { describe, expect, it } from 'vitest';
import type { StockDetailResponse } from '../../src/shared/types.js';
import { buildStockChartBlock } from '../../src/tui/stockCharts.js';
import {
  renderChartBlock,
  type ChartBlock,
  type DualAxisChartMode,
  type HkPriceTargetChartMode,
} from '../../src/tui/render/chart.js';
import { displayWidth, stripAnsi } from '../../src/tui/render/width.js';

function makeDetail(overrides: Partial<StockDetailResponse> = {}): StockDetailResponse {
  const base = {
    stock: {
      market: 'CN',
      symbol: '600519',
      name: '贵州茅台',
      priceCurrency: 'CNY',
      latestPrice: 1500,
      priceDate: '2026-12-14',
    },
    fiscalYears: [],
    history: [],
    rollingHistory: [],
    changes: [],
    brokerEvents: [],
  };
  return { ...base, ...overrides } as unknown as StockDetailResponse;
}

const CN_FISCAL_YEARS = [
  { fiscalYear: 2025, isActual: true, netProfitCurrency: 'CNY', epsCurrency: 'CNY' },
  { fiscalYear: 2026, isActual: false, netProfitCurrency: 'CNY', epsCurrency: 'CNY', targetPriceMean: 1800 },
  { fiscalYear: 2027, isActual: false, netProfitCurrency: 'CNY', epsCurrency: 'CNY' },
];

const CN_HISTORY = [
  { date: '2026-01-05', fiscalYear: 2026, netProfit: 8.0e10, netProfitCurrency: 'CNY', price: 1500 },
  { date: '2026-01-06', fiscalYear: 2026, netProfit: 8.1e10, netProfitCurrency: 'CNY', price: 1510 },
  { date: '2026-01-05', fiscalYear: 2027, netProfit: 9.0e10, netProfitCurrency: 'CNY', price: 1500 },
];

describe('buildStockChartBlock (same modes as the Web chart tabs)', () => {
  it('offers rolling TTM first, then forecast fiscal years, with rolling selected by default', () => {
    const detail = makeDetail({
      fiscalYears: CN_FISCAL_YEARS as unknown as StockDetailResponse['fiscalYears'],
      rollingHistory: [
        { date: '2026-01-05', netProfit: 8.0e10, price: 1500, currency: 'CNY' },
        { date: '2026-01-06', netProfit: 8.1e10, price: 1510, currency: 'CNY' },
      ],
      history: CN_HISTORY as unknown as StockDetailResponse['history'],
    });
    const block = buildStockChartBlock(detail);
    expect(block).not.toBeNull();
    expect(block!.modes.map((m) => m.id)).toEqual(['rolling', 'fy:2026', 'fy:2027']);
    expect(block!.modes.map((m) => m.label)).toEqual(['滚动一致预期（TTM）', 'FY2026', 'FY2027']);
    expect(block!.modes.map((m) => m.kind)).toEqual(['dual', 'dual', 'dual']);
    expect(block!.activeIndex).toBe(0);
  });

  it('for HK puts the price/target chart first, includes target events, and prefers it when rolling history is absent', () => {
    const detail = makeDetail({
      stock: {
        market: 'HK',
        symbol: '01357',
        name: '美图公司',
        priceCurrency: 'HKD',
        latestPrice: 7.5,
        priceDate: '2026-12-14',
      } as unknown as StockDetailResponse['stock'],
      fiscalYears: [
        { fiscalYear: 2026, isActual: false, netProfitCurrency: 'HKD', epsCurrency: 'HKD', targetPriceMean: 13.28 },
      ] as unknown as StockDetailResponse['fiscalYears'],
      hkPriceHistory: [
        { date: '2026-01-05', price: 6.0, currency: 'HKD' },
        { date: '2026-01-06', price: 6.2, currency: 'HKD' },
      ],
      hkTargetEvents: [
        { date: '2026-01-06', brokerName: '华泰证券', rating: '买入', targetPrice: 13.28, currency: 'HKD', source: 'thsc' },
      ] as unknown as StockDetailResponse['hkTargetEvents'],
    });
    const block = buildStockChartBlock(detail);
    expect(block).not.toBeNull();
    expect(block!.modes.map((m) => m.id)).toEqual(['hk_price_targets']);
    expect(block!.activeIndex).toBe(0);
    const hk = block!.modes[0];
    expect(hk.kind).toBe('hk_price_targets');
    if (hk.kind === 'hk_price_targets') {
      expect(hk.prices).toHaveLength(2);
      expect(hk.events).toHaveLength(1);
      expect(hk.consensusTargetPrice).toBe(13.28);
      expect(hk.label).toBe('收盘价与机构目标价');
    }
  });

  it('returns null when there is no chartable history at all', () => {
    const detail = makeDetail({
      fiscalYears: [{ fiscalYear: 2026, isActual: false, epsCurrency: 'CNY' }] as unknown as StockDetailResponse['fiscalYears'],
    });
    expect(buildStockChartBlock(detail)).toBeNull();
  });
});

function plainLines(lines: string[]): string {
  return lines.map((l) => stripAnsi(l)).join('\n');
}

function dualMode(id: string, label: string, subtitle: string, seriesLabel: string): DualAxisChartMode {
  return {
    kind: 'dual',
    id,
    label,
    title: '一致预期净利润 vs 日频收盘价（双轴走势）',
    subtitle,
    seriesLabel,
    profitCurrency: 'CNY',
    priceCurrency: 'CNY',
    points: [
      { date: '2026-01-05', netProfit: 8.0e10, price: 1500 },
      { date: '2026-03-02', netProfit: 8.4e10, price: 1600 },
      { date: '2026-06-01', netProfit: 8.2e10, price: 1550 },
      { date: '2026-09-01', netProfit: 8.6e10, price: 1700 },
      { date: '2026-12-14', netProfit: 9.0e10, price: 1800 },
    ],
  };
}

describe('renderChartBlock', () => {
  const block: ChartBlock = {
    type: 'chart',
    activeIndex: 0,
    modes: [
      dualMode('rolling', '滚动一致预期（TTM）', '展示 2026 年以来滚动一致预期归母净利润（TTM）与日频收盘价走势', '滚动一致预期归母净利润（TTM）'),
      dualMode('fy:2027', 'FY2027', '展示 FY2027 固定财年一致预期净利润与日频收盘价的走势轨迹', 'FY2027 一致预期净利润'),
    ],
  };

  it('renders a dual-axis braille chart with title, tabs, legend, axes and dates at exact width', () => {
    const lines = renderChartBlock(block, 100, 'cn');
    for (const line of lines) expect(displayWidth(line)).toBe(100);
    const p = plainLines(lines);
    expect(p).toContain('一致预期净利润 vs 日频收盘价（双轴走势）');
    expect(p).toContain('展示 2026 年以来滚动一致预期归母净利润（TTM）与日频收盘价走势');
    expect(p).toContain('滚动一致预期（TTM）');
    expect(p).toContain('FY2027');
    expect(p).toContain('←/→ 切换图表（1/2）');
    expect(p).toContain('滚动一致预期归母净利润（TTM）（左轴，亿元）');
    expect(p).toContain('日频收盘价（右轴，元）');
    expect(p).toContain('2026-01');
    expect(p).toContain('2026-12');
    expect(/[\u2800-\u28ff]/.test(p)).toBe(true);
  });

  it('changes the chart content when activeIndex changes', () => {
    const first = plainLines(renderChartBlock(block, 100, 'cn'));
    const second = plainLines(renderChartBlock({ ...block, activeIndex: 1 }, 100, 'cn'));
    expect(first).toContain('展示 2026 年以来滚动一致预期归母净利润');
    expect(second).toContain('展示 FY2027 固定财年一致预期净利润与日频收盘价的走势轨迹');
    expect(second).toContain('←/→ 切换图表（2/2）');
    expect(second).not.toContain('展示 2026 年以来滚动一致预期归母净利润');
    expect(second).not.toBe(first);
  });

  it('keeps every line at the requested width in narrow terminals', () => {
    for (const width of [80, 40, 30, 20]) {
      const lines = renderChartBlock(block, width, 'cn');
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(displayWidth(line)).toBe(width);
    }
  });

  it('renders the HK price vs target/rating chart with markers, consensus target line and legend', () => {
    const hk: HkPriceTargetChartMode = {
      kind: 'hk_price_targets',
      id: 'hk_price_targets',
      label: '收盘价与机构目标价',
      title: '2026 收盘价 vs 机构目标价 / 评级节点（港股走势）',
      subtitle: '展示 2026 年以来港股日频收盘价，并叠加标注各机构目标价（蓝点）与评级发布节点（绿菱形，共 2 条记录）',
      prices: [
        { date: '2026-01-05', price: 6.0 },
        { date: '2026-01-06', price: 6.2 },
        { date: '2026-01-07', price: 6.4 },
      ],
      events: [
        { date: '2026-01-06', brokerName: '华泰证券', rating: '买入', targetPrice: 13.28 },
        { date: '2026-01-07', brokerName: '中信证券', rating: '买入', targetPrice: null },
      ],
      consensusTargetPrice: 13.28,
      priceCurrency: 'HKD',
    };
    const lines = renderChartBlock({ type: 'chart', activeIndex: 0, modes: [hk] }, 100, 'cn');
    for (const line of lines) expect(displayWidth(line)).toBe(100);
    const p = plainLines(lines);
    expect(p).toContain('2026 收盘价 vs 机构目标价 / 评级节点（港股走势）');
    expect(p).toContain('日频收盘价（港元）');
    expect(p).toContain('机构目标价');
    expect(p).toContain('评级发布（无目标价）');
    expect(p).toContain('一致预期目标价 13.28 港元');
    expect(p).toContain('●');
    expect(p).toContain('◆');
    expect(p).toContain('┄');
    expect(/[\u2800-\u28ff]/.test(p)).toBe(true);
    // single mode: no switching hint
    expect(p).not.toContain('切换图表');
  });

  it('shows a snapshot note when a chart has a single trading day', () => {
    const single = dualMode('rolling', '滚动一致预期（TTM）', '展示 2026 年以来滚动一致预期归母净利润（TTM）与日频收盘价走势', '滚动一致预期归母净利润（TTM）');
    single.points = [{ date: '2026-12-14', netProfit: 9.0e10, price: 1800 }];
    const lines = renderChartBlock({ type: 'chart', activeIndex: 0, modes: [single] }, 80, 'cn');
    for (const line of lines) expect(displayWidth(line)).toBe(80);
    expect(plainLines(lines)).toContain('仅积累 1 个交易日');
  });
});
