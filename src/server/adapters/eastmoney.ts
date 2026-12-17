import type {
  AnalystHistoryRow,
  AnalystRef,
  AnalystSummary,
  BrokerEventRecord,
  ForecastRecord,
  Market,
  RatingChangeType,
  StockRecord,
} from '../../shared/types.js';
import { httpRequest, sleep } from '../http/client.js';
import { daysAgoDateString, todayDateString, type AdapterSyncResult } from './types.js';

const EASTMONEY_CONSENSUS_URL = 'https://datacenter-web.eastmoney.com/api/data/v1/get';
const EASTMONEY_HK_F10_URL = 'https://datacenter.eastmoney.com/securities/api/data/v1/get';
const EASTMONEY_REPORT_URL = 'https://reportapi.eastmoney.com/report/list';
const EASTMONEY_CLIST_URL = 'https://push2.eastmoney.com/api/qt/clist/get';
const EASTMONEY_QUOTE_URL = 'https://push2.eastmoney.com/api/qt/stock/get';
const EASTMONEY_SUGGEST_URL = 'https://searchapi.eastmoney.com/api/suggest/get';
const EASTMONEY_F10_FORECAST_URL = 'https://emweb.securities.eastmoney.com/PC_HSF10/ProfitForecast/PageAjax';

export const SAC_LOOKUP_URL = 'https://gs.sac.net.cn/pages/registration/train-line-register.html';

export interface EastMoneyConsensusRow {
  SECUCODE?: string;
  SECURITY_CODE: string;
  SECURITY_NAME_ABBR: string;
  RATING_ORG_NUM?: number | null;
  RATING_BUY_NUM?: number | null;
  RATING_ADD_NUM?: number | null;
  RATING_NEUTRAL_NUM?: number | null;
  RATING_REDUCE_NUM?: number | null;
  RATING_SALE_NUM?: number | null;
  YEAR1?: number | null;
  YEAR_MARK1?: string | null;
  EPS1?: number | null;
  YEAR2?: number | null;
  YEAR_MARK2?: string | null;
  EPS2?: number | null;
  YEAR3?: number | null;
  YEAR_MARK3?: string | null;
  EPS3?: number | null;
  YEAR4?: number | null;
  YEAR_MARK4?: string | null;
  EPS4?: number | null;
  INDUSTRY_BOARD?: string | null;
  DEC_AIMPRICEMAX?: number | null;
  DEC_AIMPRICEMIN?: number | null;
}

export interface EastMoneyReportRow {
  title?: string;
  stockName?: string;
  stockCode?: string;
  orgSName?: string;
  orgName?: string;
  publishDate?: string;
  infoCode?: string;
  predictThisYearEps?: string | number | null;
  predictNextYearEps?: string | number | null;
  predictNextTwoYearEps?: string | number | null;
  emRatingName?: string;
  sRatingName?: string;
  ratingChange?: number | string | null;
  indvAimPriceT?: string | number | null;
  indvAimPriceL?: string | number | null;
  attachPages?: number | string | null;
  author?: string[] | null;
  authorID?: string[] | null;
  researcher?: string | null;
}

export interface EastMoneyHkOrgRatingRow {
  SECUCODE?: string;
  SECURITY_CODE?: string;
  SECURITY_NAME_ABBR?: string;
  ORG_CODE?: string;
  ORG_NAME?: string;
  RATING_NAME?: string | null;
  PRE_RATING_NAME?: string | null;
  TARGET_PRICE?: number | string | null;
  PRE_TARGET_PRICE?: number | string | null;
  TARGET_PRICE_CHANGE?: number | string | null;
  PUBLISH_DATE?: string;
}

export interface EastMoneyAnalystRankRow {
  ANALYST_CODE?: string;
  ANALYST_NAME?: string;
  TRADE_DATE?: string;
  YEAR?: string | number;
  ORG_NAME?: string;
  ORG_CODE?: string;
  INDEX_VALUE?: number | string | null;
  YEAR_YIELD?: number | string | null;
  YIELD_3?: number | string | null;
  YIELD_6?: number | string | null;
  YIELD_12?: number | string | null;
  SECURITY_COUNT?: number | string | null;
  SECURITY_NAME_ABBR?: string | null;
  SECUCODE?: string | null;
  SECURITY_CODE?: string | null;
  NEWEST_STOCK_RATING?: string | null;
  INDUSTRY_CODE?: string | null;
  INDUSTRY_NAME?: string | null;
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function mapEastMoneyRatingChange(code: number | string | null | undefined): RatingChangeType {
  const n = Number(code);
  if (n === 0) return 'initiate';
  if (n === 1) return 'upgrade';
  if (n === 2) return 'downgrade';
  if (n === 3) return 'maintain';
  return 'unknown';
}

export function parseEastMoneyConsensusRows(
  rows: EastMoneyConsensusRow[],
  snapshotDate: string
): { stocks: StockRecord[]; forecasts: ForecastRecord[] } {
  const now = new Date().toISOString();
  const stocks: StockRecord[] = [];
  const forecasts: ForecastRecord[] = [];

  for (const row of rows) {
    const symbol = String(row.SECURITY_CODE || '').trim();
    if (!symbol) continue;

    stocks.push({
      market: 'CN',
      symbol,
      secucode: row.SECUCODE || null,
      name: row.SECURITY_NAME_ABBR || symbol,
      industry: row.INDUSTRY_BOARD || null,
      priceCurrency: 'CNY',
      updatedAt: now,
    });

    const orgNum = toFiniteNumber(row.RATING_ORG_NUM);
    const rBuy = toFiniteNumber(row.RATING_BUY_NUM);
    const rAdd = toFiniteNumber(row.RATING_ADD_NUM);
    const rNeutral = toFiniteNumber(row.RATING_NEUTRAL_NUM);
    const rReduce = toFiniteNumber(row.RATING_REDUCE_NUM);
    const rSell = toFiniteNumber(row.RATING_SALE_NUM);

    const slots: Array<[number | null | undefined, string | null | undefined, number | null | undefined]> = [
      [row.YEAR1, row.YEAR_MARK1, row.EPS1],
      [row.YEAR2, row.YEAR_MARK2, row.EPS2],
      [row.YEAR3, row.YEAR_MARK3, row.EPS3],
      [row.YEAR4, row.YEAR_MARK4, row.EPS4],
    ];

    for (const [yr, mark, epsVal] of slots) {
      const fiscalYear = toFiniteNumber(yr);
      const eps = toFiniteNumber(epsVal);
      if (!fiscalYear || eps === null) continue;
      forecasts.push({
        market: 'CN',
        symbol,
        fiscalYear,
        periodEnd: `${fiscalYear}-12-31`,
        isActual: String(mark || '').toUpperCase() === 'A',
        metric: 'eps',
        value: Number(eps.toFixed(4)),
        currency: 'CNY',
        analystCount: orgNum,
        ratingBuy: rBuy,
        ratingAdd: rAdd,
        ratingNeutral: rNeutral,
        ratingReduce: rReduce,
        ratingSell: rSell,
        source: 'eastmoney',
        snapshotDate,
        updatedAt: now,
      });
    }

    const tpMax = toFiniteNumber(row.DEC_AIMPRICEMAX);
    const tpMin = toFiniteNumber(row.DEC_AIMPRICEMIN);
    const refYear = toFiniteNumber(row.YEAR2) || new Date().getFullYear();

    if (tpMax !== null && tpMax > 0) {
      forecasts.push({
        market: 'CN',
        symbol,
        fiscalYear: refYear,
        isActual: false,
        metric: 'target_price_high',
        value: tpMax,
        currency: 'CNY',
        analystCount: orgNum,
        source: 'eastmoney',
        snapshotDate,
        updatedAt: now,
      });
    }
    if (tpMin !== null && tpMin > 0) {
      forecasts.push({
        market: 'CN',
        symbol,
        fiscalYear: refYear,
        isActual: false,
        metric: 'target_price_low',
        value: tpMin,
        currency: 'CNY',
        analystCount: orgNum,
        source: 'eastmoney',
        snapshotDate,
        updatedAt: now,
      });
    }
    if (tpMax !== null && tpMin !== null && tpMax > 0 && tpMin > 0) {
      forecasts.push({
        market: 'CN',
        symbol,
        fiscalYear: refYear,
        isActual: false,
        metric: 'target_price_mean',
        value: Number(((tpMax + tpMin) / 2).toFixed(2)),
        currency: 'CNY',
        analystCount: orgNum,
        source: 'eastmoney',
        snapshotDate,
        updatedAt: now,
      });
    }
  }

  return { stocks, forecasts };
}

export function extractEastMoneyResearchers(row: EastMoneyReportRow): AnalystRef[] {
  const out: AnalystRef[] = [];
  const seen = new Set<string>();

  if (Array.isArray(row.author) && row.author.length > 0) {
    for (const entry of row.author) {
      const s = String(entry || '').trim();
      if (!s) continue;
      const dotIdx = s.indexOf('.');
      if (dotIdx > 0) {
        const id = s.slice(0, dotIdx).trim();
        const name = s.slice(dotIdx + 1).trim();
        if (name && !seen.has(id || name)) {
          seen.add(id || name);
          out.push({ id, name });
        }
      } else if (!seen.has(s)) {
        seen.add(s);
        out.push({ id: '', name: s });
      }
    }
  }

  if (out.length === 0 && row.researcher) {
    const names = String(row.researcher)
      .split(/[,，、;；\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    const ids = Array.isArray(row.authorID) ? row.authorID : [];
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      const id = String(ids[i] || '').trim();
      if (!seen.has(id || name)) {
        seen.add(id || name);
        out.push({ id, name });
      }
    }
  }

  return out;
}

export function parseEastMoneyReportRows(rows: EastMoneyReportRow[]): BrokerEventRecord[] {
  const now = new Date().toISOString();
  const events: BrokerEventRecord[] = [];

  for (const r of rows) {
    const symbol = String(r.stockCode || '').trim();
    const infoCode = String(r.infoCode || '').trim();
    if (!symbol || !infoCode) continue;

    const pubRaw = String(r.publishDate || '').slice(0, 10);
    const publishDate = /^\d{4}-\d{2}-\d{2}$/.test(pubRaw) ? pubRaw : todayDateString();
    const pubYear = Number(publishDate.slice(0, 4)) || new Date().getFullYear();

    const epsThis = toFiniteNumber(r.predictThisYearEps);
    const epsNext = toFiniteNumber(r.predictNextYearEps);
    const epsNextTwo = toFiniteNumber(r.predictNextTwoYearEps);
    const tpHigh = toFiniteNumber(r.indvAimPriceT);
    const tpLow = toFiniteNumber(r.indvAimPriceL);
    const targetPrice = tpHigh ?? tpLow;
    const attachPages = toFiniteNumber(r.attachPages);
    const researchers = extractEastMoneyResearchers(r);

    events.push({
      eventUid: `em:${infoCode}`,
      market: 'CN',
      symbol,
      stockName: r.stockName || symbol,
      brokerName: r.orgSName || r.orgName || '未知机构',
      researchers: researchers.length > 0 ? researchers : undefined,
      publishDate,
      title: r.title || null,
      rating: r.emRatingName || r.sRatingName || null,
      ratingChange: mapEastMoneyRatingChange(r.ratingChange),
      fiscalYear: epsThis !== null ? pubYear : epsNext !== null ? pubYear + 1 : pubYear,
      epsForecast: epsThis ?? epsNext,
      epsFy1: epsThis,
      epsFy2: epsNext,
      epsFy3: epsNextTwo,
      netProfit: null,
      targetPrice,
      currency: 'CNY',
      reportUrl: `https://data.eastmoney.com/report/zw_stock.jshtml?infocode=${encodeURIComponent(infoCode)}`,
      pdfUrl: `https://pdf.dfcfw.com/pdf/H3_${encodeURIComponent(infoCode)}_1.pdf`,
      attachPages: attachPages != null ? Math.round(attachPages) : null,
      source: 'eastmoney_report',
      createdAt: now,
    });
  }

  return events;
}

export async function fetchEastMoneyConsensusAll(
  onProgress?: (page: number, totalPages: number) => void
): Promise<{ stocks: StockRecord[]; forecasts: ForecastRecord[] }> {
  const currentYear = new Date().getFullYear();
  const snapshotDate = todayDateString();
  const pageSize = 500;
  let pageNumber = 1;
  let totalPages = 1;
  const allRows: EastMoneyConsensusRow[] = [];

  while (pageNumber <= totalPages && pageNumber <= 20) {
    const params = new URLSearchParams({
      reportName: 'RPT_WEB_RESPREDICT',
      columns: 'ALL',
      filter: `(YEAR2=${currentYear})`,
      pageNumber: String(pageNumber),
      pageSize: String(pageSize),
      sortColumns: 'RATING_ORG_NUM',
      sortTypes: '-1',
      source: 'WEB',
      client: 'WEB',
    });

    const res = await httpRequest(`${EASTMONEY_CONSENSUS_URL}?${params.toString()}`, {
      headers: { Referer: 'https://data.eastmoney.com/' },
      timeoutMs: 20000,
      retries: 3,
      cacheTtlMs: 5 * 60 * 1000,
    });

    if (res.status !== 200) {
      throw new Error(`EastMoney consensus HTTP ${res.status} on page ${pageNumber}`);
    }

    const payload = res.json<{
      success?: boolean;
      result?: { pages?: number; count?: number; data?: EastMoneyConsensusRow[] };
    }>();

    const data = payload?.result?.data || [];
    totalPages = payload?.result?.pages || 1;
    allRows.push(...data);
    onProgress?.(pageNumber, totalPages);

    pageNumber++;
    if (pageNumber <= totalPages) {
      // Strictly serial + polite delay to avoid EastMoney IP throttling
      await sleep(300);
    }
  }

  return parseEastMoneyConsensusRows(allRows, snapshotDate);
}

export async function fetchEastMoneyRecentReports(
  days = 7,
  maxPages = 4
): Promise<BrokerEventRecord[]> {
  const endTime = todayDateString();
  const beginTime = daysAgoDateString(days);
  const allEvents: BrokerEventRecord[] = [];

  for (let page = 1; page <= maxPages; page++) {
    const params = new URLSearchParams({
      industryCode: '*',
      pageSize: '50',
      industry: '*',
      rating: '',
      ratingChange: '',
      beginTime,
      endTime,
      pageNo: String(page),
      fields: '',
      qType: '0',
      orgCode: '',
      code: '*',
      rcode: '',
      p: String(page),
      pageNum: String(page),
      pageNumber: String(page),
    });

    const res = await httpRequest(`${EASTMONEY_REPORT_URL}?${params.toString()}`, {
      headers: { Referer: 'https://data.eastmoney.com/report/' },
      timeoutMs: 15000,
      retries: 2,
      cacheTtlMs: 5 * 60 * 1000,
    });

    if (res.status !== 200) {
      throw new Error(`EastMoney reportapi HTTP ${res.status}`);
    }

    const payload = res.json<{ TotalPage?: number; data?: EastMoneyReportRow[] }>();
    const rows = payload?.data || [];
    if (rows.length === 0) break;

    allEvents.push(...parseEastMoneyReportRows(rows));
    const totalPage = payload?.TotalPage || 1;
    if (page >= totalPage) break;
    await sleep(300);
  }

  return allEvents;
}

export async function fetchEastMoneyStockReports(
  symbol: string,
  days = 365,
  pageSize = 50
): Promise<BrokerEventRecord[]> {
  const code = symbol.trim().padStart(6, '0');
  const endTime = todayDateString();
  const beginTime = daysAgoDateString(days);
  const params = new URLSearchParams({
    industryCode: '*',
    pageSize: String(pageSize),
    industry: '*',
    rating: '',
    ratingChange: '',
    beginTime,
    endTime,
    pageNo: '1',
    fields: '',
    qType: '0',
    orgCode: '',
    code,
    rcode: '',
    p: '1',
    pageNum: '1',
    pageNumber: '1',
  });

  const res = await httpRequest(`${EASTMONEY_REPORT_URL}?${params.toString()}`, {
    headers: { Referer: 'https://data.eastmoney.com/report/' },
    timeoutMs: 12000,
    retries: 2,
    cacheTtlMs: 30 * 60 * 1000,
  });

  if (res.status !== 200) {
    throw new Error(`EastMoney stock reportapi HTTP ${res.status} for ${code}`);
  }

  const payload = res.json<{ data?: EastMoneyReportRow[] }>();
  return parseEastMoneyReportRows(payload?.data || []);
}

export interface EastMoneyF10ForecastResult {
  consensusNetProfits: ForecastRecord[];
  brokerDetailByOrg: Array<{
    brokerName: string;
    publishDate: string;
    byYear: Record<number, { eps: number | null; netProfit: number | null }>;
  }>;
}

function toF10ExchangePrefix(symbol: string, secucode?: string | null): string {
  const code = symbol.trim().padStart(6, '0');
  if (secucode) {
    const upper = secucode.toUpperCase();
    if (upper.endsWith('.SH')) return `SH${code}`;
    if (upper.endsWith('.SZ')) return `SZ${code}`;
    if (upper.endsWith('.BJ')) return `BJ${code}`;
  }
  if (code.startsWith('6')) return `SH${code}`;
  if (code.startsWith('8') || code.startsWith('4') || code.startsWith('9')) return `BJ${code}`;
  return `SZ${code}`;
}

function normalizeBrokerKey(name: string): string {
  return name
    .replace(/股份|有限|责任|公司|证券|研究|所/g, '')
    .replace(/\s+/g, '')
    .trim();
}

/**
 * Fetch exact per-broker and consensus parent net profit (归母净利润原值)
 * from EastMoney F10 ProfitForecast (PC_HSF10/ProfitForecast/PageAjax).
 */
export async function fetchEastMoneyF10ProfitForecast(
  symbol: string,
  secucode?: string | null
): Promise<EastMoneyF10ForecastResult> {
  const code = symbol.trim().padStart(6, '0');
  const f10Code = toF10ExchangePrefix(code, secucode);
  const snapshotDate = todayDateString();
  const now = new Date().toISOString();

  const res = await httpRequest(`${EASTMONEY_F10_FORECAST_URL}?code=${encodeURIComponent(f10Code)}`, {
    headers: { Referer: 'https://emweb.securities.eastmoney.com/' },
    timeoutMs: 10000,
    retries: 1,
    cacheTtlMs: 30 * 60 * 1000,
  });

  if (res.status !== 200) {
    return { consensusNetProfits: [], brokerDetailByOrg: [] };
  }

  const payload = res.json<{
    yctj_chart?: Array<{
      YEAR?: number;
      YEAR_MARK?: string;
      PARENT_NETPROFIT?: number | null;
    }>;
    ycmx?: Array<{
      PUBLISH_DATE?: string;
      ORG_NAME_ABBR?: string;
      YEAR1?: number;
      EPS1?: number | null;
      PARENT_NETPROFIT1?: number | null;
      YEAR2?: number;
      EPS2?: number | null;
      PARENT_NETPROFIT2?: number | null;
      YEAR3?: number;
      EPS3?: number | null;
      PARENT_NETPROFIT3?: number | null;
      YEAR4?: number;
      EPS4?: number | null;
      PARENT_NETPROFIT4?: number | null;
    }>;
  }>();

  const consensusNetProfits: ForecastRecord[] = [];
  for (const row of payload?.yctj_chart || []) {
    const yr = toFiniteNumber(row.YEAR);
    const np = toFiniteNumber(row.PARENT_NETPROFIT);
    if (!yr || np === null) continue;
    consensusNetProfits.push({
      market: 'CN',
      symbol: code,
      fiscalYear: yr,
      periodEnd: `${yr}-12-31`,
      isActual: String(row.YEAR_MARK || '').toUpperCase() === 'A',
      metric: 'net_profit',
      value: Number(np.toFixed(2)),
      currency: 'CNY',
      source: 'eastmoney',
      snapshotDate,
      updatedAt: now,
    });
  }

  const brokerDetailByOrg: EastMoneyF10ForecastResult['brokerDetailByOrg'] = [];
  for (const row of payload?.ycmx || []) {
    const brokerName = String(row.ORG_NAME_ABBR || '').trim();
    const publishDate = String(row.PUBLISH_DATE || '').slice(0, 10);
    if (!brokerName || !/^\d{4}-\d{2}-\d{2}$/.test(publishDate)) continue;
    const byYear: Record<number, { eps: number | null; netProfit: number | null }> = {};
    const slots: Array<[number | undefined, number | null | undefined, number | null | undefined]> = [
      [row.YEAR1, row.EPS1, row.PARENT_NETPROFIT1],
      [row.YEAR2, row.EPS2, row.PARENT_NETPROFIT2],
      [row.YEAR3, row.EPS3, row.PARENT_NETPROFIT3],
      [row.YEAR4, row.EPS4, row.PARENT_NETPROFIT4],
    ];
    for (const [yrRaw, epsRaw, npRaw] of slots) {
      const yr = toFiniteNumber(yrRaw);
      if (!yr) continue;
      byYear[yr] = {
        eps: toFiniteNumber(epsRaw),
        netProfit: toFiniteNumber(npRaw),
      };
    }
    brokerDetailByOrg.push({ brokerName, publishDate, byYear });
  }

  return { consensusNetProfits, brokerDetailByOrg };
}

/**
 * Fetch 1-year broker reports for a CN stock AND enrich them with exact broker
 * parent net profit forecasts from EastMoney F10 (ycmx + yctj_chart).
 */
export async function fetchEastMoneyStockReportsEnriched(
  symbol: string,
  secucode?: string | null,
  days = 365,
  pageSize = 50
): Promise<{ reports: BrokerEventRecord[]; consensusNetProfits: ForecastRecord[] }> {
  const [reports, f10] = await Promise.all([
    fetchEastMoneyStockReports(symbol, days, pageSize).catch(() => [] as BrokerEventRecord[]),
    fetchEastMoneyF10ProfitForecast(symbol, secucode).catch(
      (): EastMoneyF10ForecastResult => ({ consensusNetProfits: [], brokerDetailByOrg: [] })
    ),
  ]);

  if (reports.length > 0 && f10.brokerDetailByOrg.length > 0) {
    for (const ev of reports) {
      const evKey = normalizeBrokerKey(ev.brokerName);
      if (!evKey) continue;
      const evTime = new Date(`${ev.publishDate}T00:00:00`).getTime();

      // Match same broker with closest publish date within ±10 days
      let best: EastMoneyF10ForecastResult['brokerDetailByOrg'][number] | null = null;
      let bestDiff = Infinity;
      for (const item of f10.brokerDetailByOrg) {
        const itemKey = normalizeBrokerKey(item.brokerName);
        if (!itemKey || (itemKey !== evKey && !itemKey.includes(evKey) && !evKey.includes(itemKey))) {
          continue;
        }
        const diffDays = Math.abs(new Date(`${item.publishDate}T00:00:00`).getTime() - evTime) / 86400000;
        if (diffDays <= 10 && diffDays < bestDiff) {
          best = item;
          bestDiff = diffDays;
        }
      }

      if (best) {
        const pubYear = Number(ev.publishDate.slice(0, 4));
        if (Number.isFinite(pubYear) && pubYear > 2000) {
          const y1 = best.byYear[pubYear];
          const y2 = best.byYear[pubYear + 1];
          const y3 = best.byYear[pubYear + 2];
          if (y1?.netProfit != null) ev.npFy1 = y1.netProfit;
          if (y2?.netProfit != null) ev.npFy2 = y2.netProfit;
          if (y3?.netProfit != null) ev.npFy3 = y3.netProfit;
          if (ev.fiscalYear && best.byYear[ev.fiscalYear]?.netProfit != null) {
            ev.netProfit = best.byYear[ev.fiscalYear].netProfit;
          } else if (y1?.netProfit != null) {
            ev.netProfit = y1.netProfit;
          }
        }
      }
    }
  }

  return { reports, consensusNetProfits: f10.consensusNetProfits };
}

export async function syncEastMoneyCN(
  enableReports: boolean,
  onProgress?: (msg: string) => void
): Promise<AdapterSyncResult> {
  const warnings: string[] = [];
  onProgress?.('正在拉取 A 股东财全市场一致预期...');
  const { stocks, forecasts } = await fetchEastMoneyConsensusAll((p, total) => {
    onProgress?.(`A 股东财一致预期：第 ${p}/${total} 页`);
  });

  let brokerEvents: BrokerEventRecord[] = [];
  if (enableReports) {
    try {
      onProgress?.('正在拉取 A 股近 7 日个股研报动态（路线 A）...');
      brokerEvents = await fetchEastMoneyRecentReports(7, 4);
    } catch (err) {
      warnings.push(
        `A 股研报流降级（不影响主快照）：${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return { stocks, forecasts, brokerEvents, warnings };
}

/**
 * Fetch the full A-share stock directory (SH + SZ + BJ, ~5,400–5,900 listings including ST & micro-caps)
 * so global search can find every A-share even when it has zero analyst coverage.
 */
export async function fetchEastMoneyAllAShareDirectory(
  onProgress?: (msg: string) => void
): Promise<StockRecord[]> {
  const now = new Date().toISOString();
  const priceDate = todayDateString();
  const pageSize = 100;
  let pn = 1;
  let totalPages = 1;
  const stocks: StockRecord[] = [];
  const seen = new Set<string>();

  while (pn <= totalPages && pn <= 80) {
    const params = new URLSearchParams({
      pn: String(pn),
      pz: String(pageSize),
      po: '1',
      np: '1',
      ut: 'bd1d9ddb04089700cf9c27f6f7426281',
      fltt: '2',
      invt: '2',
      fid: 'f12',
      fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048',
      fields: 'f12,f13,f14,f2,f18,f20,f21,f100',
    });

    const res = await httpRequest(`${EASTMONEY_CLIST_URL}?${params.toString()}`, {
      headers: { Referer: 'https://quote.eastmoney.com/' },
      timeoutMs: 12000,
      retries: 2,
      cacheTtlMs: 30 * 60 * 1000,
    });

    if (res.status !== 200) {
      throw new Error(`EastMoney clist HTTP ${res.status} on page ${pn}`);
    }

    const payload = res.json<{
      data?: {
        total?: number;
        diff?: Array<{
          f12?: string;
          f13?: number;
          f14?: string;
          f2?: number | string;
          f18?: number | string;
          f20?: number | string;
          f21?: number | string;
          f100?: string;
        }>;
      };
    }>();

    const total = payload?.data?.total || 0;
    totalPages = Math.max(1, Math.ceil(total / pageSize));
    const diff = payload?.data?.diff || [];
    if (diff.length === 0) break;

    for (const item of diff) {
      const symbol = String(item.f12 || '').trim();
      if (!/^\d{6}$/.test(symbol) || seen.has(symbol)) continue;
      seen.add(symbol);

      const exch =
        item.f13 === 1
          ? 'SH'
          : symbol.startsWith('8') || symbol.startsWith('4') || symbol.startsWith('9')
          ? 'BJ'
          : 'SZ';
      const price = toFiniteNumber(item.f2);
      const prevClose = toFiniteNumber(item.f18);
      const marketCap = toFiniteNumber(item.f20);
      const floatMarketCap = toFiniteNumber(item.f21);
      const industry = item.f100 && item.f100 !== '-' ? item.f100 : null;

      stocks.push({
        market: 'CN',
        symbol,
        secucode: `${symbol}.${exch}`,
        name: String(item.f14 || symbol).trim(),
        industry,
        priceCurrency: 'CNY',
        latestPrice: price && price > 0 ? price : null,
        prevClose: prevClose && prevClose > 0 ? prevClose : null,
        totalShares: marketCap && price && price > 0 ? marketCap / price : null,
        marketCap: marketCap && marketCap > 0 ? marketCap : null,
        floatMarketCap: floatMarketCap && floatMarketCap > 0 ? floatMarketCap : null,
        priceDate,
        updatedAt: now,
      });
    }

    if (pn % 10 === 0 || pn === totalPages) {
      onProgress?.(`正在同步全 A 标的目录：${stocks.length}/${total}`);
    }
    pn++;
    if (pn <= totalPages) {
      await sleep(100);
    }
  }

  return stocks;
}

/**
 * Live search suggest via EastMoney (supports A-share / HK / US by code, name, or pinyin).
 * Used as a lightweight fallback in /api/stocks/search so any A-share (including newly listed or ST stocks)
 * is immediately discoverable.
 */
function eastMoneySecid(market: Market, symbol: string, secucode?: string | null): string | null {
  if (market === 'HK') return `116.${symbol.padStart(5, '0')}`;
  if (market !== 'CN') return null;
  const digits = symbol.replace(/\D/g, '');
  const sec = (secucode || '').toUpperCase();
  if (sec.endsWith('.SH')) return `1.${digits}`;
  if (sec.endsWith('.SZ') || sec.endsWith('.BJ')) return `0.${digits}`;
  if (/^(92|8|4)/.test(digits)) return `0.${digits}`; // 北交所
  if (/^(6|9)/.test(digits)) return `1.${digits}`; // 沪市（含 900 B 股）
  return `0.${digits}`; // 深市
}

/**
 * Fetch a stock's listing date (YYYY-MM-DD) from the EastMoney quote snapshot (f189).
 * Returns null when unavailable (network error / unknown code), so callers can skip filtering.
 */
export async function fetchEastMoneyListingDate(
  market: Market,
  symbol: string,
  secucode?: string | null
): Promise<string | null> {
  const secid = eastMoneySecid(market, symbol, secucode);
  if (!secid) return null;
  try {
    const params = new URLSearchParams({ secid, fields: 'f57,f58,f189' });
    const res = await httpRequest(`${EASTMONEY_QUOTE_URL}?${params.toString()}`, {
      headers: { Referer: 'https://quote.eastmoney.com/' },
      timeoutMs: 8000,
      retries: 1,
      cacheTtlMs: 6 * 60 * 60 * 1000,
    });
    const payload = res.json<{ data?: { f189?: number | string | null } | null }>();
    const raw = payload?.data?.f189;
    const s = raw != null ? String(raw).trim() : '';
    if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    return null;
  } catch {
    return null;
  }
}

export async function searchEastMoneySuggest(
  query: string,
  marketFilter?: Market
): Promise<StockRecord[]> {
  const q = query.trim();
  if (!q) return [];
  const now = new Date().toISOString();

  try {
    const params = new URLSearchParams({
      input: q,
      type: '14',
      token: 'D43BF722C8E33BDC906FB84D85E326E8',
      count: '15',
    });
    const res = await httpRequest(`${EASTMONEY_SUGGEST_URL}?${params.toString()}`, {
      headers: { Referer: 'https://quote.eastmoney.com/' },
      timeoutMs: 6000,
      retries: 1,
      cacheTtlMs: 10 * 60 * 1000,
    });
    if (res.status !== 200) return [];
    const payload = res.json<{
      QuotationCodeTable?: {
        Data?: Array<{
          Code?: string;
          Name?: string;
          JYS?: string;
          MktNum?: string;
          Classify?: string;
        }>;
      };
    }>();

    const list = payload?.QuotationCodeTable?.Data || [];
    const out: StockRecord[] = [];
    for (const item of list) {
      const code = String(item.Code || '').trim();
      const name = String(item.Name || '').trim();
      if (!code || !name) continue;

      let market: Market | null = null;
      let symbol = code;
      let secucode: string | null = null;
      let priceCurrency = 'CNY';

      if (item.Classify === 'AStock' && /^\d{6}$/.test(code)) {
        market = 'CN';
        const suffix =
          item.MktNum === '1'
            ? 'SH'
            : code.startsWith('8') || code.startsWith('4') || code.startsWith('9')
            ? 'BJ'
            : 'SZ';
        secucode = `${code}.${suffix}`;
        priceCurrency = 'CNY';
      } else if (item.Classify === 'HK' && /^\d{1,5}$/.test(code)) {
        market = 'HK';
        symbol = code.padStart(5, '0');
        secucode = `${symbol}.HK`;
        priceCurrency = 'HKD';
      } else if (item.Classify === 'UsStock' && /^[A-Z0-9.-]+$/i.test(code)) {
        market = 'US';
        symbol = code.toUpperCase();
        secucode = `${symbol}.US`;
        priceCurrency = 'USD';
      }

      if (!market) continue;
      if (marketFilter && market !== marketFilter) continue;

      out.push({
        market,
        symbol,
        secucode,
        name,
        priceCurrency,
        updatedAt: now,
        hasConsensus: false,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function cleanHkBrokerName(raw: string): string {
  return raw
    .replace(/股份有限公司$/g, '')
    .replace(/有限责任公司$/g, '')
    .replace(/有限公司$/g, '')
    .trim();
}

function ratingTier(label: string | null | undefined): number {
  const s = (label || '').trim();
  if (!s) return 0;
  if (/强烈推荐|强推|首选|买入|跑赢|优于|推荐/.test(s)) return 4;
  if (/增持|审慎|收集|看好|跑赢/.test(s)) return 3;
  if (/中性|持有|同步|观望/.test(s)) return 2;
  if (/减持|卖出|跑输|逊于|回避/.test(s)) return 1;
  return 0;
}

function inferHkRatingChange(curr: string | null | undefined, prev: string | null | undefined): RatingChangeType {
  const c = (curr || '').trim();
  const p = (prev || '').trim();
  if (!c) return 'unknown';
  if (!p) return 'initiate';
  if (c === p) return 'maintain';
  const tc = ratingTier(c);
  const tp = ratingTier(p);
  if (tc > 0 && tp > 0) {
    if (tc > tp) return 'upgrade';
    if (tc < tp) return 'downgrade';
  }
  return 'maintain';
}

export function parseEastMoneyHkOrgRatingRows(
  rows: EastMoneyHkOrgRatingRow[],
  fallbackSymbol: string
): BrokerEventRecord[] {
  const now = new Date().toISOString();
  const normFallback = fallbackSymbol.trim().replace(/^0+/, '').padStart(5, '0');
  const events: BrokerEventRecord[] = [];

  for (const row of rows) {
    const rawCode = String(row.SECURITY_CODE || normFallback).trim();
    const symbol = rawCode.replace(/^0+/, '').padStart(5, '0');
    const orgRaw = String(row.ORG_NAME || '').trim();
    const pubRaw = String(row.PUBLISH_DATE || '').slice(0, 10);
    if (!symbol || !orgRaw || !/^\d{4}-\d{2}-\d{2}$/.test(pubRaw)) continue;

    const brokerName = cleanHkBrokerName(orgRaw) || orgRaw;
    const orgCode = String(row.ORG_CODE || brokerName).trim();
    const rating = row.RATING_NAME ? String(row.RATING_NAME).trim() : null;
    const preRating = row.PRE_RATING_NAME ? String(row.PRE_RATING_NAME).trim() : null;
    const targetPrice = toFiniteNumber(row.TARGET_PRICE);
    const ratingChange = inferHkRatingChange(rating, preRating);
    const titleParts = [`${brokerName} 港股机构评级：${rating || '覆盖跟踪'}`];
    if (targetPrice != null && targetPrice > 0) {
      titleParts.push(`目标价 ${targetPrice.toFixed(2)} 港元`);
    }

    events.push({
      eventUid: `emhk:${symbol}:${orgCode}:${pubRaw}`,
      market: 'HK',
      symbol,
      stockName: row.SECURITY_NAME_ABBR ? String(row.SECURITY_NAME_ABBR).trim() : symbol,
      brokerName,
      publishDate: pubRaw,
      title: titleParts.join(' · '),
      rating,
      ratingChange,
      fiscalYear: null,
      epsForecast: null,
      netProfit: null,
      targetPrice: targetPrice != null && targetPrice > 0 ? targetPrice : null,
      currency: 'HKD',
      reportUrl: `https://emweb.securities.eastmoney.com/PC_HKF10/pages/home/index.html?code=${encodeURIComponent(symbol)}`,
      pdfUrl: null,
      source: 'eastmoney_hk_rating',
      createdAt: now,
    });
  }

  return events;
}

/**
 * Fetch mainland & Chinese-broker coverage records for a HK stock via EastMoney HK F10
 * (RPT_HKPCF10_INFO_ORGRATING), complementing foreign/HK brokers from etnet.
 */
export async function fetchEastMoneyHkOrgRatings(
  symbol: string,
  pageSize = 200
): Promise<BrokerEventRecord[]> {
  const norm = symbol.trim().replace(/^0+/, '').padStart(5, '0');
  const size = Math.max(1, Math.min(500, Math.round(pageSize)));
  const allRows: EastMoneyHkOrgRatingRow[] = [];
  const maxPages = 10;

  for (let page = 1; page <= maxPages; page++) {
    const params = new URLSearchParams({
      reportName: 'RPT_HKPCF10_INFO_ORGRATING',
      columns: 'ALL',
      filter: `(SECUCODE="${norm}.HK")`,
      sortColumns: 'PUBLISH_DATE',
      sortTypes: '-1',
      pageNumber: String(page),
      pageSize: String(size),
      source: 'F10',
      client: 'PC',
    });

    const res = await httpRequest(`${EASTMONEY_HK_F10_URL}?${params.toString()}`, {
      headers: { Referer: 'https://emweb.securities.eastmoney.com/' },
      timeoutMs: 12000,
      retries: 2,
      cacheTtlMs: 30 * 60 * 1000,
    });

    if (res.status !== 200) {
      throw new Error(`EastMoney HK F10 org rating HTTP ${res.status} for ${norm}`);
    }

    const payload = res.json<{
      result?: { data?: EastMoneyHkOrgRatingRow[]; count?: number; pages?: number };
    }>();
    const rows = payload?.result?.data || [];
    allRows.push(...rows);
    const total = toFiniteNumber(payload?.result?.count);
    if (rows.length === 0 || rows.length < size) break;
    if (total != null && allRows.length >= total) break;
    await sleep(120);
  }

  return parseEastMoneyHkOrgRatingRows(allRows, norm);
}

function rowToAnalystSummary(row: EastMoneyAnalystRankRow): AnalystSummary | null {
  const code = String(row.ANALYST_CODE || '').trim();
  const name = String(row.ANALYST_NAME || '').trim();
  if (!code || !name) return null;
  const stockCodeRaw = String(row.SECURITY_CODE || '').trim();
  return {
    code,
    name,
    orgName: String(row.ORG_NAME || '').trim() || '未知机构',
    industryName: row.INDUSTRY_NAME ? String(row.INDUSTRY_NAME).trim() : null,
    latestYear: row.YEAR != null ? String(row.YEAR).trim() : null,
    indexValue: toFiniteNumber(row.INDEX_VALUE),
    yearYield: toFiniteNumber(row.YEAR_YIELD),
    yield3m: toFiniteNumber(row.YIELD_3),
    yield6m: toFiniteNumber(row.YIELD_6),
    yield12m: toFiniteNumber(row.YIELD_12),
    stockCount: toFiniteNumber(row.SECURITY_COUNT),
    newestStockCode: /^\d{6}$/.test(stockCodeRaw) ? stockCodeRaw : null,
    newestStockName: row.SECURITY_NAME_ABBR ? String(row.SECURITY_NAME_ABBR).trim() : null,
    newestStockRating: row.NEWEST_STOCK_RATING ? String(row.NEWEST_STOCK_RATING).trim() : null,
  };
}

export function parseEastMoneyAnalystRows(
  rows: EastMoneyAnalystRankRow[]
): { profile: AnalystSummary; history: AnalystHistoryRow[] } | null {
  if (!rows || rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) =>
    String(b.TRADE_DATE || b.YEAR || '').localeCompare(String(a.TRADE_DATE || a.YEAR || ''))
  );
  const profile = rowToAnalystSummary(sorted[0]);
  if (!profile) return null;

  const byYear = new Map<string, AnalystHistoryRow>();
  for (const r of sorted) {
    const yr = String(r.YEAR || String(r.TRADE_DATE || '').slice(0, 4)).trim();
    if (!yr || byYear.has(yr)) continue;
    const stockCodeRaw = String(r.SECURITY_CODE || '').trim();
    byYear.set(yr, {
      year: yr,
      tradeDate: String(r.TRADE_DATE || '').slice(0, 10),
      orgName: String(r.ORG_NAME || '').trim() || '未知机构',
      industryName: r.INDUSTRY_NAME ? String(r.INDUSTRY_NAME).trim() : null,
      indexValue: toFiniteNumber(r.INDEX_VALUE),
      yearYield: toFiniteNumber(r.YEAR_YIELD),
      yield3m: toFiniteNumber(r.YIELD_3),
      yield6m: toFiniteNumber(r.YIELD_6),
      yield12m: toFiniteNumber(r.YIELD_12),
      stockCount: toFiniteNumber(r.SECURITY_COUNT),
      newestStockCode: /^\d{6}$/.test(stockCodeRaw) ? stockCodeRaw : null,
      newestStockName: r.SECURITY_NAME_ABBR ? String(r.SECURITY_NAME_ABBR).trim() : null,
    });
  }

  const history = Array.from(byYear.values()).sort((a, b) => b.year.localeCompare(a.year));
  return { profile, history };
}

export async function fetchEastMoneyAnalystProfile(
  analystCode: string
): Promise<{ profile: AnalystSummary; history: AnalystHistoryRow[] } | null> {
  const cleanCode = analystCode.replace(/[^0-9A-Za-z]/g, '').trim();
  if (!cleanCode) return null;

  const params = new URLSearchParams({
    reportName: 'RPT_ANALYST_INDEX_RANK',
    columns: 'ALL',
    filter: `(ANALYST_CODE="${cleanCode}")`,
    sortColumns: 'TRADE_DATE',
    sortTypes: '-1',
    pageNumber: '1',
    pageSize: '15',
    source: 'WEB',
    client: 'WEB',
  });

  const res = await httpRequest(`${EASTMONEY_CONSENSUS_URL}?${params.toString()}`, {
    headers: { Referer: 'https://data.eastmoney.com/' },
    timeoutMs: 12000,
    retries: 2,
    cacheTtlMs: 30 * 60 * 1000,
  });

  if (res.status !== 200) {
    throw new Error(`EastMoney analyst profile HTTP ${res.status} for ${cleanCode}`);
  }

  const payload = res.json<{ result?: { data?: EastMoneyAnalystRankRow[] } }>();
  return parseEastMoneyAnalystRows(payload?.result?.data || []);
}

export async function searchEastMoneyAnalysts(keyword: string): Promise<AnalystSummary[]> {
  const clean = keyword.replace(/["'%;()]/g, '').trim();
  if (!clean) return [];

  const params = new URLSearchParams({
    reportName: 'RPT_ANALYST_INDEX_RANK',
    columns:
      'ANALYST_CODE,ANALYST_NAME,TRADE_DATE,YEAR,ORG_NAME,INDUSTRY_NAME,INDEX_VALUE,YEAR_YIELD,YIELD_3,YIELD_6,YIELD_12,SECURITY_COUNT,SECURITY_CODE,SECURITY_NAME_ABBR,NEWEST_STOCK_RATING',
    filter: `(ANALYST_NAME like "%${clean}%")`,
    sortColumns: 'TRADE_DATE',
    sortTypes: '-1',
    pageNumber: '1',
    pageSize: '80',
    source: 'WEB',
    client: 'WEB',
  });

  const res = await httpRequest(`${EASTMONEY_CONSENSUS_URL}?${params.toString()}`, {
    headers: { Referer: 'https://data.eastmoney.com/' },
    timeoutMs: 12000,
    retries: 2,
    cacheTtlMs: 10 * 60 * 1000,
  });

  if (res.status !== 200) return [];
  const payload = res.json<{ result?: { data?: EastMoneyAnalystRankRow[] } }>();
  const rows = payload?.result?.data || [];

  const bestByCode = new Map<string, AnalystSummary>();
  for (const r of rows) {
    const item = rowToAnalystSummary(r);
    if (!item) continue;
    if (!bestByCode.has(item.code)) {
      bestByCode.set(item.code, item);
    }
  }

  return Array.from(bestByCode.values())
    .sort((a, b) => {
      const aExact = a.name === clean ? 1 : 0;
      const bExact = b.name === clean ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      const yrCmp = (b.latestYear || '').localeCompare(a.latestYear || '');
      if (yrCmp !== 0) return yrCmp;
      return (b.indexValue ?? 0) - (a.indexValue ?? 0);
    })
    .slice(0, 20);
}
