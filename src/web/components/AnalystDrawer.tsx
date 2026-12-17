import React, { useEffect, useState } from 'react';
import {
  Award,
  Building2,
  ExternalLink,
  FileText,
  Search,
  ShieldCheck,
  TrendingUp,
  UserRound,
  X,
} from 'lucide-react';
import type { AnalystProfileResponse, AnalystSummary, Market } from '../../shared/types.js';
import { api } from '../api/client.js';

interface Props {
  open: boolean;
  initialCode?: string | null;
  initialName?: string | null;
  colorScheme: 'cn' | 'us';
  onClose: () => void;
  onOpenStock: (market: Market, symbol: string) => void;
}

function formatYieldPct(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
}

export const AnalystDrawer: React.FC<Props> = ({
  open,
  initialCode,
  initialName,
  colorScheme,
  onClose,
  onOpenStock,
}) => {
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<AnalystSummary[]>([]);
  const [searching, setSearching] = useState(false);

  const [activeCode, setActiveCode] = useState<string | null>(null);
  const [profileData, setProfileData] = useState<AnalystProfileResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const upColor =
    colorScheme === 'cn'
      ? 'text-rose-600 dark:text-rose-400'
      : 'text-emerald-600 dark:text-emerald-400';
  const downColor =
    colorScheme === 'cn'
      ? 'text-emerald-600 dark:text-emerald-400'
      : 'text-rose-600 dark:text-rose-400';

  function yieldClass(val: number | null | undefined): string {
    if (val == null || val === 0) return 'text-slate-700 dark:text-slate-300';
    return val > 0 ? upColor : downColor;
  }

  // Sync initial selection when drawer opens
  useEffect(() => {
    if (!open) return;
    setError(null);
    const key = (initialCode || initialName || '').trim();
    if (key) {
      setActiveCode(key);
      setQuery(initialName || '');
      setSearchResults([]);
    } else {
      setActiveCode(null);
      setProfileData(null);
      setQuery('');
      setSearchResults([]);
    }
  }, [open, initialCode, initialName]);

  // ESC to close
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Load analyst profile whenever activeCode changes
  useEffect(() => {
    if (!open || !activeCode) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getAnalystProfile(activeCode)
      .then((res) => {
        if (!cancelled) {
          setProfileData(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setProfileData(null);
          setError(err instanceof Error ? err.message : '加载分析师档案失败');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeCode]);

  // Debounced search
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q || (profileData && q === profileData.profile.name && searchResults.length === 0)) {
      if (!q) setSearchResults([]);
      return;
    }
    const timer = setTimeout(() => {
      setSearching(true);
      api
        .searchAnalysts(q)
        .then((res) => {
          setSearchResults(res.items || []);
        })
        .catch(() => {
          setSearchResults([]);
        })
        .finally(() => setSearching(false));
    }, 260);
    return () => clearTimeout(timer);
  }, [open, query]);

  if (!open) return null;

  const profile = profileData?.profile;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl dark:bg-slate-900">
        {/* Sticky Drawer Header */}
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
                <UserRound className="h-4.5 w-4.5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">卖方分析师个人档案</h2>
                <p className="text-[11px] text-slate-400">
                  数据来源：东方财富分析师指数库 · 支持按姓名检索卖方分析师
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭分析师抽屉"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>

          {/* Search bar inside drawer */}
          <div className="relative mt-3">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && query.trim()) {
                  if (searchResults.length > 0) {
                    setActiveCode(searchResults[0].code);
                    setSearchResults([]);
                  } else {
                    setActiveCode(query.trim());
                  }
                }
              }}
              placeholder="输入卖方分析师姓名搜索..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pr-20 pl-9 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:bg-slate-900"
            />
            {searching && (
              <span className="absolute top-1/2 right-3 -translate-y-1/2 text-[11px] text-slate-400">
                检索中...
              </span>
            )}
          </div>

          {/* Search Candidates Dropdown */}
          {searchResults.length > 0 && (
            <div className="mt-2 max-h-52 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800">
              {searchResults.map((cand) => (
                <button
                  key={cand.code}
                  type="button"
                  onClick={() => {
                    setActiveCode(cand.code);
                    setQuery(cand.name);
                    setSearchResults([]);
                  }}
                  className="flex w-full items-center justify-between border-b border-slate-100 px-3.5 py-2.5 text-left text-xs last:border-b-0 hover:bg-indigo-50/60 dark:border-slate-700/70 dark:hover:bg-slate-700/60"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{cand.name}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                      {cand.orgName}
                    </span>
                    {cand.industryName && (
                      <span className="text-[11px] text-slate-400">{cand.industryName}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                    {cand.indexValue != null && (
                      <span className="text-slate-500 dark:text-slate-400">
                        指数 {cand.indexValue.toFixed(1)}
                      </span>
                    )}
                    <span className={`font-semibold ${yieldClass(cand.yield12m)}`}>
                      12M {formatYieldPct(cand.yield12m)}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {!activeCode && !loading && (
            <div className="rounded-2xl border border-dashed border-slate-200 py-14 text-center dark:border-slate-800">
              <UserRound className="mx-auto mb-3 h-9 w-9 text-slate-300 dark:text-slate-600" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                在上方输入姓名搜索卖方分析师
              </p>
              <p className="mt-1 text-xs text-slate-400">
                也可直接在任意 A 股详情页的「机构盈利预测与最新研报明细」中点击分析师姓名查看
              </p>
            </div>
          )}

          {loading && (
            <div className="py-16 text-center text-xs text-slate-400">正在拉取分析师档案与历年业绩...</div>
          )}

          {error && !loading && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
              {error}
            </div>
          )}

          {profile && !loading && (
            <>
              {/* Profile Card */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                        {profile.name}
                      </h3>
                      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                        <Building2 className="h-3 w-3" />
                        {profile.orgName}
                      </span>
                      {profile.industryName && (
                        <span className="rounded-full bg-slate-200/80 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                          {profile.industryName}
                        </span>
                      )}
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>东财编号：{profile.code}</span>
                      {profile.latestYear && <span>最新数据年份：{profile.latestYear}</span>}
                      {profile.stockCount != null && (
                        <span>
                          当前跟踪标的：<strong className="text-slate-800 dark:text-slate-100">{profile.stockCount} 只</strong>
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-right dark:border-slate-700 dark:bg-slate-900">
                    <div className="flex items-center justify-end gap-1 text-[10px] text-slate-400">
                      <Award className="h-3 w-3 text-indigo-500" />
                      东财分析师指数 (基准 1000)
                    </div>
                    <div className="mt-0.5 font-mono text-lg font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">
                      {profile.indexValue != null ? profile.indexValue.toFixed(2) : '—'}
                    </div>
                  </div>
                </div>

                {profile.newestStockName && profile.newestStockCode && (
                  <div className="mt-3 flex items-center justify-between rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-xs dark:border-slate-700/80 dark:bg-slate-900/70">
                    <span className="text-slate-500 dark:text-slate-400">最新评级跟踪标的</span>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenStock('CN', profile.newestStockCode!);
                        onClose();
                      }}
                      className="inline-flex items-center gap-1.5 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      <span>{profile.newestStockName}</span>
                      <span className="font-mono text-[11px] text-slate-400">{profile.newestStockCode}</span>
                      {profile.newestStockRating &&
                        !profile.newestStockRating.includes(profile.newestStockCode) &&
                        !profile.newestStockRating.includes(profile.newestStockName) && (
                          <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                            {profile.newestStockRating}
                          </span>
                        )}
                    </button>
                  </div>
                )}
              </div>

              {/* 4 Return KPI Cards */}
              <div>
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <TrendingUp className="h-3.5 w-3.5 text-indigo-500" />
                  跟踪标的区间收益率
                </div>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {[
                    { label: '今年以来', val: profile.yearYield },
                    { label: '近 3 个月', val: profile.yield3m },
                    { label: '近 6 个月', val: profile.yield6m },
                    { label: '近 12 个月', val: profile.yield12m },
                  ].map((card) => (
                    <div
                      key={card.label}
                      className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-center dark:border-slate-800 dark:bg-slate-900/70"
                    >
                      <div className="text-[11px] text-slate-400">{card.label}</div>
                      <div
                        className={`mt-1 font-mono text-sm font-bold tabular-nums ${yieldClass(card.val)}`}
                      >
                        {formatYieldPct(card.val)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Multi-Year Career & Performance History */}
              <div>
                <h4 className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  历年业绩与执业券商履历（近 {profileData.history.length} 年）
                </h4>
                <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-center text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-800/60">
                        <th className="px-2.5 py-2">年份</th>
                        <th className="px-2.5 py-2">执业券商</th>
                        <th className="px-2.5 py-2">研究行业</th>
                        <th className="px-2.5 py-2">分析师指数</th>
                        <th className="px-2.5 py-2">年度收益率</th>
                        <th className="px-2.5 py-2">跟踪股数</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums dark:divide-slate-800/80">
                      {profileData.history.map((h) => (
                        <tr key={h.year}>
                          <td className="px-2.5 py-2 font-mono font-semibold text-slate-700 dark:text-slate-200">
                            {h.year}
                          </td>
                          <td className="px-2.5 py-2 font-medium text-slate-800 dark:text-slate-100">
                            {h.orgName}
                          </td>
                          <td className="px-2.5 py-2 text-slate-500 dark:text-slate-400">
                            {h.industryName || '—'}
                          </td>
                          <td className="px-2.5 py-2 font-mono">
                            {h.indexValue != null ? h.indexValue.toFixed(1) : '—'}
                          </td>
                          <td className={`px-2.5 py-2 font-mono font-semibold ${yieldClass(h.yearYield)}`}>
                            {formatYieldPct(h.yearYield)}
                          </td>
                          <td className="px-2.5 py-2 font-mono text-slate-500">
                            {h.stockCount ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Recent Local DB Reports */}
              <div>
                <h4 className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  本地库收录的近期研报（{profileData.recentReports.length}）
                </h4>
                {profileData.recentReports.length === 0 ? (
                  <p className="rounded-xl border border-slate-200/80 bg-slate-50 px-4 py-4 text-center text-[11px] text-slate-400 dark:border-slate-800 dark:bg-slate-800/40">
                    本地研报库暂未缓存该分析师近期研报（打开其覆盖的个股详情页或同步全市场研报后将自动收录）
                  </p>
                ) : (
                  <div className="space-y-2">
                    {profileData.recentReports.map((ev) => (
                      <div
                        key={ev.eventUid}
                        className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/60"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] text-slate-400">{ev.publishDate}</span>
                            <button
                              type="button"
                              onClick={() => {
                                onOpenStock(ev.market, ev.symbol);
                                onClose();
                              }}
                              className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                            >
                              {ev.stockName || ev.symbol} ({ev.symbol})
                            </button>
                            {ev.rating && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                {ev.rating}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            {ev.pdfUrl && (
                              <a
                                href={ev.pdfUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-600 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300"
                              >
                                <FileText className="h-3 w-3" />
                                PDF{ev.attachPages ? ` · ${ev.attachPages}页` : ''}
                              </a>
                            )}
                          </div>
                        </div>
                        {ev.title && (
                          <div className="mt-1.5">
                            {ev.reportUrl ? (
                              <a
                                href={ev.reportUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-slate-700 hover:text-blue-600 hover:underline dark:text-slate-300 dark:hover:text-blue-400"
                              >
                                <span>{ev.title}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            ) : (
                              <span className="text-slate-700 dark:text-slate-300">{ev.title}</span>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Official SAC Compliance Lookup Link */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span>需核验官方执业编号、学历及完整历史执业机构变更？</span>
                  </div>
                  <a
                    href={profileData.sacLookupUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-600 shadow-xs ring-1 ring-slate-200 hover:bg-indigo-50 dark:bg-slate-900 dark:text-indigo-300 dark:ring-slate-700"
                  >
                    前往中国证券业协会公示查询
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
