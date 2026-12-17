import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Lock,
  Newspaper,
  Star,
  TrendingUp,
} from 'lucide-react';
import type {
  BrokerEventRecord,
  Market,
  RadarRow,
  SyncProgressEvent,
} from '../../shared/types.js';
import {
  formatEpsByCurrency,
  formatNetProfitByCurrency,
  getCurrencyUnitZh,
} from '../../shared/valuation.js';
import { api, getExportUrl, type RadarPayload, type SummaryPayload } from '../api/client.js';
import { SyncBanner } from '../components/SyncBanner.js';
import { MarketFlag } from '../components/MarketFlag.js';

interface Props {
  summaryData: SummaryPayload | null;
  syncProgress: SyncProgressEvent;
  colorScheme: 'cn' | 'us';
  refreshTick: number;
  onSync: (markets?: Market[]) => void;
  onOpenStock: (market: Market, symbol: string) => void;
  onOpenUsOptIn: () => void;
}

export const RadarPage: React.FC<Props> = ({
  summaryData,
  syncProgress,
  colorScheme,
  refreshTick,
  onSync,
  onOpenStock,
  onOpenUsOptIn,
}) => {
  const [activeTab, setActiveTab] = useState<'consensus' | 'events'>('consensus');
  const [market, setMarket] = useState<Market | 'ALL'>('ALL');
  const [windowDays, setWindowDays] = useState<1 | 7 | 30>(1);
  const [scope, setScope] = useState<'all' | 'watchlist'>('all');
  const [direction, setDirection] = useState<'all' | 'up' | 'down'>('all');
  const [fiscalYear, setFiscalYear] = useState<number | undefined>(undefined);
  const [minAnalysts, setMinAnalysts] = useState<number>(3);
  const [minDeltaPct, setMinDeltaPct] = useState<number>(0.02);
  const [ratingFilter, setRatingFilter] = useState<string>('all');
  const [localSearch, setLocalSearch] = useState('');
  const [sortBy, setSortBy] = useState<
    'delta' | 'pe' | 'upside' | 'analysts' | 'code' | 'marketCap' | 'price' | 'aiScore'
  >('delta');

  const [radar, setRadar] = useState<RadarPayload | null>(null);
  const [events, setEvents] = useState<BrokerEventRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const usEnabled = Boolean(summaryData?.markets.us.enabled && summaryData?.markets.us.verified);

  useEffect(() => {
    if (summaryData?.filters) {
      setMinAnalysts(summaryData.filters.minAnalystCount);
      setMinDeltaPct(summaryData.filters.minDeltaPct);
    }
  }, [summaryData?.filters]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      api.getRadar({
        market,
        window: windowDays,
        fiscalYear,
        scope,
        direction,
        minAnalysts,
        minDeltaPct,
        search: localSearch,
      }),
      api.getBrokerEvents({
        market,
        scope,
        ratingChange: ratingFilter,
        search: localSearch,
      }),
    ])
      .then(([radarRes, evRes]) => {
        if (cancelled) return;
        setRadar(radarRes);
        setEvents(evRes.events);
        if (!fiscalYear && radarRes.availableYears.length > 0) {
          setFiscalYear(radarRes.availableYears[0]);
        }
      })
      .catch((err) => console.error('Load radar failed:', err))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [market, windowDays, fiscalYear, scope, direction, minAnalysts, minDeltaPct, ratingFilter, localSearch, refreshTick]);

  function computeCompositeScore(r: RadarRow): number {
    // 1. Upward consensus revision momentum (0..35, penalize downward revisions)
    const deltaScore =
      r.deltaPct == null ? 0 : Math.max(-25, Math.min(35, (r.deltaPct / 0.05) * 35));
    // 2. Consensus target price upside (0..30, capped at +60%)
    const upsideScore =
      r.upsidePct == null ? 0 : Math.max(-15, Math.min(30, (r.upsidePct / 0.6) * 30));
    // 3. Forward PE valuation attractiveness (0..25: lower positive PE scores higher)
    const peScore =
      r.forwardPe == null || r.forwardPe <= 0
        ? 0
        : r.forwardPe <= 15
        ? 25
        : r.forwardPe <= 30
        ? 25 - ((r.forwardPe - 15) / 15) * 10
        : Math.max(0, 15 - ((r.forwardPe - 30) / 50) * 15);
    // 4. Institutional coverage conviction (0..15 via log scale)
    const convScore = Math.min(15, Math.log1p(Math.max(0, r.analystCount ?? 0)) * 4.2);
    return deltaScore + upsideScore + peScore + convScore;
  }

  const sortedRows = useMemo(() => {
    const rows = [...(radar?.rows || [])];
    rows.sort((a, b) => {
      if (sortBy === 'code') {
        return a.symbol.localeCompare(b.symbol, 'en', { numeric: true });
      }
      if (sortBy === 'marketCap') {
        return (b.marketCapCny ?? b.marketCap ?? -1) - (a.marketCapCny ?? a.marketCap ?? -1);
      }
      if (sortBy === 'price') {
        return (b.priceCny ?? b.latestPrice ?? -1) - (a.priceCny ?? a.latestPrice ?? -1);
      }
      if (sortBy === 'pe') {
        return (a.forwardPe ?? 99999) - (b.forwardPe ?? 99999);
      }
      if (sortBy === 'upside') {
        return (b.upsidePct ?? -999) - (a.upsidePct ?? -999);
      }
      if (sortBy === 'analysts') {
        return (b.analystCount ?? 0) - (a.analystCount ?? 0);
      }
      if (sortBy === 'aiScore') {
        return computeCompositeScore(b) - computeCompositeScore(a);
      }
      if (radar?.mode === 'changes') {
        return Math.abs(b.deltaPct ?? 0) - Math.abs(a.deltaPct ?? 0);
      }
      return (b.analystCount ?? 0) - (a.analystCount ?? 0);
    });
    return rows;
  }, [radar, sortBy]);

  const upColor =
    colorScheme === 'cn'
      ? 'text-rose-600 dark:text-rose-400'
      : 'text-emerald-600 dark:text-emerald-400';
  const downColor =
    colorScheme === 'cn'
      ? 'text-emerald-600 dark:text-emerald-400'
      : 'text-rose-600 dark:text-rose-400';
  const upBadge =
    colorScheme === 'cn'
      ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
      : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300';
  const downBadge =
    colorScheme === 'cn'
      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
      : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300';

  function renderDeltaCell(r: RadarRow) {
    if (r.deltaPct == null) {
      return (
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          首日基线
        </span>
      );
    }
    const isUp = r.deltaPct > 0;
    return (
      <span
        className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-semibold tabular-nums ${
          isUp ? upBadge : downBadge
        }`}
      >
        {isUp ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
        {isUp ? '+' : ''}
        {(r.deltaPct * 100).toFixed(2)}%
      </span>
    );
  }

  function renderRatingTag(rc: BrokerEventRecord['ratingChange']) {
    if (rc === 'upgrade') {
      return <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${upBadge}`}>上调</span>;
    }
    if (rc === 'downgrade') {
      return <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${downBadge}`}>下调</span>;
    }
    if (rc === 'initiate') {
      return (
        <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
          首次
        </span>
      );
    }
    if (rc === 'maintain') {
      return (
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          维持
        </span>
      );
    }
    return (
      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
        更新
      </span>
    );
  }

  const sum = summaryData?.summary;

  return (
    <div>
      <SyncBanner progress={syncProgress} lastSync={sum?.lastSync || null} onSync={onSync} />

      {/* KPI Cards */}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">已覆盖标的（A股 / 港股 / 美股）</div>
          <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {(sum?.totalStocks.CN ?? 0) + (sum?.totalStocks.HK ?? 0) + (sum?.totalStocks.US ?? 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
            A股 {sum?.totalStocks.CN ?? 0} · 港股 {sum?.totalStocks.HK ?? 0} · 美股 {sum?.totalStocks.US ?? 0}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">最新一致预期上调 / 下调</div>
          <div className="mt-1.5 flex items-baseline gap-2 text-2xl font-bold tabular-nums">
            <span className={upColor}>+{sum?.todayUpCount ?? 0}</span>
            <span className="text-sm font-normal text-slate-300 dark:text-slate-700">/</span>
            <span className={downColor}>-{sum?.todayDownCount ?? 0}</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-400">较上一快照日变动家数</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">关注池异动</div>
          <div className="mt-1.5 text-2xl font-bold tabular-nums text-blue-600 dark:text-blue-400">
            {sum?.watchlistChangedCount ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            关注池共 {sum?.watchlistCount ?? 0} 只（全显无门槛）
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">近 7 日券商研报/预测动态</div>
          <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {sum?.recentBrokerEventCount ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">A 股研报流 + 港股逐券商明细</div>
        </div>
      </div>

      {/* Main Filter & Tab Container */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {/* Top Bar: Tabs + Market Switcher + Exports */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setActiveTab('consensus')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'consensus'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
              }`}
            >
              <TrendingUp className="h-3.5 w-3.5" />
              一致预期变动榜
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('events')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'events'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
              }`}
            >
              <Newspaper className="h-3.5 w-3.5" />
              券商最新动态流
              <span className="rounded-full bg-blue-100 px-1.5 text-[10px] text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                {events.length}
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Market Pills */}
            <div className="flex items-center rounded-lg border border-slate-200 p-0.5 text-xs dark:border-slate-700">
              {(['ALL', 'CN', 'HK'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMarket(m)}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    market === m
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  {m === 'ALL' ? '全部' : m === 'CN' ? 'A 股' : '港股'}
                </button>
              ))}
              {usEnabled ? (
                <button
                  type="button"
                  onClick={() => setMarket('US')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    market === 'US'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  美股
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onOpenUsOptIn}
                  title="美股默认关闭，点击了解并配置代理或 Finnhub Key"
                  className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium text-slate-400 hover:bg-slate-100 dark:text-slate-500 dark:hover:bg-slate-800"
                >
                  <Lock className="h-3 w-3" />
                  美股(未开启)
                </button>
              )}
            </div>

            {/* Export dropdown buttons */}
            <div className="flex items-center gap-1">
              <a
                href={getExportUrl({ format: 'csv', market, window: windowDays, fiscalYear, scope })}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </a>
              <a
                href={getExportUrl({ format: 'md', market, window: windowDays, fiscalYear, scope })}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                MD 日报
              </a>
            </div>
          </div>
        </div>

        {/* Sub Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1 text-slate-500">
              <Filter className="h-3.5 w-3.5" />
              <span>范围:</span>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`rounded px-2 py-0.5 font-medium ${
                  scope === 'all'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'hover:bg-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                全市场
              </button>
              <button
                type="button"
                onClick={() => setScope('watchlist')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium ${
                  scope === 'watchlist'
                    ? 'bg-amber-500 text-white'
                    : 'hover:bg-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                <Star className="h-3 w-3" />
                仅关注池
              </button>
            </div>

            {activeTab === 'consensus' ? (
              <>
                <div className="flex items-center gap-1">
                  <span className="text-slate-500">窗口:</span>
                  {([1, 7, 30] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setWindowDays(w)}
                      className={`rounded px-2 py-0.5 font-medium ${
                        windowDays === w
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {w === 1 ? '今日' : `近${w}日`}
                    </button>
                  ))}
                </div>

                {radar && radar.availableYears.length > 0 && (
                  <div className="flex items-center gap-1">
                    <span className="text-slate-500">财年:</span>
                    <select
                      value={fiscalYear || radar.availableYears[0]}
                      onChange={(e) => setFiscalYear(Number(e.target.value))}
                      className="rounded border border-slate-200 bg-white px-2 py-0.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      {radar.availableYears.map((y) => (
                        <option key={y} value={y}>
                          FY{y}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="flex items-center gap-1">
                  <span className="text-slate-500">方向:</span>
                  <select
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as 'all' | 'up' | 'down')}
                    className="rounded border border-slate-200 bg-white px-2 py-0.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="all">全部</option>
                    <option value="up">仅上调</option>
                    <option value="down">仅下调</option>
                  </select>
                </div>

                {scope === 'all' && (
                  <div className="flex items-center gap-2 text-slate-500">
                    <label className="inline-flex items-center gap-1">
                      覆盖机构数≥
                      <input
                        type="number"
                        min={0}
                        max={50}
                        value={minAnalysts}
                        onChange={(e) => setMinAnalysts(Math.max(0, Number(e.target.value)))}
                        className="w-12 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-center text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1">
                      幅度≥
                      <input
                        type="number"
                        min={0}
                        max={50}
                        step={0.5}
                        value={Number((minDeltaPct * 100).toFixed(1))}
                        onChange={(e) => setMinDeltaPct(Math.max(0, Number(e.target.value) / 100))}
                        className="w-14 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-center text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                      />
                      %
                    </label>
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center gap-1">
                <span className="text-slate-500">评级变动:</span>
                {[
                  ['all', '全部'],
                  ['upgrade', '上调'],
                  ['initiate', '首次覆盖'],
                  ['downgrade', '下调'],
                  ['maintain', '维持'],
                ].map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setRatingFilter(val)}
                    className={`rounded px-2 py-0.5 font-medium ${
                      ratingFilter === val
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {activeTab === 'consensus' && (
              <select
                value={sortBy}
                onChange={(e) =>
                  setSortBy(
                    e.target.value as
                      | 'delta'
                      | 'pe'
                      | 'upside'
                      | 'analysts'
                      | 'code'
                      | 'marketCap'
                      | 'price'
                      | 'aiScore'
                  )
                }
                className="rounded border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="delta">按变动幅度排序</option>
                <option value="analysts">按覆盖机构数排序</option>
                <option value="pe">按 PE一致预期 从低到高</option>
                <option value="upside">按一致预期目标价空间从高到低</option>
                <option value="code">按股票代码从小到大排序</option>
                <option value="marketCap">按市值从大到小排序</option>
                <option value="price">按股价从高到低排序</option>
                <option value="aiScore">按预期性价比综合分排序（自创）</option>
              </select>
            )}
            <input
              type="text"
              value={localSearch}
              onChange={(e) => setLocalSearch(e.target.value)}
              placeholder="表内筛选代码/名称/券商..."
              className="w-44 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800"
            />
          </div>
        </div>

        {/* Baseline Day-1 Guidance Banner */}
        {activeTab === 'consensus' && radar?.mode === 'baseline' && radar.rows.length > 0 && (
          <div className="border-b border-blue-100 bg-blue-50/70 px-4 py-2 text-xs text-blue-800 dark:border-blue-900/50 dark:bg-blue-950/30 dark:text-blue-200">
            <strong>首日基线已建立（{radar.latestDate}）：</strong>
            当前展示全市场一致预期覆盖总览与估值。自下一交易日同步起将自动生成 1日 / 7日 / 30日 EPS 变动幅度；你现在也可以切换到「券商最新动态流」查看今日机构最新评级与预测动态。
          </div>
        )}

        {/* Currency Basis Notice */}
        {activeTab === 'consensus' && (
          <div className="border-b border-slate-100 bg-slate-50/40 px-4 py-1.5 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/30 dark:text-slate-400">
            口径说明：一致预期 EPS 与一致预期净利润的货币单位与公司财报记账本位币保持一致（如港股中资股以人民币记账、港元交易）；PE一致预期已按汇率自动对齐计算。
            {sortBy === 'aiScore' && (
              <span className="ml-2 font-medium text-blue-600 dark:text-blue-400">
                · 当前启用「预期性价比综合分」= 预期上修动量(35分) + 目标价空间(30分) + 低估值性价比(25分) + 机构覆盖置信度(15分)
              </span>
            )}
          </div>
        )}

        {/* Table Content */}
        {activeTab === 'consensus' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/50 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400">
                  <th className="px-4 py-2.5">标的</th>
                  <th className="px-3 py-2.5">财年</th>
                  <th className="px-3 py-2.5 text-right">一致预期EPS</th>
                  <th className="px-3 py-2.5 text-right">预期变动</th>
                  <th className="px-3 py-2.5 text-right">覆盖机构数</th>
                  <th className="px-3 py-2.5 text-right">收盘价</th>
                  <th className="px-3 py-2.5 text-right">PE一致预期</th>
                  <th className="px-3 py-2.5 text-right">一致预期目标价 / 空间</th>
                  <th
                    className="px-4 py-2.5 text-right"
                    title="A股按一致预期 EPS × 总股本测算，港股取经济通综合纯利预测，均保持公司记账本位币"
                  >
                    一致预期净利润
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {loading && sortedRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-12 text-center text-slate-400">
                      正在加载数据...
                    </td>
                  </tr>
                ) : sortedRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-12 text-center text-slate-400">
                      当前条件下暂无记录。若首次运行，请点击上方「立即同步全部」，或适当放宽机构数/幅度门槛。
                    </td>
                  </tr>
                ) : (
                  sortedRows.map((r) => (
                    <tr
                      key={`${r.market}:${r.symbol}:${r.fiscalYear}:${r.source}`}
                      onClick={() => onOpenStock(r.market, r.symbol)}
                      className="cursor-pointer transition hover:bg-blue-50/40 dark:hover:bg-slate-800/60"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <MarketFlag market={r.market} />
                          <span className="font-semibold text-slate-900 dark:text-slate-100">{r.name}</span>
                          <span className="font-mono text-[11px] text-slate-400">{r.symbol}</span>
                          {r.inWatchlist && (
                            <span title="已在关注池" className="inline-flex items-center">
                              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400 shrink-0" />
                            </span>
                          )}
                        </div>
                        {r.industry && (
                          <div className="mt-0.5 text-[11px] text-slate-400">{r.industry}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300">
                        FY{r.fiscalYear}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                        {formatEpsByCurrency(r.newValue, r.currency)}
                        {r.oldValue !== null && (
                          <div className="text-[10px] font-normal text-slate-400">
                            原 {r.oldValue.toFixed(2)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">{renderDeltaCell(r)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700 dark:text-slate-300">
                        {r.analystCount ?? '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {r.latestPrice != null
                          ? `${r.latestPrice.toFixed(2)} ${getCurrencyUnitZh(r.priceCurrency)}`
                          : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                        {r.forwardPe != null ? `${r.forwardPe.toFixed(1)}x` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {r.targetPriceMean != null ? (
                          <div>
                            <div className="font-mono text-slate-800 dark:text-slate-200">
                              {r.targetPriceMean.toFixed(2)} {getCurrencyUnitZh(r.priceCurrency)}
                            </div>
                            {r.upsidePct != null && (
                              <div className={`text-[11px] font-medium ${r.upsidePct >= 0 ? upColor : downColor}`}>
                                {r.upsidePct >= 0 ? '+' : ''}
                                {(r.upsidePct * 100).toFixed(1)}%
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNetProfitByCurrency(r.impliedNetProfit, r.impliedNetProfitCurrency || r.currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/50 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400">
                  <th className="px-4 py-2.5">更新日期</th>
                  <th className="px-3 py-2.5">标的</th>
                  <th className="px-3 py-2.5">机构 / 券商</th>
                  <th className="px-3 py-2.5">变动 / 评级</th>
                  <th className="px-3 py-2.5">研报摘要</th>
                  <th className="px-3 py-2.5 text-right">预测 EPS</th>
                  <th className="px-4 py-2.5 text-right">目标价</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {events.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-12 text-center text-slate-400">
                      暂无券商动态，点击「立即同步全部」拉取 A 股研报流与港股逐券商预测。
                    </td>
                  </tr>
                ) : (
                  events.map((ev) => (
                    <tr
                      key={ev.eventUid}
                      onClick={() => onOpenStock(ev.market, ev.symbol)}
                      className="cursor-pointer transition hover:bg-blue-50/40 dark:hover:bg-slate-800/60"
                    >
                      <td className="px-4 py-2.5 font-mono text-slate-500 whitespace-nowrap">
                        {ev.publishDate}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <MarketFlag market={ev.market} />
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {ev.stockName || ev.symbol}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">{ev.symbol}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {ev.brokerName}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {renderRatingTag(ev.ratingChange)}
                          <span className="text-slate-600 dark:text-slate-300">{ev.rating || '—'}</span>
                        </div>
                      </td>
                      <td className="max-w-xs px-3 py-2.5 text-slate-600 dark:text-slate-300">
                        <div className="flex items-center gap-2">
                          {ev.reportUrl ? (
                            <a
                              href={ev.reportUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex min-w-0 items-center gap-1 hover:text-blue-600 hover:underline"
                            >
                              <span className="truncate">{ev.title || '查看详情'}</span>
                              <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                            </a>
                          ) : (
                            <span className="truncate">{ev.title || '—'}</span>
                          )}
                          {ev.pdfUrl && (
                            <a
                              href={ev.pdfUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              title="打开/下载东方财富研报 PDF 原文"
                              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 hover:bg-rose-100 dark:bg-rose-950/50 dark:text-rose-300"
                            >
                              <FileText className="h-2.5 w-2.5" />
                              PDF
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {ev.epsForecast != null
                          ? `${ev.epsForecast.toFixed(2)}${ev.fiscalYear ? ` (FY${ev.fiscalYear})` : ''}`
                          : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {ev.targetPrice != null ? ev.targetPrice.toFixed(2) : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
