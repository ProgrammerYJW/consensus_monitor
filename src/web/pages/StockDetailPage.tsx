import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Download, ExternalLink, FileText, Info, Star, UserRound } from 'lucide-react';
import type { Market, StockDetailResponse } from '../../shared/types.js';
import {
  formatEpsByCurrency,
  formatNetProfitByCurrency,
  formatPriceByCurrency,
  formatSourceLabel,
  getCurrencyNameZh,
} from '../../shared/valuation.js';
import { api } from '../api/client.js';
import { ConsensusChart, type ChartPoint } from '../components/ConsensusChart.js';
import { HkPriceTargetChart } from '../components/HkPriceTargetChart.js';
import { RatingBar } from '../components/RatingBar.js';
import { MarketFlag } from '../components/MarketFlag.js';
import { FinancialStatementsCard } from '../components/FinancialStatementsCard.js';

interface Props {
  market: Market;
  symbol: string;
  theme: 'light' | 'dark';
  colorScheme: 'cn' | 'us';
  usEnabled: boolean;
  onBack: () => void;
  onOpenUsOptIn: () => void;
  onOpenAnalyst: (code: string, name: string) => void;
  onWatchlistChanged: () => void;
}

export const StockDetailPage: React.FC<Props> = ({
  market,
  symbol,
  theme,
  colorScheme,
  usEnabled,
  onBack,
  onOpenUsOptIn,
  onOpenAnalyst,
  onWatchlistChanged,
}) => {
  const [detail, setDetail] = useState<StockDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chartMode, setChartMode] = useState<'rolling' | 'hk_price_targets' | number>('rolling');
  const [rollingRange, setRollingRange] = useState<'ytd' | '6m'>('ytd');
  const [brokerSourceFilter, setBrokerSourceFilter] = useState<'all' | 'mainland' | 'etnet' | 'thsc'>('all');
  const [busyWatch, setBusyWatch] = useState(false);

  useEffect(() => {
    setError(null);
    setDetail(null);
    setBrokerSourceFilter('all');
    api
      .getStockDetail(market, symbol)
      .then((res) => {
        setDetail(res);
        if (res.rollingHistory && res.rollingHistory.length > 0) {
          setChartMode('rolling');
        } else if (res.hkPriceHistory && res.hkPriceHistory.length > 0) {
          setChartMode('hk_price_targets');
        } else {
          const firstForecast = res.fiscalYears.find((f) => !f.isActual) || res.fiscalYears[0];
          setChartMode(firstForecast ? firstForecast.fiscalYear : new Date().getFullYear());
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : '加载失败'));
  }, [market, symbol]);

  async function toggleWatchlist() {
    if (!detail || busyWatch) return;
    setBusyWatch(true);
    try {
      const wl = await api.getWatchlist();
      if (detail.inWatchlist) {
        const matches = wl.items.filter((i) => i.market === market && i.symbol === symbol);
        for (const m of matches) {
          await api.removeWatchlistItem(m.id);
        }
      } else {
        const targetGroup = wl.groups.find((g) => g.name.includes('跟踪')) || wl.groups[0];
        if (targetGroup) {
          await api.addWatchlistItems({
            groupId: targetGroup.id,
            items: [{ market, symbol, name: detail.stock.name }],
          });
        }
      }
      const fresh = await api.getStockDetail(market, symbol);
      setDetail(fresh);
      onWatchlistChanged();
    } finally {
      setBusyWatch(false);
    }
  }

  function downloadStockMarkdown() {
    if (!detail) return;
    const liveQuote = detail.liveQuote;
    const latestPrice = liveQuote?.latestPrice ?? detail.stock.latestPrice;
    const prevClose = liveQuote?.prevClose ?? detail.stock.prevClose;
    const lines = [
      `# ${detail.stock.name} (${detail.stock.market}:${detail.stock.symbol}) 一致预期档案`,
      '',
      `> 注：一致预期 EPS 与一致预期净利润货币单位与公司财报记账本位币保持一致；PE一致预期已按汇率自动对齐计算。`,
      '',
      `- 行业：${detail.stock.industry || '—'}`,
      `- 最新价：${formatPriceByCurrency(latestPrice, detail.stock.priceCurrency)}`,
      `- 昨收价：${formatPriceByCurrency(prevClose, detail.stock.priceCurrency)}`,
      `- 总市值：${formatNetProfitByCurrency(detail.stock.marketCap, detail.stock.priceCurrency || 'CNY')}`,
      `- 流通市值：${formatNetProfitByCurrency(detail.stock.floatMarketCap, detail.stock.priceCurrency || 'CNY')}`,
      '',
      '## 多财年一致预期与估值',
      '| 财年 | 口径 | 一致预期EPS | 一致预期净利润 | PE一致预期 | 一致预期目标价 | 覆盖机构数 | 来源 |',
      '|---|---|---:|---:|---:|---:|---:|---|',
      ...detail.fiscalYears.map(
        (f) =>
          `| FY${f.fiscalYear} | ${f.isActual ? '实际(A)' : '预期(E)'} | ${formatEpsByCurrency(f.eps, f.epsCurrency)} | ${formatNetProfitByCurrency(
            f.netProfit,
            f.netProfitCurrency || f.epsCurrency || 'CNY'
          )} | ${f.forwardPe != null ? `${f.forwardPe}x` : '—'} | ${
            f.targetPriceMean != null ? formatPriceByCurrency(f.targetPriceMean, detail.stock.priceCurrency) : '—'
          } | ${f.analystCount ?? '—'} | ${formatSourceLabel(f.source)} |`
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${detail.stock.market}_${detail.stock.symbol}_consensus.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const chartData = useMemo((): {
    points: ChartPoint[];
    label: string;
    profitCurrency: string;
  } => {
    if (!detail) return { points: [], label: '一致预期净利润', profitCurrency: 'CNY' };
    const primaryFy = detail.fiscalYears.find((f) => !f.isActual) || detail.fiscalYears[0];
    const defaultProfitCcy = primaryFy?.netProfitCurrency || primaryFy?.epsCurrency || detail.stock.priceCurrency || 'CNY';

    if (chartMode === 'rolling' && detail.rollingHistory.length > 0) {
      let pts = detail.rollingHistory;
      if (rollingRange === '6m') {
        pts = pts.filter((p) => p.date >= '2026-06-01');
      }
      return {
        points: pts.map((p) => ({ date: p.date, netProfit: p.netProfit, price: p.price })),
        label: '滚动一致预期归母净利润（TTM）',
        profitCurrency: pts[0]?.currency || 'CNY',
      };
    }

    const fyNum = typeof chartMode === 'number' ? chartMode : primaryFy?.fiscalYear || new Date().getFullYear();
    let fyHist = detail.history.filter((h) => h.fiscalYear === fyNum);
    if (rollingRange === '6m' && fyHist.length > 10) {
      const sliced = fyHist.filter((h) => h.date >= '2026-06-01');
      if (sliced.length > 0) fyHist = sliced;
    }
    return {
      points: fyHist.map((h) => ({ date: h.date, netProfit: h.netProfit, price: h.price })),
      label: `FY${fyNum} 一致预期净利润`,
      profitCurrency: fyHist[0]?.netProfitCurrency || defaultProfitCcy,
    };
  }, [detail, chartMode, rollingRange]);

  const hkChartSlice = useMemo(() => {
    const rawPrices = detail?.hkPriceHistory || [];
    const rawEvents = detail?.hkTargetEvents || [];
    if (rollingRange === '6m') {
      const slicedPrices = rawPrices.filter((p) => p.date >= '2026-06-01');
      const slicedEvents = rawEvents.filter((e) => e.date >= '2026-06-01');
      return {
        prices: slicedPrices.length > 0 ? slicedPrices : rawPrices,
        events: slicedEvents,
      };
    }
    return { prices: rawPrices, events: rawEvents };
  }, [detail, rollingRange]);

  if (error) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
        <p className="text-sm text-slate-600 dark:text-slate-300">{error}</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-4 inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> 返回雷达
        </button>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="py-20 text-center text-sm text-slate-400">正在加载个股一致预期详情...</div>
    );
  }

  const hasConsensus = detail.fiscalYears.length > 0;
  const primaryFy = detail.fiscalYears.find((f) => !f.isActual) || detail.fiscalYears[0];
  const upColor =
    colorScheme === 'cn'
      ? 'text-rose-600 dark:text-rose-400'
      : 'text-emerald-600 dark:text-emerald-400';
  const downColor =
    colorScheme === 'cn'
      ? 'text-emerald-600 dark:text-emerald-400'
      : 'text-rose-600 dark:text-rose-400';

  const hasRolling = detail.rollingHistory && detail.rollingHistory.length > 0;
  const hasHkPriceHistory = Boolean(detail.hkPriceHistory && detail.hkPriceHistory.length > 0);
  const reportingCurrencyName = getCurrencyNameZh(primaryFy?.epsCurrency || detail.stock.priceCurrency);
  const priceCurrencyName = getCurrencyNameZh(detail.stock.priceCurrency);
  const liveQuote = detail.liveQuote;
  const latestPrice = liveQuote?.latestPrice ?? detail.stock.latestPrice;
  const prevClose = liveQuote?.prevClose ?? detail.stock.prevClose;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="mb-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-blue-600 dark:text-slate-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回异动雷达
          </button>
          <div className="flex flex-wrap items-center gap-2.5">
            <MarketFlag market={detail.stock.market} className="h-4.5 w-6.5" />
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">{detail.stock.name}</h1>
            <span className="font-mono text-sm text-slate-400">{detail.stock.symbol}</span>
            {detail.stock.industry && (
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {detail.stock.industry}
              </span>
            )}
            {detail.indexBadges && detail.indexBadges.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {detail.indexBadges.map((badge) => (
                  <span
                    key={badge}
                    title={`核心指数成分股：${badge}`}
                    className="rounded-full border border-indigo-200/80 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:border-indigo-800/70 dark:bg-indigo-950/50 dark:text-indigo-300"
                  >
                    {badge}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <div className="flex flex-col gap-0.5">
              <span>
                最新价：
                <strong className="ml-1 text-sm text-slate-900 dark:text-slate-100">
                  {formatPriceByCurrency(latestPrice, detail.stock.priceCurrency)}
                </strong>
              </span>
              <span>
                昨收价：
                <span className="ml-1 text-slate-600 dark:text-slate-300">
                  {formatPriceByCurrency(prevClose, detail.stock.priceCurrency)}
                </span>
              </span>
            </div>
            <span>
              总市值：{formatNetProfitByCurrency(detail.stock.marketCap, detail.stock.priceCurrency || 'CNY')}
            </span>
            <span>
              流通市值：{formatNetProfitByCurrency(detail.stock.floatMarketCap, detail.stock.priceCurrency || 'CNY')}
            </span>
            <span>
              FY{primaryFy?.fiscalYear ?? '-'} PE一致预期：
              <strong className="ml-1 text-slate-900 dark:text-slate-100">
                {primaryFy?.forwardPe != null ? `${primaryFy.forwardPe}x` : '—'}
              </strong>
            </span>
            {primaryFy?.targetPriceMean != null && (
              <span>
                一致预期目标价：
                <strong className="ml-1 text-slate-900 dark:text-slate-100">
                  {formatPriceByCurrency(primaryFy.targetPriceMean, detail.stock.priceCurrency)}
                </strong>
                {primaryFy.upsidePct != null && (
                  <span className={`ml-1 font-semibold ${primaryFy.upsidePct >= 0 ? upColor : downColor}`}>
                    ({primaryFy.upsidePct >= 0 ? '+' : ''}
                    {(primaryFy.upsidePct * 100).toFixed(1)}%)
                  </span>
                )}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busyWatch}
            onClick={toggleWatchlist}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
              detail.inWatchlist
                ? 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
            }`}
          >
            <Star className={`h-3.5 w-3.5 ${detail.inWatchlist ? 'fill-amber-400 text-amber-400' : ''}`} />
            {detail.inWatchlist ? '已在关注池' : '加入关注池'}
          </button>
          <button
            type="button"
            onClick={downloadStockMarkdown}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Download className="h-3.5 w-3.5" />
            导出 MD
          </button>
        </div>
      </div>

      {/* Uncovered Stock Graceful Empty State OR Multi-Fiscal-Year Table + Rating Bar */}
      {!hasConsensus ? (
        <div className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            <Info className="h-5 w-5" />
          </div>
          {detail.stock.market === 'US' && !usEnabled ? (
            <>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                美股一致预期模块尚未开启
              </h2>
              <p className="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                已为您加载 <strong className="text-slate-700 dark:text-slate-200">{detail.stock.name} ({detail.stock.symbol})</strong> 的基础行情信息。
                如需查看该标的的华尔街卖方分析师一致预期与目标价，请先配置代理或 Finnhub Key 开启美股模块（开启后若仍无机构覆盖，系统将自动标注）。
              </p>
              <button
                type="button"
                onClick={onOpenUsOptIn}
                className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                配置并开启美股模块
              </button>
            </>
          ) : (
            <>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                当前暂无卖方机构覆盖
              </h2>
              <p className="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                公开数据源暂未收录 <strong className="text-slate-700 dark:text-slate-200">{detail.stock.name} ({detail.stock.symbol})</strong> 的卖方分析师盈利预测与一致预期目标价。
                此类情况通常出现在市值规模偏小、市场关注度相对较低或处于特殊经营阶段的标的；若后续有机构发布首次覆盖研报，系统将在下一次数据同步后自动为您呈现。
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-2 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">多财年一致预期与估值</h2>
            <span className="text-[11px] text-slate-400">
              财报记账本位币：{reportingCurrencyName} · 交易货币：{priceCurrencyName}
            </span>
          </div>
          <p className="mb-3 rounded-lg bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
            注：一致预期数据（EPS、一致预期净利润）的货币单位与公司财报记账本位币保持一致；当记账本位币与交易货币不同时（如港股中资股），PE一致预期已按汇率自动对齐计算。
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-center text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-slate-800">
                  <th className="px-3 py-2 text-center">财年</th>
                  <th className="px-3 py-2 text-center">一致预期EPS</th>
                  <th
                    className="px-3 py-2 text-center"
                    title="A股按一致预期 EPS × 总股本计算，港股采用经济通综合纯利预测"
                  >
                    一致预期净利润
                  </th>
                  <th className="px-3 py-2 text-center">每股派息</th>
                  <th className="px-3 py-2 text-center">PE一致预期</th>
                  <th className="px-3 py-2 text-center">覆盖机构数</th>
                  <th className="px-3 py-2 text-center">来源</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums dark:divide-slate-800/80">
                {detail.fiscalYears.map((fy) => (
                  <tr key={fy.fiscalYear}>
                    <td className="px-3 py-2.5 text-center font-mono font-semibold">
                      <span className="inline-flex items-center justify-center gap-1.5">
                        <span>FY{fy.fiscalYear}</span>
                        <span className="rounded bg-slate-100 px-1 py-0.5 text-[10px] font-normal text-slate-500 dark:bg-slate-800">
                          {fy.isActual ? '实际 A' : '预期 E'}
                        </span>
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-center font-mono font-semibold">
                      {formatEpsByCurrency(fy.eps, fy.epsCurrency)}
                    </td>
                    <td className="px-3 py-2.5 text-center font-mono">
                      {formatNetProfitByCurrency(fy.netProfit, fy.netProfitCurrency || fy.epsCurrency || 'CNY')}
                    </td>
                    <td className="px-3 py-2.5 text-center font-mono">
                      {fy.dps != null ? formatEpsByCurrency(fy.dps, fy.epsCurrency) : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-center font-mono font-semibold text-blue-600 dark:text-blue-400">
                      {fy.forwardPe != null ? `${fy.forwardPe.toFixed(1)}x` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-center">{fy.analystCount ?? '—'}</td>
                    <td className="px-3 py-2.5 text-center text-[11px] text-slate-500 dark:text-slate-400">
                      {formatSourceLabel(fy.source)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">机构评级与目标价区间</h2>
          <RatingBar
            buy={primaryFy?.ratingBuy}
            add={primaryFy?.ratingAdd}
            neutral={primaryFy?.ratingNeutral}
            reduce={primaryFy?.ratingReduce}
            sell={primaryFy?.ratingSell}
          />
          <div className="mt-5 space-y-2 border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
            <div className="flex justify-between">
              <span className="text-slate-500">目标价上限</span>
              <span className="font-mono font-medium">
                {formatPriceByCurrency(primaryFy?.targetPriceHigh, detail.stock.priceCurrency)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">一致预期目标价</span>
              <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">
                {formatPriceByCurrency(primaryFy?.targetPriceMean, detail.stock.priceCurrency)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">目标价下限</span>
              <span className="font-mono font-medium">
                {formatPriceByCurrency(primaryFy?.targetPriceLow, detail.stock.priceCurrency)}
              </span>
            </div>
          </div>
        </div>
        </div>
      )}

      {/* Dual-Axis Chart (CN/FY) OR HK 2026 Price vs Broker Target/Rating Chart */}
      {(hasConsensus || hasRolling || hasHkPriceHistory) && (
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              {chartMode === 'hk_price_targets'
                ? '2026 收盘价 vs 机构目标价 / 评级节点（港股走势）'
                : '一致预期净利润 vs 日频收盘价（双轴走势）'}
            </h2>
            <p className="text-[11px] text-slate-400">
              {chartMode === 'hk_price_targets'
                ? `展示 2026 年以来港股日频收盘价，并叠加标注各机构目标价（蓝点）与评级发布节点（绿菱形，共 ${hkChartSlice.events.length} 条记录）`
                : chartMode === 'rolling'
                ? '展示 2026 年以来滚动一致预期归母净利润（TTM）与收盘价走势（可切换固定财年或拖动下方滑块缩放）'
                : `展示 FY${chartMode} 固定财年一致预期净利润与收盘价在 2026 年内的变化轨迹`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(chartMode === 'hk_price_targets' ? hkChartSlice.prices.length > 10 : chartData.points.length > 10) && (
              <div className="flex items-center rounded-lg border border-slate-200 p-0.5 text-[11px] dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => setRollingRange('ytd')}
                  className={`rounded-md px-2 py-1 font-medium ${
                    rollingRange === 'ytd'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  2026 年以来
                </button>
                <button
                  type="button"
                  onClick={() => setRollingRange('6m')}
                  className={`rounded-md px-2 py-1 font-medium ${
                    rollingRange === '6m'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  2026年6月以来
                </button>
              </div>
            )}

            <div className="flex items-center gap-1">
              {hasHkPriceHistory && (
                <button
                  type="button"
                  onClick={() => setChartMode('hk_price_targets')}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                    chartMode === 'hk_price_targets'
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  收盘价与机构目标价
                </button>
              )}
              {hasRolling && (
                <button
                  type="button"
                  onClick={() => setChartMode('rolling')}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                    chartMode === 'rolling'
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  滚动一致预期（TTM）
                </button>
              )}
              {detail.fiscalYears
                .filter((f) => !f.isActual)
                .map((f) => (
                  <button
                    key={f.fiscalYear}
                    type="button"
                    onClick={() => setChartMode(f.fiscalYear)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                      chartMode === f.fiscalYear
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    FY{f.fiscalYear}
                  </button>
                ))}
            </div>
          </div>
        </div>
        {chartMode === 'hk_price_targets' ? (
          <HkPriceTargetChart
            prices={hkChartSlice.prices}
            events={hkChartSlice.events}
            consensusTargetPrice={primaryFy?.targetPriceMean}
            priceCurrency={detail.stock.priceCurrency || 'HKD'}
            theme={theme}
            colorScheme={colorScheme}
          />
        ) : (
          <ConsensusChart
            points={chartData.points}
            seriesLabel={chartData.label}
            profitCurrency={chartData.profitCurrency}
            priceCurrency={detail.stock.priceCurrency || 'CNY'}
            theme={theme}
          />
        )}
      </div>
      )}

      {/* Per-Broker Detail Table */}
      {(() => {
        const mainlandCount = detail.brokerEvents.filter((e) => e.source === 'eastmoney_hk_rating').length;
        const eastmoneyReportCount = detail.brokerEvents.filter((e) => e.source === 'eastmoney_report').length;
        const etnetCount = detail.brokerEvents.filter((e) => e.source === 'etnet').length;
        const thsCount = detail.brokerEvents.filter((e) => e.source === 'thsc').length;
        const showHkFilter =
          detail.stock.market === 'HK' && (mainlandCount > 0 || etnetCount > 0 || thsCount > 0);
        const showCnFilter =
          detail.stock.market === 'CN' && eastmoneyReportCount > 0 && thsCount > 0;
        const showSourceFilter = showHkFilter || showCnFilter;
        const visibleEvents = detail.brokerEvents.filter((e) => {
          if (!showSourceFilter || brokerSourceFilter === 'all') return true;
          if (showCnFilter) {
            if (brokerSourceFilter === 'mainland') return e.source === 'eastmoney_report';
            if (brokerSourceFilter === 'thsc') return e.source === 'thsc';
            return true;
          }
          if (brokerSourceFilter === 'mainland') return e.source === 'eastmoney_hk_rating';
          if (brokerSourceFilter === 'etnet') return e.source === 'etnet';
          return e.source === 'thsc';
        });

        return (
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              机构盈利预测与最新研报明细（{visibleEvents.length}）
            </h2>
            {showSourceFilter && (
              <div className="flex items-center rounded-lg border border-slate-200 p-0.5 text-[11px] dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => setBrokerSourceFilter('all')}
                  className={`rounded-md px-2 py-0.5 font-medium transition ${
                    brokerSourceFilter === 'all'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                  }`}
                >
                  全部 ({detail.brokerEvents.length})
                </button>
                <button
                  type="button"
                  onClick={() => setBrokerSourceFilter('mainland')}
                  className={`rounded-md px-2 py-0.5 font-medium transition ${
                    brokerSourceFilter === 'mainland'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                  }`}
                >
                  {showCnFilter ? `东财研报 (${eastmoneyReportCount})` : `内资 (${mainlandCount})`}
                </button>
                {showHkFilter && (
                  <button
                    type="button"
                    onClick={() => setBrokerSourceFilter('etnet')}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      brokerSourceFilter === 'etnet'
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                    }`}
                  >
                    外资 ({etnetCount})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setBrokerSourceFilter('thsc')}
                  className={`rounded-md px-2 py-0.5 font-medium transition ${
                    brokerSourceFilter === 'thsc'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                  }`}
                >
                  同花顺 ({thsCount})
                </button>
              </div>
            )}
          </div>
          <span className="text-[11px] text-slate-400">
            动态对齐当前预测财年 FY1（FY{primaryFy?.fiscalYear ?? new Date().getFullYear()}，随财年更替自动滚动）
          </span>
        </div>
        {detail.stock.market === 'HK' && (
          <p className="mb-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
            口径说明：港股逐机构记录合并自 etnet 经济通（外资券商）、东方财富港股 F10（内资券商）与同花顺港股评级（补充华泰、中信、浙商等机构）。同花顺仅提供机构评级与目标价，无研报标题、盈利预测明细与 PDF 链接；部分记录可能缺少标题或分析师信息。
          </p>
        )}
        {detail.stock.market === 'CN' && thsCount > 0 && (
          <p className="mb-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
            口径说明：A股逐机构记录合并自东方财富研报流与同花顺机构评级（补充华创、中信建投、浙商、国泰海通等机构，覆盖近一年）。同花顺仅提供机构评级、评级变化与目标价，无研报原文标题、盈利预测明细与 PDF 链接；点击标题可跳转同花顺研报摘要页。
          </p>
        )}
        {visibleEvents.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">近期暂无机构明细记录</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3 text-center">更新日期</th>
                  <th className="px-3 py-2 text-center">机构名 / 分析师</th>
                  <th className="px-3 py-2 text-center">财年</th>
                  <th className="px-3 py-2 text-center">评级</th>
                  <th className="px-3 py-2 text-center">
                    预测EPS（FY{primaryFy?.fiscalYear ?? new Date().getFullYear()}）
                  </th>
                  <th className="px-3 py-2 text-center">
                    预测净利润（FY{primaryFy?.fiscalYear ?? new Date().getFullYear()}）
                  </th>
                  <th className="px-3 py-2 text-center">目标价</th>
                  <th className="py-2 pl-3">研报与原文下载</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums dark:divide-slate-800/80">
                {visibleEvents.map((ev) => (
                  <tr key={ev.eventUid}>
                    <td className="py-2 pr-3 text-center font-mono text-slate-500 whitespace-nowrap">{ev.publishDate}</td>
                    <td className="px-3 py-2 text-center">
                      <div className="flex flex-col items-center gap-1">
                        <div className="inline-flex items-center gap-1.5 font-medium whitespace-nowrap">
                          <span>{ev.brokerName}</span>
                          {ev.source === 'eastmoney_hk_rating' && (
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                              内资
                            </span>
                          )}
                          {ev.source === 'etnet' && (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                              外资
                            </span>
                          )}
                          {ev.source === 'thsc' && (
                            <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                              同花顺
                            </span>
                          )}
                        </div>
                        {ev.researchers && ev.researchers.length > 0 && (
                          <div className="flex flex-wrap items-center justify-center gap-1">
                            {ev.researchers.slice(0, 3).map((r) => (
                              <button
                                key={`${ev.eventUid}-${r.id || r.name}`}
                                type="button"
                                onClick={() => onOpenAnalyst(r.id || r.name, r.name)}
                                title={`查看卖方分析师「${r.name}」历年业绩与履历`}
                                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border border-indigo-200/80 bg-indigo-50/70 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 transition hover:bg-indigo-100 dark:border-indigo-800/70 dark:bg-indigo-950/40 dark:text-indigo-300 dark:hover:bg-indigo-950"
                              >
                                <UserRound className="h-2.5 w-2.5" />
                                {r.name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-center font-mono whitespace-nowrap">{ev.fiscalYear ? `FY${ev.fiscalYear}` : '—'}</td>
                    <td className="px-3 py-2 text-center whitespace-nowrap">{ev.rating || '—'}</td>
                    <td className="px-3 py-2 text-center font-mono whitespace-nowrap">
                      {formatEpsByCurrency(ev.epsForecast, ev.currency || primaryFy?.epsCurrency)}
                    </td>
                    <td className="px-3 py-2 text-center font-mono whitespace-nowrap">
                      {formatNetProfitByCurrency(ev.netProfit, ev.currency || 'CNY')}
                    </td>
                    <td className="px-3 py-2 text-center font-mono whitespace-nowrap">
                      {ev.targetPrice != null
                        ? formatPriceByCurrency(ev.targetPrice, detail.stock.priceCurrency)
                        : '—'}
                    </td>
                    <td className="max-w-sm py-2 pl-3">
                      <div className="flex items-center gap-2">
                        {ev.reportUrl ? (
                          <a
                            href={ev.reportUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex min-w-0 items-center gap-1 text-blue-600 hover:underline dark:text-blue-400"
                          >
                            <span className="truncate">{ev.title || '查看研报'}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        ) : (
                          <span className="truncate">{ev.title || '—'}</span>
                        )}
                        {ev.pdfUrl && (
                          <a
                            href={ev.pdfUrl}
                            target="_blank"
                            rel="noreferrer"
                            title="直接打开/下载研报 PDF 原文"
                            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-600 transition hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300"
                          >
                            <FileText className="h-3 w-3" />
                            PDF{ev.attachPages ? ` · ${ev.attachPages}页` : ''}
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
        );
      })()}

      {/* 财务报表：先选表 → 选报告期 → 利润表/现金流量表可选累计或单期 */}
      <FinancialStatementsCard market={detail.stock.market} symbol={detail.stock.symbol} />
    </div>
  );
};
