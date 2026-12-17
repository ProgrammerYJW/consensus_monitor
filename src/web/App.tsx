import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bookmark,
  Layers,
  Moon,
  Search,
  Settings,
  Sun,
  TrendingUp,
  UserRound,
} from 'lucide-react';
import type {
  AppConfig,
  Market,
  StockRecord,
  SyncProgressEvent,
} from '../shared/types.js';
import { api, type SummaryPayload } from './api/client.js';
import { RadarPage } from './pages/RadarPage.js';
import { StockDetailPage } from './pages/StockDetailPage.js';
import { WatchlistPage } from './pages/WatchlistPage.js';
import { IndexPage } from './pages/IndexPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { UsOptInModal } from './components/UsOptInModal.js';
import { MarketFlag } from './components/MarketFlag.js';
import { AnalystDrawer } from './components/AnalystDrawer.js';

type ActiveRoute =
  | { page: 'radar' }
  | { page: 'watchlist' }
  | { page: 'index' }
  | { page: 'settings' }
  | { page: 'detail'; market: Market; symbol: string };

export default function App() {
  const [route, setRoute] = useState<ActiveRoute>({ page: 'radar' });
  const [summaryData, setSummaryData] = useState<SummaryPayload | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [syncProgress, setSyncProgress] = useState<SyncProgressEvent>({
    runId: null,
    running: false,
    stage: 'idle',
    message: '空闲',
    percent: 0,
    timestamp: new Date().toISOString(),
  });
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [colorScheme, setColorScheme] = useState<'cn' | 'us'>('cn');
  const [usModalOpen, setUsModalOpen] = useState(false);
  const [analystDrawer, setAnalystDrawer] = useState<{
    open: boolean;
    code: string | null;
    name: string | null;
  }>({ open: false, code: null, name: null });

  // Global quick search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<StockRecord[]>([]);
  const [searchFocused, setSearchFocused] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const loadBootstrap = useCallback(async () => {
    try {
      const [sum, setRes] = await Promise.all([api.getSummary(), api.getSettings()]);
      setSummaryData(sum);
      setConfig(setRes.config);
      setSyncProgress(sum.syncProgress);
      setTheme(setRes.config.ui.theme);
      setColorScheme(setRes.config.ui.colorScheme);
    } catch (err) {
      console.error('Bootstrap failed:', err);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // Apply dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  // Subscribe to SSE sync progress
  useEffect(() => {
    const es = new EventSource('/api/sync/stream');
    es.addEventListener('progress', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as SyncProgressEvent;
        setSyncProgress((prev) => {
          if (prev.running && !parsed.running) {
            setRefreshTick((t) => t + 1);
            void loadBootstrap();
          }
          return parsed;
        });
      } catch {
        // ignore
      }
    });
    return () => es.close();
  }, [loadBootstrap]);

  // Global search debounce
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      return;
    }
    const timer = setTimeout(() => {
      void api.searchStocks(q).then((r) => setSearchHits(r.items)).catch(() => {});
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  async function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    try {
      const res = await api.updateSettings({ ui: { theme: next } });
      setConfig(res.config);
    } catch {
      // keep local
    }
  }

  async function toggleColorScheme() {
    const next = colorScheme === 'cn' ? 'us' : 'cn';
    setColorScheme(next);
    try {
      const res = await api.updateSettings({ ui: { colorScheme: next } });
      setConfig(res.config);
    } catch {
      // keep local
    }
  }

  async function handleTriggerSync(markets?: Market[]) {
    try {
      const res = await api.triggerSync(markets);
      setSyncProgress(res.progress);
    } catch (err) {
      console.error('Trigger sync error:', err);
    }
  }

  function openStock(market: Market, symbol: string) {
    setSearchQuery('');
    setSearchHits([]);
    setSearchFocused(false);
    setRoute({ page: 'detail', market, symbol });
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/90">
        <div className="mx-auto flex h-15 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => setRoute({ page: 'radar' })}
              className="flex items-center gap-2.5 text-left"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white shadow-xs">
                <TrendingUp className="h-4.5 w-4.5" />
              </div>
              <div className="shrink-0 whitespace-nowrap">
                <div className="text-sm font-bold tracking-tight text-slate-900 dark:text-white">
                  consensus_monitor
                </div>
                <div className="text-[10px] text-slate-400">A股 · 港股 · 美股 一致预期雷达</div>
              </div>
            </button>

            <nav className="hidden items-center gap-1 whitespace-nowrap md:flex">
              <button
                type="button"
                onClick={() => setRoute({ page: 'radar' })}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  route.page === 'radar' || route.page === 'detail'
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Activity className="h-3.5 w-3.5" />
                异动雷达
              </button>
              <button
                type="button"
                onClick={() => setRoute({ page: 'watchlist' })}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  route.page === 'watchlist'
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Bookmark className="h-3.5 w-3.5" />
                关注池
                {summaryData?.summary.watchlistCount ? (
                  <span className="rounded-full bg-slate-200/80 px-1.5 text-[10px] dark:bg-slate-700">
                    {summaryData.summary.watchlistCount}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                onClick={() => setRoute({ page: 'index' })}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  route.page === 'index'
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                指数成分
              </button>
              <button
                type="button"
                onClick={() => setRoute({ page: 'settings' })}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  route.page === 'settings'
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Settings className="h-3.5 w-3.5" />
                设置
              </button>
            </nav>
          </div>

          {/* Search & Quick toggles */}
          <div className="flex items-center gap-2.5">
            <div className="relative w-48 sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜代码/名称/行业 (如 600519)..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:bg-slate-900"
              />
              {searchFocused && searchHits.length > 0 && (
                <div className="absolute right-0 left-0 z-40 mt-1 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                  {searchHits.map((s) => (
                    <button
                      key={`${s.market}:${s.symbol}`}
                      type="button"
                      onMouseDown={() => openStock(s.market, s.symbol)}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <div className="flex items-center gap-1.5">
                        <MarketFlag market={s.market} />
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{s.name}</span>
                        <span className="font-mono text-slate-400">{s.symbol}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {s.hasConsensus === false ? (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-400 dark:bg-slate-800 dark:text-slate-500">
                            {s.market === 'CN' ? '暂无机构覆盖' : '点击查预期'}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">{s.industry || ''}</span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setAnalystDrawer({ open: true, code: null, name: null })}
              title="按姓名查询卖方分析师业绩与履历"
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800/80 dark:bg-indigo-950/50 dark:text-indigo-300 dark:hover:bg-indigo-950"
            >
              <UserRound className="h-3.5 w-3.5" />
              查分析师
            </button>

            <button
              type="button"
              onClick={toggleColorScheme}
              title="切换涨跌配色习惯"
              className="shrink-0 whitespace-nowrap rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {colorScheme === 'cn' ? '红涨绿跌' : '绿涨红跌'}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              title="切换明暗主题"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {route.page === 'radar' && (
          <RadarPage
            summaryData={summaryData}
            syncProgress={syncProgress}
            colorScheme={colorScheme}
            refreshTick={refreshTick}
            onSync={handleTriggerSync}
            onOpenStock={openStock}
            onOpenUsOptIn={() => setUsModalOpen(true)}
          />
        )}

        {route.page === 'detail' && (
          <StockDetailPage
            market={route.market}
            symbol={route.symbol}
            theme={theme}
            colorScheme={colorScheme}
            usEnabled={Boolean(config?.markets.us.enabled && config?.markets.us.verified)}
            onBack={() => setRoute({ page: 'radar' })}
            onOpenUsOptIn={() => setUsModalOpen(true)}
            onOpenAnalyst={(code, name) => setAnalystDrawer({ open: true, code, name })}
            onWatchlistChanged={() => {
              setRefreshTick((t) => t + 1);
              void loadBootstrap();
            }}
          />
        )}

        {route.page === 'watchlist' && (
          <WatchlistPage
            colorScheme={colorScheme}
            refreshTick={refreshTick}
            onOpenStock={openStock}
            onSync={handleTriggerSync}
            onChanged={() => {
              setRefreshTick((t) => t + 1);
              void loadBootstrap();
            }}
          />
        )}

        {route.page === 'index' && <IndexPage onOpenStock={openStock} />}

        {route.page === 'settings' && config && (
          <SettingsPage
            config={config}
            onConfigUpdated={(next) => {
              setConfig(next);
              setTheme(next.ui.theme);
              setColorScheme(next.ui.colorScheme);
              void loadBootstrap();
            }}
            onOpenUsOptIn={() => setUsModalOpen(true)}
          />
        )}
      </main>

      <footer className="mt-8 border-t border-slate-200/70 py-5 text-center text-xs text-slate-400 dark:border-slate-800/80">
        consensus_monitor (MIT) · 数据来源：东方财富 / etnet 经济通 / Yahoo Finance / 腾讯行情 · 仅供个人研究参考，不构成投资建议
      </footer>

      {config && (
        <UsOptInModal
          open={usModalOpen}
          initialConfig={config.markets.us}
          onClose={() => setUsModalOpen(false)}
          onSuccess={(updated) => {
            setConfig(updated);
            setUsModalOpen(false);
            void loadBootstrap();
          }}
        />
      )}

      <AnalystDrawer
        open={analystDrawer.open}
        initialCode={analystDrawer.code}
        initialName={analystDrawer.name}
        colorScheme={colorScheme}
        onClose={() => setAnalystDrawer((prev) => ({ ...prev, open: false }))}
        onOpenStock={openStock}
      />
    </div>
  );
}
