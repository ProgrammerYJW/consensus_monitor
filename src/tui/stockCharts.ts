/**
 * Build the /stock chart block from a StockDetailResponse, mirroring the Web
 * detail page's chart tabs and defaults:
 *   default = rolling TTM if available, else HK price/targets, else first FY.
 * Tab order from the Web page: HK price/targets, rolling TTM, forecast FYs.
 */
import type { StockDetailResponse } from '../shared/types.js';
import type { ChartBlock, StockChartMode } from './render/chart.js';

function firstYear(dates: Array<{ date: string }>): string {
  const first = dates.find((d) => /^\d{4}/.test(d.date));
  return first ? first.date.slice(0, 4) : '';
}

export function buildStockChartBlock(detail: StockDetailResponse): ChartBlock | null {
  const modes: StockChartMode[] = [];
  const priceCurrency = detail.stock.priceCurrency || 'CNY';
  const primaryFy = detail.fiscalYears.find((f) => !f.isActual) ?? detail.fiscalYears[0];

  // 1) HK: 2026 close price with broker target prices / rating nodes
  const hkPrices = [...(detail.hkPriceHistory ?? [])]
    .filter((p) => Number.isFinite(p.price) && p.price > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (hkPrices.length > 0) {
    const events = [...(detail.hkTargetEvents ?? [])].sort((a, b) => a.date.localeCompare(b.date));
    const year = firstYear(hkPrices);
    modes.push({
      kind: 'hk_price_targets',
      id: 'hk_price_targets',
      label: '收盘价与机构目标价',
      title: `${year ? `${year} ` : ''}收盘价 vs 机构目标价 / 评级节点（港股走势）`,
      subtitle: `展示 ${year ? `${year} 年以来` : ''}港股日频收盘价，并叠加标注各机构目标价（蓝点）与评级发布节点（绿菱形，共 ${events.length} 条记录）`,
      prices: hkPrices.map((p) => ({ date: p.date, price: p.price })),
      events: events.map((e) => ({
        date: e.date,
        brokerName: e.brokerName,
        rating: e.rating,
        targetPrice: e.targetPrice,
      })),
      consensusTargetPrice: primaryFy?.targetPriceMean ?? null,
      priceCurrency,
    });
  }

  // 2) Rolling consensus TTM vs daily close (A-share, from the bundled seed)
  const rollingPoints = [...detail.rollingHistory]
    .filter((p) => (p.netProfit != null && Number.isFinite(p.netProfit)) || (p.price != null && Number.isFinite(p.price)))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (rollingPoints.length > 0) {
    const year = firstYear(rollingPoints);
    modes.push({
      kind: 'dual',
      id: 'rolling',
      label: '滚动一致预期（TTM）',
      title: '一致预期净利润 vs 日频收盘价（双轴走势）',
      subtitle: `展示 ${year ? `${year} 年以来` : ''}滚动一致预期归母净利润（TTM）与日频收盘价走势`,
      points: rollingPoints.map((p) => ({ date: p.date, netProfit: p.netProfit, price: p.price })),
      seriesLabel: '滚动一致预期归母净利润（TTM）',
      profitCurrency: rollingPoints[0]?.currency || primaryFy?.netProfitCurrency || primaryFy?.epsCurrency || 'CNY',
      priceCurrency,
    });
  }

  // 3) Fixed forecast fiscal years (same buttons as the Web chart tabs)
  const seenFy = new Set<number>();
  for (const fy of detail.fiscalYears) {
    if (fy.isActual || seenFy.has(fy.fiscalYear)) continue;
    seenFy.add(fy.fiscalYear);
    const pts = detail.history
      .filter(
        (h) =>
          h.fiscalYear === fy.fiscalYear &&
          ((h.netProfit != null && Number.isFinite(h.netProfit)) || (h.price != null && Number.isFinite(h.price)))
      )
      .sort((a, b) => a.date.localeCompare(b.date));
    if (pts.length === 0) continue;
    modes.push({
      kind: 'dual',
      id: `fy:${fy.fiscalYear}`,
      label: `FY${fy.fiscalYear}`,
      title: '一致预期净利润 vs 日频收盘价（双轴走势）',
      subtitle: `展示 FY${fy.fiscalYear} 固定财年一致预期净利润与日频收盘价的走势轨迹`,
      points: pts.map((p) => ({ date: p.date, netProfit: p.netProfit, price: p.price })),
      seriesLabel: `FY${fy.fiscalYear} 一致预期净利润`,
      profitCurrency: pts[0]?.netProfitCurrency || fy.netProfitCurrency || fy.epsCurrency || priceCurrency,
      priceCurrency,
    });
  }

  if (modes.length === 0) return null;
  const rollingIdx = modes.findIndex((m) => m.id === 'rolling');
  const hkIdx = modes.findIndex((m) => m.id === 'hk_price_targets');
  const activeIndex = rollingIdx >= 0 ? rollingIdx : hkIdx >= 0 ? hkIdx : 0;
  return { type: 'chart', modes, activeIndex };
}
