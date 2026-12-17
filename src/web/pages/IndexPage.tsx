import React, { useEffect, useMemo, useState } from 'react';
import { Layers, Search, Star } from 'lucide-react';
import type { Market } from '../../shared/types.js';
import { api, type IndexConstituentRow, type IndexDetailPayload, type IndexSummaryRow } from '../api/client.js';
import { MarketFlag } from '../components/MarketFlag.js';

interface Props {
  onOpenStock: (market: Market, symbol: string) => void;
}

const MARKET_LABEL: Record<Market, string> = { CN: 'A 股', HK: '港股', US: '美股' };
const MARKET_ORDER: Market[] = ['CN', 'HK', 'US'];

function coverageLabel(coverage: string): string {
  switch (coverage) {
    case 'full':
      return '全覆盖';
    case 'top50':
      return '前 50 权重';
    case 'top10':
      return '前 10 权重';
    case 'partial':
      return '部分覆盖';
    case 'none':
      return '无公开权重';
    default:
      return coverage || '—';
  }
}

function coverageBadgeClass(coverage: string): string {
  if (coverage === 'full') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200/70 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-900/60';
  }
  if (coverage === 'none') {
    return 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700';
  }
  return 'bg-amber-50 text-amber-700 border-amber-200/70 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900/60';
}

export const IndexPage: React.FC<Props> = ({ onOpenStock }) => {
  const [indices, setIndices] = useState<IndexSummaryRow[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ market: Market; name: string } | null>(null);
  const [detail, setDetail] = useState<IndexDetailPayload | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    setLoadingList(true);
    api
      .getIndices()
      .then((res) => {
        setIndices(res.indices || []);
        setUpdatedAt(res.updatedAt);
        const first = res.indices?.find((i) => i.name === '沪深300') || res.indices?.[0];
        if (first) setSelected({ market: first.market, name: first.name });
        setLoadingList(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : '加载指数列表失败');
        setLoadingList(false);
      });
  }, []);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setLoadingDetail(true);
    setError(null);
    setQuery('');
    setShowAll(false);
    api
      .getIndexDetail(selected.market, selected.name)
      .then((res) => {
        if (!cancelled) {
          setDetail(res);
          setLoadingDetail(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载指数成分失败');
          setLoadingDetail(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const grouped = useMemo(() => {
    const out: Record<Market, IndexSummaryRow[]> = { CN: [], HK: [], US: [] };
    for (const idx of indices) out[idx.market]?.push(idx);
    return out;
  }, [indices]);

  const filteredConstituents = useMemo(() => {
    if (!detail) return [];
    const q = query.trim().toLowerCase();
    if (!q) return detail.constituents;
    return detail.constituents.filter(
      (c) => c.symbol.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)
    );
  }, [detail, query]);

  const maxWeight = useMemo(() => {
    let m = 0;
    for (const c of detail?.constituents || []) if (c.weight != null && c.weight > m) m = c.weight;
    return m;
  }, [detail]);

  const displayed = showAll ? filteredConstituents : filteredConstituents.slice(0, 100);
  const hasWeights = Boolean(detail?.weightedCount);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-300">
              <Layers className="h-4.5 w-4.5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900 dark:text-white">核心指数成分与权重</h1>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                覆盖项目内提及的 20 个核心指数（A 股 12 个 / 港股 4 个 / 美股 4 个），展示当前成分股及官方披露权重。
                权重覆盖口径以各指数公司公开来源为准（如恒生系列事实表仅披露前 50 或前 10 权重、纳指暂无公开逐股权重）。
              </p>
            </div>
          </div>
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
            数据包更新：{updatedAt || '—'}
          </span>
        </div>

        {loadingList ? (
          <div className="py-8 text-center text-xs text-slate-400">正在加载指数列表...</div>
        ) : (
          <div className="mt-5 space-y-4">
            {MARKET_ORDER.map((m) => (
              <div key={m}>
                <div className="mb-2 flex items-center gap-2">
                  <MarketFlag market={m} className="h-3.5 w-5" />
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">{MARKET_LABEL[m]}</span>
                  <span className="text-[11px] text-slate-400">{grouped[m].length} 个指数</span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                  {grouped[m].map((idx) => {
                    const active = selected?.market === idx.market && selected?.name === idx.name;
                    return (
                      <button
                        key={`${idx.market}:${idx.name}`}
                        type="button"
                        onClick={() => setSelected({ market: idx.market, name: idx.name })}
                        className={`rounded-xl border px-3 py-2.5 text-left transition ${
                          active
                            ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30 dark:border-blue-500 dark:bg-blue-950/40'
                            : 'border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`truncate text-xs font-semibold ${active ? 'text-blue-700 dark:text-blue-300' : 'text-slate-800 dark:text-slate-100'}`}>
                            {idx.name}
                          </span>
                          <span className="shrink-0 text-[10px] tabular-nums text-slate-400">{idx.count} 只</span>
                        </div>
                        <div className="mt-1.5 flex items-center justify-between gap-1.5">
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${coverageBadgeClass(idx.weightCoverage)}`}>
                            {coverageLabel(idx.weightCoverage)}
                          </span>
                          <span className="text-[10px] tabular-nums text-slate-400">{idx.asOf || '—'}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          {error}
        </div>
      )}

      {/* Detail */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {loadingDetail && !detail ? (
          <div className="py-16 text-center text-xs text-slate-400">正在加载成分股与权重...</div>
        ) : detail ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <MarketFlag market={detail.market} className="h-4 w-5.5" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">{detail.name}</h2>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {detail.count} 只成分股
                  </span>
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${coverageBadgeClass(detail.weightCoverage)}`}>
                    {coverageLabel(detail.weightCoverage)}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  数据日期：{detail.asOf || '—'} · 权重来源：{detail.weightSource} · 权重覆盖：{detail.weightedCount}/{detail.count}
                  {detail.weightTotal != null ? ` 只 · 合计 ${detail.weightTotal.toFixed(2)}%` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="筛选代码 / 名称..."
                    className="w-44 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:bg-slate-900"
                  />
                </div>
              </div>
            </div>

            {detail.weightNote && detail.weightCoverage !== 'full' && (
              <p className="mt-3 rounded-lg border border-amber-200/70 bg-amber-50/70 px-3 py-2 text-[11px] leading-relaxed text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                权重口径说明：{detail.weightNote}
              </p>
            )}

            <div className="mt-4 max-h-[640px] overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur dark:bg-slate-900/95">
                  <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <th className="px-4 py-2.5 text-right w-14">序号</th>
                    <th className="px-3 py-2.5">代码</th>
                    <th className="px-3 py-2.5">名称</th>
                    <th className="px-4 py-2.5 text-right w-48">权重（%）</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums dark:divide-slate-800/80">
                  {displayed.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-10 text-center text-slate-400">
                        {query.trim() ? '没有匹配的成分股' : '该指数暂无可展示的成分股'}
                      </td>
                    </tr>
                  ) : (
                    displayed.map((c, idx) => (
                      <tr
                        key={c.symbol}
                        onClick={() => onOpenStock(detail.market, c.symbol)}
                        className="cursor-pointer transition hover:bg-blue-50/40 dark:hover:bg-slate-800/60"
                      >
                        <td className="px-4 py-2 text-right font-mono text-slate-400">{idx + 1}</td>
                        <td className="px-3 py-2 font-mono font-semibold text-slate-700 dark:text-slate-200">{c.symbol}</td>
                        <td className="px-3 py-2 font-medium text-slate-800 dark:text-slate-100">{c.name}</td>
                        <td className="px-4 py-2">
                          {c.weight != null ? (
                            <div className="flex items-center justify-end gap-2.5">
                              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                                <div
                                  className="h-full rounded-full bg-blue-500/80"
                                  style={{ width: `${maxWeight > 0 ? Math.max(2, (c.weight / maxWeight) * 100) : 0}%` }}
                                />
                              </div>
                              <span className="w-14 text-right font-mono font-medium text-slate-800 dark:text-slate-200">
                                {c.weight.toFixed(2)}%
                              </span>
                            </div>
                          ) : (
                            <span className="block text-right text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                显示 {displayed.length} / {filteredConstituents.length} 只
                {hasWeights ? ' · 权重按官方公开口径，缺失显示 —' : ' · 该指数暂无公开逐股权重'}
              </span>
              {filteredConstituents.length > 100 && (
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {showAll ? '收起（仅看前 100）' : `显示全部 ${filteredConstituents.length} 只`}
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="py-16 text-center text-xs text-slate-400">请选择一个指数查看成分股与权重</div>
        )}
      </div>
    </div>
  );
};
