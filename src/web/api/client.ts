import type {
  FinancialPeriod,
  FinancialStatementPayload,
  StatementType,
  StatementView,
} from '../../shared/financials.js';
import type {
  AnalystProfileResponse,
  AnalystSummary,
  AppConfig,
  BrokerEventRecord,
  Market,
  RadarRow,
  StockDetailResponse,
  StockRecord,
  SyncProgressEvent,
  SyncRunRecord,
  WatchlistGroup,
  WatchlistItem,
} from '../../shared/types.js';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string })?.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export interface SummaryPayload {
  summary: {
    totalStocks: { CN: number; HK: number; US: number };
    watchlistCount: number;
    todayUpCount: number;
    todayDownCount: number;
    watchlistChangedCount: number;
    recentBrokerEventCount: number;
    lastSync: SyncRunRecord | null;
  };
  syncProgress: SyncProgressEvent;
  markets: AppConfig['markets'];
  filters: AppConfig['filters'];
  ui: AppConfig['ui'];
}

export interface RadarPayload {
  mode: 'changes' | 'baseline';
  latestDate: string | null;
  availableYears: number[];
  rows: RadarRow[];
}

export interface IndexSummaryRow {
  market: Market;
  name: string;
  count: number;
  weightedCount: number;
  asOf: string;
  weightAvailable: boolean;
  weightCoverage: string;
  weightSource: string;
  weightTotal: number | null;
  weightNote?: string;
}

export interface IndexConstituentRow {
  symbol: string;
  name: string;
  weight: number | null;
}

export interface IndexDetailPayload extends IndexSummaryRow {
  updatedAt: string | null;
  constituents: IndexConstituentRow[];
}

export const api = {
  getSummary: () => requestJson<SummaryPayload>('/api/summary'),

  getIndices: () =>
    requestJson<{ updatedAt: string | null; indices: IndexSummaryRow[] }>('/api/indices'),

  getIndexDetail: (market: Market, name: string) =>
    requestJson<IndexDetailPayload>(`/api/indices/${market}/${encodeURIComponent(name)}`),

  getRadar: (params: {
    market: Market | 'ALL';
    window: 1 | 7 | 30;
    fiscalYear?: number;
    scope: 'all' | 'watchlist';
    direction: 'all' | 'up' | 'down';
    minAnalysts: number;
    minDeltaPct: number;
    search?: string;
  }) => {
    const qs = new URLSearchParams({
      market: params.market,
      window: String(params.window),
      scope: params.scope,
      direction: params.direction,
      minAnalysts: String(params.minAnalysts),
      minDeltaPct: String(params.minDeltaPct),
    });
    if (params.fiscalYear) qs.set('fiscalYear', String(params.fiscalYear));
    if (params.search) qs.set('search', params.search);
    return requestJson<RadarPayload>(`/api/radar?${qs.toString()}`);
  },

  getBrokerEvents: (params: {
    market: Market | 'ALL';
    scope: 'all' | 'watchlist';
    ratingChange: string;
    search?: string;
  }) => {
    const qs = new URLSearchParams({
      market: params.market,
      scope: params.scope,
      ratingChange: params.ratingChange,
    });
    if (params.search) qs.set('search', params.search);
    return requestJson<{ events: BrokerEventRecord[] }>(`/api/events?${qs.toString()}`);
  },

  searchStocks: (q: string, market?: Market) => {
    const qs = new URLSearchParams({ q });
    if (market) qs.set('market', market);
    return requestJson<{ items: StockRecord[] }>(`/api/stocks/search?${qs.toString()}`);
  },

  getStockDetail: (market: Market, symbol: string) =>
    requestJson<StockDetailResponse>(`/api/stocks/${market}/${encodeURIComponent(symbol)}`),

  getFinancialPeriods: (market: Market, symbol: string) =>
    requestJson<{ market: string; symbol: string; periods: FinancialPeriod[] }>(
      `/api/stocks/${market}/${encodeURIComponent(symbol)}/financials`
    ),

  getFinancialStatement: async (
    market: Market,
    symbol: string,
    statement: StatementType,
    period: string,
    view: StatementView
  ): Promise<FinancialStatementPayload> => {
    const res = await fetch(
      `/api/stocks/${market}/${encodeURIComponent(symbol)}/financials/${statement}?period=${encodeURIComponent(
        period
      )}&view=${view}`
    );
    const data = await res.json();
    if (!res.ok) {
      const err = new Error((data as { error?: string })?.error || `HTTP ${res.status}`) as Error & {
        announcementUrl?: string | null;
        announcementTitle?: string | null;
      };
      err.announcementUrl = (data as { announcementUrl?: string | null })?.announcementUrl ?? null;
      err.announcementTitle = (data as { announcementTitle?: string | null })?.announcementTitle ?? null;
      throw err;
    }
    return data as FinancialStatementPayload;
  },

  searchAnalysts: (q: string) =>
    requestJson<{ items: AnalystSummary[]; error?: string }>(
      `/api/analysts/search?q=${encodeURIComponent(q)}`
    ),

  getAnalystProfile: (codeOrName: string) =>
    requestJson<AnalystProfileResponse>(`/api/analysts/${encodeURIComponent(codeOrName)}`),

  getWatchlist: (groupId?: number) =>
    requestJson<{ groups: WatchlistGroup[]; items: WatchlistItem[] }>(
      groupId ? `/api/watchlist?groupId=${groupId}` : '/api/watchlist'
    ),

  createWatchlistGroup: (name: string) =>
    requestJson<{ group: WatchlistGroup }>('/api/watchlist/groups', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  deleteWatchlistGroup: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/watchlist/groups/${id}`, { method: 'DELETE' }),

  clearWatchlistGroup: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/watchlist/groups/${id}/clear`, { method: 'POST' }),

  resetHkDefaultGroup: (id: number) =>
    requestJson<{ ok: boolean; added: number }>(`/api/watchlist/groups/${id}/reset-hk-default`, {
      method: 'POST',
    }),

  addWatchlistItems: (payload: {
    groupId?: number;
    items?: Array<{ market: Market; symbol: string; name?: string; note?: string }>;
    rawText?: string;
  }) =>
    requestJson<{ ok: boolean; added: number; parsedCount: number }>('/api/watchlist/items', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  removeWatchlistItem: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/watchlist/items/${id}`, { method: 'DELETE' }),

  triggerSync: (markets?: Market[]) =>
    requestJson<{ started: boolean; progress: SyncProgressEvent }>('/api/sync/trigger', {
      method: 'POST',
      body: JSON.stringify(markets ? { markets } : {}),
    }),

  getSyncStatus: () =>
    requestJson<{ progress: SyncProgressEvent; runs: SyncRunRecord[] }>('/api/sync/status'),

  getSettings: () => requestJson<{ config: AppConfig }>('/api/settings'),

  updateSettings: (patch: Record<string, unknown>) =>
    requestJson<{ config: AppConfig }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  verifyUsSource: (payload: {
    source: 'yahoo' | 'finnhub';
    proxy?: string;
    finnhubKey?: string;
    enableOnSuccess?: boolean;
  }) =>
    requestJson<{ ok: boolean; latencyMs: number; message: string; config: AppConfig }>(
      '/api/settings/us/verify',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  testWebhook: (payload: {
    provider?: AppConfig['webhook']['provider'];
    url?: string;
    telegramChatId?: string;
  }) =>
    requestJson<{ ok: boolean; status: number; message: string }>('/api/settings/webhook/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runDoctor: () =>
    requestJson<{
      checks: Array<{
        name: string;
        market: string;
        status: 'ok' | 'disabled' | 'failed';
        latencyMs: number;
        message: string;
      }>;
    }>('/api/doctor'),
};

export function getExportUrl(params: {
  format: 'csv' | 'json' | 'md';
  market: Market | 'ALL';
  window: 1 | 7 | 30;
  fiscalYear?: number;
  scope: 'all' | 'watchlist';
}): string {
  const qs = new URLSearchParams({
    format: params.format,
    market: params.market,
    window: String(params.window),
    scope: params.scope,
  });
  if (params.fiscalYear) qs.set('fiscalYear', String(params.fiscalYear));
  return `/api/export?${qs.toString()}`;
}
