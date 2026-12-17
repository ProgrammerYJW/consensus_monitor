export type Market = 'CN' | 'HK' | 'US';

export type MetricType =
  | 'eps'
  | 'net_profit'
  | 'dps'
  | 'revenue'
  | 'target_price_high'
  | 'target_price_low'
  | 'target_price_mean';

export type DataSource =
  | 'eastmoney'
  | 'eastmoney_report'
  | 'eastmoney_hk_rating'
  | 'etnet'
  | 'thsc'
  | 'yahoo'
  | 'finnhub';

export type RatingChangeType =
  | 'upgrade'
  | 'downgrade'
  | 'initiate'
  | 'maintain'
  | 'unknown';

export type WebhookProvider =
  | 'feishu'
  | 'wecom'
  | 'dingtalk'
  | 'telegram'
  | 'generic';

export type TriggerType =
  | 'schedule_10'
  | 'schedule_15'
  | 'schedule_18'
  | 'catchup'
  | 'manual'
  | 'cli';

export interface StockRecord {
  market: Market;
  symbol: string;
  secucode?: string | null;
  name: string;
  industry?: string | null;
  priceCurrency?: string | null;
  latestPrice?: number | null;
  prevClose?: number | null;
  totalShares?: number | null;
  marketCap?: number | null;
  floatMarketCap?: number | null;
  peTtm?: number | null;
  priceDate?: string | null;
  updatedAt: string;
  hasConsensus?: boolean;
}

export interface ForecastRecord {
  market: Market;
  symbol: string;
  fiscalYear: number;
  periodEnd?: string | null;
  isActual: boolean;
  metric: MetricType;
  value: number;
  currency: string;
  analystCount?: number | null;
  ratingBuy?: number | null;
  ratingAdd?: number | null;
  ratingNeutral?: number | null;
  ratingReduce?: number | null;
  ratingSell?: number | null;
  source: DataSource;
  snapshotDate: string;
  updatedAt?: string;
}

export interface ForecastChangeRecord {
  id?: number;
  market: Market;
  symbol: string;
  fiscalYear: number;
  metric: MetricType;
  windowDays: 1 | 7 | 30;
  baseDate: string;
  changeDate: string;
  oldValue: number;
  newValue: number;
  deltaAbs: number;
  deltaPct: number;
  analystCount?: number | null;
  source: DataSource;
}

export interface AnalystRef {
  id: string;
  name: string;
}

export interface BrokerEventRecord {
  id?: number;
  eventUid: string;
  market: Market;
  symbol: string;
  stockName?: string | null;
  brokerName: string;
  researchers?: AnalystRef[];
  publishDate: string;
  title?: string | null;
  rating?: string | null;
  ratingChange: RatingChangeType;
  fiscalYear?: number | null;
  epsForecast?: number | null;
  epsFy1?: number | null;
  epsFy2?: number | null;
  epsFy3?: number | null;
  npFy1?: number | null;
  npFy2?: number | null;
  npFy3?: number | null;
  netProfit?: number | null;
  targetPrice?: number | null;
  currency?: string | null;
  reportUrl?: string | null;
  pdfUrl?: string | null;
  attachPages?: number | null;
  source: DataSource;
  createdAt?: string;
}

export interface WatchlistGroup {
  id: number;
  name: string;
  sortOrder: number;
  createdAt: string;
  itemCount?: number;
}

export interface WatchlistItem {
  id: number;
  groupId: number;
  groupName?: string;
  market: Market;
  symbol: string;
  note: string;
  createdAt: string;
  stockName?: string | null;
  industry?: string | null;
  latestPrice?: number | null;
  priceCurrency?: string | null;
  epsCurrent?: number | null;
  epsCurrency?: string | null;
  epsFiscalYear?: number | null;
  forwardPe?: number | null;
  targetPriceMean?: number | null;
  upsidePct?: number | null;
  analystCount?: number | null;
  deltaPct1d?: number | null;
  deltaPct7d?: number | null;
  deltaPct30d?: number | null;
}

export interface RadarRow {
  market: Market;
  symbol: string;
  name: string;
  industry: string | null;
  inWatchlist: boolean;
  fiscalYear: number;
  metric: MetricType;
  windowDays: 1 | 7 | 30;
  oldValue: number | null;
  newValue: number;
  deltaAbs: number | null;
  deltaPct: number | null;
  currency: string;
  analystCount: number | null;
  latestPrice: number | null;
  priceCurrency: string | null;
  priceCny?: number | null;
  marketCap?: number | null;
  marketCapCny?: number | null;
  forwardPe: number | null;
  targetPriceMean: number | null;
  upsidePct: number | null;
  impliedNetProfit: number | null;
  impliedNetProfitCurrency: string | null;
  impliedNetProfitEstimated: boolean;
  ratingBuy: number | null;
  ratingAdd: number | null;
  ratingNeutral: number | null;
  ratingReduce: number | null;
  ratingSell: number | null;
  changeDate: string;
  source: DataSource;
}

export interface SyncRunRecord {
  id: number;
  triggerType: TriggerType;
  markets: Market[];
  status: 'running' | 'success' | 'partial' | 'failed';
  recordsSaved: number;
  eventsSaved: number;
  changesFound: number;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SyncProgressEvent {
  runId: number | null;
  running: boolean;
  stage: string;
  message: string;
  percent: number;
  timestamp: string;
}

export interface FxRateMap {
  [pair: string]: number;
}

export interface AppConfig {
  server: {
    host: string;
    port: number;
  };
  schedule: {
    enabled: boolean;
    weekdaysOnly: boolean;
    slots: string[]; // e.g. ['10:00', '15:00', '18:00']
    catchupOnStartup: boolean;
  };
  filters: {
    minAnalystCount: number;
    minDeltaPct: number; // e.g. 0.02 = 2%
  };
  markets: {
    cn: {
      enabled: boolean;
      enableReports: boolean;
    };
    hk: {
      enabled: boolean;
      fullScan: boolean;
      concurrency: number;
    };
    us: {
      enabled: boolean;
      verified: boolean;
      source: 'yahoo' | 'finnhub';
      proxy: string;
      finnhubKey: string;
      consecutiveFailDays: number;
      lastFailDate: string | null;
      lastVerifiedAt: string | null;
    };
  };
  webhook: {
    enabled: boolean;
    provider: WebhookProvider;
    url: string;
    telegramChatId?: string;
    onlyWatchlist: boolean;
  };
  ui: {
    theme: 'light' | 'dark';
    colorScheme: 'cn' | 'us'; // 'cn' = red up / green down, 'us' = green up / red down
  };
}

export interface StockDetailResponse {
  stock: StockRecord;
  indexBadges: string[];
  inWatchlist: boolean;
  watchlistGroups: number[];
  fxRates: FxRateMap;
  fiscalYears: Array<{
    fiscalYear: number;
    isActual: boolean;
    periodEnd: string | null;
    eps: number | null;
    epsCurrency: string | null;
    netProfit: number | null;
    netProfitEstimated: boolean;
    netProfitCurrency: string | null;
    dps: number | null;
    targetPriceHigh: number | null;
    targetPriceLow: number | null;
    targetPriceMean: number | null;
    forwardPe: number | null;
    upsidePct: number | null;
    analystCount: number | null;
    ratingBuy: number | null;
    ratingAdd: number | null;
    ratingNeutral: number | null;
    ratingReduce: number | null;
    ratingSell: number | null;
    snapshotDate: string;
    source: DataSource;
  }>;
  history: Array<{
    date: string;
    fiscalYear: number;
    eps: number | null;
    netProfit: number | null;
    netProfitCurrency: string | null;
    price: number | null;
    analystCount: number | null;
  }>;
  rollingHistory: Array<{
    date: string;
    netProfit: number | null;
    price: number | null;
    currency: string;
  }>;
  hkPriceHistory?: Array<{
    date: string;
    price: number;
    currency: string;
  }>;
  hkTargetEvents?: Array<{
    date: string;
    brokerName: string;
    rating: string | null;
    targetPrice: number | null;
    currency: string;
    source: string;
  }>;
  changes: ForecastChangeRecord[];
  brokerEvents: BrokerEventRecord[];
  /**
   * 打开详情页时抓取一次的最新行情快照（不轮询、不写库）；抓取失败或离线时缺省，
   * 界面回退到本地缓存的 latestPrice / prevClose。
   */
  liveQuote?: {
    latestPrice: number | null;
    prevClose: number | null;
    priceDate: string | null;
  };
}

export interface AnalystSummary {
  code: string;
  name: string;
  orgName: string;
  industryName: string | null;
  latestYear: string | null;
  indexValue: number | null;
  yearYield: number | null;
  yield3m: number | null;
  yield6m: number | null;
  yield12m: number | null;
  stockCount: number | null;
  newestStockCode: string | null;
  newestStockName: string | null;
  newestStockRating: string | null;
}

export interface AnalystHistoryRow {
  year: string;
  tradeDate: string;
  orgName: string;
  industryName: string | null;
  indexValue: number | null;
  yearYield: number | null;
  yield3m: number | null;
  yield6m: number | null;
  yield12m: number | null;
  stockCount: number | null;
  newestStockCode: string | null;
  newestStockName: string | null;
}

export interface AnalystProfileResponse {
  profile: AnalystSummary;
  history: AnalystHistoryRow[];
  recentReports: BrokerEventRecord[];
  sacLookupUrl: string;
}
