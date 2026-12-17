/**
 * Unified financial statements service (A-share EastMoney F10 + HK official
 * HKEXnews PDF parsing). Fetches on demand, caches parsed statements in SQLite
 * and derives single-period figures for income / cash flow statements.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Market } from '../../shared/types.js';
import {
  PERIOD_TYPE_LABELS,
  type FinancialPeriod,
  type FinancialPeriodType,
  type AdjustedNetProfitBlock,
  type FinancialStatementPayload,
  type FinancialStatementRow,
  type StatementType,
  type StatementView,
} from '../../shared/financials.js';
import {
  getCachedFinancialReport,
  listCachedFinancialReports,
  saveFinancialReport,
  type StoredFinancialReport,
  type StoredFinancialReportWithRows,
  type StoredFinancialRow,
} from '../db/repositories.js';
import { downloadHkexPdf, findHkexFiling, normalizeHkCode } from '../adapters/hkexnews.js';
import { parseHkFinancialPdf } from './financialsPdf.js';
import {
  fetchF10Statement,
  findCnAnnouncement,
  listF10Reports,
  type F10ReportMeta,
} from './financialsF10.js';
import { httpRequest } from '../http/client.js';

const HK_F10_URL = 'https://datacenter.eastmoney.com/securities/api/data/v1/get';

/**
 * Bump when the PDF parser / F10 mapping changes so stale cached reports are
 * re-fetched instead of being served with an old (possibly wrong) structure.
 */
export const FINANCIAL_PARSER_VERSION = 4;

export class FinancialsError extends Error {
  constructor(
    message: string,
    public readonly announcementUrl?: string | null,
    public readonly announcementTitle?: string | null
  ) {
    super(message);
    this.name = 'FinancialsError';
  }
}

const PERIOD_ORDER: Record<FinancialPeriodType, number> = {
  q1: 1,
  interim: 2,
  q3: 3,
  annual: 4,
  other: 0,
};

function normalizePeriodType(raw: string): FinancialPeriodType {
  const t = (raw || '').trim();
  if (t.includes('一季')) return 'q1';
  if (t.includes('半年') || t === '中报' || t.includes('中期')) return 'interim';
  if (t.includes('三季')) return 'q3';
  if (t.includes('年报') || t.includes('年度')) return 'annual';
  return 'other';
}

function periodLabel(year: number, type: FinancialPeriodType): string {
  return `${year}${PERIOD_TYPE_LABELS[type]}`;
}

function currencyFromCnLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  if (/人民币|人民幣|CNY|RMB/i.test(t)) return 'CNY';
  if (/港元|港幣|HKD/i.test(t)) return 'HKD';
  if (/美元|美金|USD/i.test(t)) return 'USD';
  return t;
}

function hkFiscalYear(periodEnd: string): number {
  return Number(periodEnd.slice(0, 4));
}

/** Keep report periods ending on/after the listing date; unknown listing date keeps all. */
export function filterPeriodsByListingDate(
  periods: FinancialPeriod[],
  listingDate: string | null
): FinancialPeriod[] {
  if (!listingDate || !/^\d{4}-\d{2}-\d{2}$/.test(listingDate)) return periods;
  return periods.filter((p) => p.periodEnd >= listingDate);
}

/** List available report periods for a stock (CN: F10, HK: EastMoney HK F10 period list). */
export async function listFinancialPeriods(
  db: DatabaseSync,
  market: Market,
  symbol: string
): Promise<FinancialPeriod[]> {
  const cached = listCachedFinancialReports(db, market, symbol);
  const cachedMap = new Map(cached.map((c) => [`${c.periodEnd}#${c.periodType}`, c]));
  const out: FinancialPeriod[] = [];

  if (market === 'CN') {
    const reports = await listF10Reports(symbol);
    for (const r of reports) {
      const c = cachedMap.get(`${r.periodEnd}#${r.periodType}`);
      out.push({
        periodEnd: r.periodEnd,
        periodType: r.periodType,
        periodLabel: r.periodLabel,
        fiscalYear: r.fiscalYear,
        currency: c?.currency || r.currency,
        unitLabel: c?.unitLabel || '元',
        announcementTitle: c?.announcementTitle || null,
        announcementUrl: c?.announcementUrl || null,
        pdfUrl: c?.pdfUrl || null,
        cached: Boolean(c),
        source: 'eastmoney_f10',
      });
    }
    return out;
  }

  if (market === 'HK') {
    const sec = `${normalizeHkCode(symbol)}.HK`;
    const params = new URLSearchParams({
      reportName: 'RPT_HKF10_FN_INCOME',
      columns: 'REPORT_DATE,REPORT_TYPE,CURRENCY',
      filter: `(SECUCODE="${sec}")`,
      sortColumns: 'REPORT_DATE',
      sortTypes: '-1',
      pageNumber: '1',
      pageSize: '400',
      source: 'F10',
      client: 'PC',
    });
    const res = await httpRequest(`${HK_F10_URL}?${params.toString()}`, {
      headers: { Referer: 'https://emweb.securities.eastmoney.com/' },
      timeoutMs: 15000,
      retries: 1,
      cacheTtlMs: 30 * 60 * 1000,
    });
    const payload = res.json<{
      result?: {
        data?: Array<{ REPORT_DATE?: string; REPORT_TYPE?: string; CURRENCY?: string | null }>;
      };
    }>();
    const seen = new Set<string>();
    for (const row of payload?.result?.data || []) {
      const periodEnd = (row.REPORT_DATE || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) continue;
      const type = normalizePeriodType(row.REPORT_TYPE || '');
      const key = `${periodEnd}#${type}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const c = cachedMap.get(key);
      const year = hkFiscalYear(periodEnd);
      out.push({
        periodEnd,
        periodType: type,
        periodLabel: periodLabel(year, type),
        fiscalYear: year,
        currency: c?.currency || currencyFromCnLabel(row.CURRENCY),
        unitLabel: c?.unitLabel || null,
        announcementTitle: c?.announcementTitle || null,
        announcementUrl: c?.announcementUrl || null,
        pdfUrl: c?.pdfUrl || null,
        cached: Boolean(c),
        source: 'hkexnews_pdf',
      });
    }
    return out;
  }

  // US: cached only for now (not part of this release)
  return cached.map((c) => ({
    periodEnd: c.periodEnd,
    periodType: normalizePeriodType(c.periodType),
    periodLabel: c.periodLabel,
    fiscalYear: Number(c.periodEnd.slice(0, 4)),
    currency: c.currency,
    unitLabel: c.unitLabel,
    announcementTitle: c.announcementTitle,
    announcementUrl: c.announcementUrl,
    pdfUrl: c.pdfUrl,
    cached: true,
    source: c.source,
  }));
}

function toRows(
  report: StoredFinancialReportWithRows,
  statement: StatementType | 'adjusted'
): FinancialStatementRow[] {
  return report.rows
    .filter((r) => r.statement === statement)
    .sort((a, b) => a.rowOrder - b.rowOrder)
    .map((r) => ({
      label: r.label,
      noteRef: r.noteRef,
      current: r.current,
      prior: r.prior,
      indent: r.indent,
      kind: (r.rowKind as FinancialStatementRow['kind']) || 'item',
    }));
}

function toStoredRows(
  statement: StatementType | 'adjusted',
  rows: FinancialStatementRow[]
): StoredFinancialRow[] {
  return rows.map((r, idx) => ({
    statement,
    rowOrder: idx,
    rowKind: r.kind,
    indent: r.indent,
    label: r.label,
    noteRef: r.noteRef,
    current: r.current,
    prior: r.prior,
  }));
}

function hkDateFromAnnouncement(dateTime: string): string | null {
  const m = dateTime.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

async function fetchCnReport(
  symbol: string,
  meta: F10ReportMeta
): Promise<{ report: StoredFinancialReport; rows: StoredFinancialRow[] }> {
  const [income, balance, cashflow] = await Promise.all([
    fetchF10Statement(symbol, meta, 'income'),
    fetchF10Statement(symbol, meta, 'balance'),
    fetchF10Statement(symbol, meta, 'cashflow'),
  ]);
  let ann: Awaited<ReturnType<typeof findCnAnnouncement>> = null;
  try {
    ann = await findCnAnnouncement(symbol, meta.periodEnd, meta.periodType);
  } catch {
    // announcement link is best-effort
  }
  const rows: StoredFinancialRow[] = [
    ...toStoredRows('income', income.rows),
    ...toStoredRows('balance', balance.rows),
    ...toStoredRows('cashflow', cashflow.rows),
  ];
  const report: StoredFinancialReport = {
    market: 'CN',
    symbol,
    fiscalYear: meta.fiscalYear,
    periodEnd: meta.periodEnd,
    periodType: meta.periodType,
    periodLabel: meta.periodLabel,
    currency: income.currency || meta.currency || 'CNY',
    unitLabel: '元',
    unitScale: 1,
    currentLabel: `${meta.fiscalYear}年`,
    priorLabel: `${meta.fiscalYear - 1}年`,
    announcementTitle: ann?.title || null,
    // Prefer the announcement detail page (renders reliably in browsers);
    // the direct PDF link is kept as a fallback.
    announcementUrl: ann?.url || ann?.pdfUrl || null,
    pdfUrl: ann?.pdfUrl || null,
    publishedAt: ann?.noticeDate || meta.noticeDate || null,
    source: 'eastmoney_f10',
    parserVersion: FINANCIAL_PARSER_VERSION,
    fetchedAt: new Date().toISOString(),
  };
  return { report, rows };
}

async function fetchHkFromFiling(
  symbol: string,
  periodEnd: string,
  periodType: FinancialPeriodType,
  periodLabelText: string,
  filing: Awaited<ReturnType<typeof findHkexFiling>>
): Promise<{ report: StoredFinancialReport; rows: StoredFinancialRow[] }> {
  if (!filing) {
    throw new FinancialsError(`未在港交所披露易找到 ${symbol} ${periodEnd} 对应的公告 PDF`);
  }
  let pdf: Uint8Array;
  try {
    pdf = await downloadHkexPdf(filing.url);
  } catch (err) {
    throw new FinancialsError(
      `下载公告 PDF 失败：${err instanceof Error ? err.message : String(err)}`,
      filing.url,
      filing.title
    );
  }
  let parsed: Awaited<ReturnType<typeof parseHkFinancialPdf>>;
  try {
    parsed = await parseHkFinancialPdf(pdf);
  } catch (err) {
    throw new FinancialsError(
      `公告 PDF 自动解析失败：${err instanceof Error ? err.message : String(err)}`,
      filing.url,
      filing.title
    );
  }
  const rows: StoredFinancialRow[] = [
    ...toStoredRows('income', parsed.statements.income),
    ...toStoredRows('balance', parsed.statements.balance),
    ...toStoredRows('cashflow', parsed.statements.cashflow),
    ...toStoredRows('adjusted', parsed.adjusted),
  ];
  const year = hkFiscalYear(periodEnd);
  const report: StoredFinancialReport = {
    market: 'HK',
    symbol: normalizeHkCode(symbol),
    fiscalYear: year,
    periodEnd,
    periodType,
    periodLabel: periodLabelText || periodLabel(year, periodType),
    currency: parsed.currency,
    unitLabel: parsed.unitLabel,
    unitScale: parsed.unitScale || 1,
    currentLabel: parsed.currentLabel,
    priorLabel: parsed.priorLabel,
    announcementTitle: filing.title,
    announcementUrl: filing.url,
    pdfUrl: filing.url,
    publishedAt: hkDateFromAnnouncement(filing.dateTime),
    source: 'hkexnews_pdf',
    parserVersion: FINANCIAL_PARSER_VERSION,
    fetchedAt: new Date().toISOString(),
  };
  return { report, rows };
}

async function fetchHkReport(
  symbol: string,
  periodEnd: string,
  periodType: FinancialPeriodType,
  periodLabelText: string
): Promise<{ report: StoredFinancialReport; rows: StoredFinancialRow[] }> {
  const filing = await findHkexFiling(symbol, periodEnd, periodType);
  if (!filing) {
    throw new FinancialsError(`未在港交所披露易找到 ${symbol} ${periodEnd} 对应的公告 PDF`);
  }
  try {
    return await fetchHkFromFiling(symbol, periodEnd, periodType, periodLabelText, filing);
  } catch (zhErr) {
    // Some Chinese filings embed custom-encoded fonts whose glyphs extract as gibberish
    // (e.g. Xiaomi's interim report); fall back to the official English filing when available.
    let enFiling: Awaited<ReturnType<typeof findHkexFiling>> = null;
    try {
      enFiling = await findHkexFiling(symbol, periodEnd, periodType, 'EN');
    } catch {
      // ignore
    }
    if (!enFiling || enFiling.url === filing.url) throw zhErr;
    try {
      return await fetchHkFromFiling(symbol, periodEnd, periodType, periodLabelText, enFiling);
    } catch (enErr) {
      if (zhErr instanceof FinancialsError) {
        throw new FinancialsError(
          `${zhErr.message}（英文版亦解析失败：${enErr instanceof Error ? enErr.message : String(enErr)}）`,
          zhErr.announcementUrl,
          zhErr.announcementTitle
        );
      }
      throw zhErr;
    }
  }
}

const inflight = new Map<string, Promise<StoredFinancialReportWithRows>>();

async function ensureReportCached(
  db: DatabaseSync,
  market: Market,
  symbol: string,
  periodEnd: string,
  periodType: FinancialPeriodType
): Promise<StoredFinancialReportWithRows> {
  const normSymbol = market === 'HK' ? normalizeHkCode(symbol) : symbol;
  const existing = getCachedFinancialReport(db, market, normSymbol, periodEnd, periodType);
  if (existing && (existing.parserVersion ?? 0) >= FINANCIAL_PARSER_VERSION) return existing;
  const key = `${market}:${normSymbol}:${periodEnd}:${periodType}`;
  const pending = inflight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<StoredFinancialReportWithRows> => {
    let built: { report: StoredFinancialReport; rows: StoredFinancialRow[] };
    if (market === 'CN') {
      const reports = await listF10Reports(normSymbol);
      const meta = reports.find(
        (r) => r.periodEnd === periodEnd && r.periodType === periodType
      );
      if (!meta) {
        throw new FinancialsError(`东财 F10 未找到 ${normSymbol} ${periodEnd} 的报告期`);
      }
      built = await fetchCnReport(normSymbol, meta);
    } else if (market === 'HK') {
      built = await fetchHkReport(normSymbol, periodEnd, periodType, periodLabel(hkFiscalYear(periodEnd), periodType));
    } else {
      throw new FinancialsError('目前仅支持 A 股与港股的财务报表');
    }
    saveFinancialReport(db, built.report, built.rows);
    const saved = getCachedFinancialReport(db, market, normSymbol, periodEnd, periodType);
    if (!saved) throw new FinancialsError('财务报表缓存写入失败');
    return saved;
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

function normalizeLabel(label: string): string {
  return label.replace(/\s+/g, '').replace(/[（(]/g, '(').replace(/[）)]/g, ')');
}

function findPreviousPeriod(
  periods: FinancialPeriod[],
  period: FinancialPeriod
): FinancialPeriod | null {
  const order = PERIOD_ORDER[period.periodType];
  if (order <= 1) return null;
  const candidates = periods
    .filter(
      (p) =>
        p.fiscalYear === period.fiscalYear &&
        p.periodEnd < period.periodEnd &&
        PERIOD_ORDER[p.periodType] > 0 &&
        PERIOD_ORDER[p.periodType] < order
    )
    .sort((a, b) => PERIOD_ORDER[b.periodType] - PERIOD_ORDER[a.periodType]);
  return candidates[0] || null;
}

const PER_SHARE_RE = /每股|per share|earnings per share|\bEPS\b/i;
const COUNT_RE = /股份數目|股份数目|股數|股数|已發行股本|已发行股本|shares outstanding|number of shares/i;

/**
 * Convert statement values from the announcement's reported unit (e.g. 千美元 /
 * 人民幣百萬元) into base currency units so the UI can apply the same
 * 亿 / 万 formatting rule used for consensus data. Per-share and share-count
 * lines are left untouched and flagged for the renderer.
 */
export function scaleRowsForDisplay(
  rows: FinancialStatementRow[],
  unitScale: number
): FinancialStatementRow[] {
  const scale = Number.isFinite(unitScale) && unitScale > 0 ? unitScale : 1;
  let inPerShare = false;
  return rows.map((r) => {
    if (r.kind === 'heading') {
      inPerShare = PER_SHARE_RE.test(r.label);
      return r;
    }
    const isPerShare = inPerShare || PER_SHARE_RE.test(r.label);
    const isCount = !isPerShare && COUNT_RE.test(r.label);
    if (isPerShare || isCount) {
      return { ...r, isPerShare, isCount };
    }
    const mul = (v: number | null): number | null =>
      v == null ? null : Number((v * scale).toFixed(6));
    return { ...r, current: mul(r.current), prior: mul(r.prior), isPerShare: false, isCount: false };
  });
}

export interface SingleDeriveResult {
  rows: FinancialStatementRow[];
  missing: number;
}

/**
 * Pure single-period derivation: single = current cumulative − previous
 * cumulative for the same line item (matched by label + occurrence index).
 * Lines missing from the previous filing are never fabricated (stay null).
 */
export function subtractCumulativeRows(
  currentRows: FinancialStatementRow[],
  prevRows: FinancialStatementRow[]
): SingleDeriveResult {
  const prevMap = new Map<string, FinancialStatementRow>();
  const prevCounts = new Map<string, number>();
  for (const r of prevRows) {
    const base = normalizeLabel(r.label);
    const idx = prevCounts.get(base) || 0;
    prevCounts.set(base, idx + 1);
    prevMap.set(`${base}#${idx}`, r);
  }
  const curCounts = new Map<string, number>();
  let missing = 0;
  const rows = currentRows.map((r) => {
    if (r.kind === 'heading') return { ...r, current: null, prior: null };
    const base = normalizeLabel(r.label);
    const idx = curCounts.get(base) || 0;
    curCounts.set(base, idx + 1);
    const prev = prevMap.get(`${base}#${idx}`);
    if (!prev) {
      if (r.current != null || r.prior != null) missing++;
      return { ...r, current: null, prior: null };
    }
    const singleCur =
      r.current != null && prev.current != null
        ? Number((r.current - prev.current).toFixed(6))
        : null;
    const singlePrior =
      r.prior != null && prev.prior != null
        ? Number((r.prior - prev.prior).toFixed(6))
        : null;
    return { ...r, current: singleCur, prior: singlePrior };
  });
  return { rows, missing };
}

async function deriveSinglePeriod(
  db: DatabaseSync,
  market: Market,
  symbol: string,
  period: FinancialPeriod,
  statement: StatementType,
  currentReport: StoredFinancialReportWithRows,
  periods: FinancialPeriod[]
): Promise<{ rows: FinancialStatementRow[]; note: string }> {
  const currentRows = toRows(currentReport, statement);
  const prevPeriod = findPreviousPeriod(periods, period);
  if (!prevPeriod) {
    return {
      rows: currentRows,
      note: '本期为财年首个报告期，单期数值等于本期累计数值。',
    };
  }
  let prevReport: StoredFinancialReportWithRows;
  try {
    prevReport = await ensureReportCached(
      db,
      market,
      symbol,
      prevPeriod.periodEnd,
      prevPeriod.periodType
    );
  } catch (err) {
    throw new FinancialsError(
      `无法推算单期：缺少上一期（${prevPeriod.periodLabel}）累计数据（${
        err instanceof Error ? err.message : String(err)
      }）`,
      currentReport.announcementUrl,
      currentReport.announcementTitle
    );
  }
  const prevRows = toRows(prevReport, statement);
  if (prevRows.length === 0) {
    throw new FinancialsError(
      `无法推算单期：上一期（${prevPeriod.periodLabel}）未解析出对应报表`,
      currentReport.announcementUrl,
      currentReport.announcementTitle
    );
  }
  const { rows: derived, missing } = subtractCumulativeRows(currentRows, prevRows);
  return {
    rows: derived,
    note:
      `单期数值 = 本期累计 − 上一期累计（${period.periodLabel} − ${prevPeriod.periodLabel}）；上期同列按同样方法推算。` +
      (missing > 0 ? `其中 ${missing} 个科目在上一期公告中未披露，单期数值显示 —（不做推算）。` : ''),
  };
}

const ADJUSTED_TOTAL_RE =
  /(?:经调整|非国际财务报告准则|非公认会计准则|Non-IFRS|adjusted)[^\n]{0,24}(?:净利润|净亏损|盈利|亏损|溢利|profit|loss)/i;

async function buildAdjustedBlock(
  db: DatabaseSync,
  market: Market,
  symbol: string,
  report: StoredFinancialReportWithRows,
  periodEnd: string,
  periodType: FinancialPeriodType,
  view: StatementView
): Promise<AdjustedNetProfitBlock> {
  const baseRows = toRows(report, 'adjusted');
  if (baseRows.length === 0) {
    return {
      rows: [],
      found: false,
      note:
        market === 'HK'
          ? '该期公告未披露经调整净利润（或未识别到调节表），请查看公告原文。'
          : 'A 股财报通常不披露「经调整净利润」口径。',
    };
  }
  let rows = baseRows;
  let note: string | undefined;
  if (view === 'single') {
    const periods = await listFinancialPeriods(db, market, symbol).catch(() => [] as FinancialPeriod[]);
    const period =
      periods.find((p) => p.periodEnd === periodEnd && p.periodType === periodType) ||
      ({
        periodEnd,
        periodType,
        periodLabel: report.periodLabel,
        fiscalYear: report.fiscalYear,
        currency: report.currency,
        unitLabel: report.unitLabel,
        announcementTitle: report.announcementTitle,
        announcementUrl: report.announcementUrl,
        pdfUrl: report.pdfUrl,
        cached: true,
        source: report.source,
      } satisfies FinancialPeriod);
    const prevPeriod = findPreviousPeriod(periods, period);
    if (!prevPeriod) {
      note = '本期为财年首个报告期，经调整口径单期等于本期累计。';
    } else {
      try {
        const prevReport = await ensureReportCached(
          db,
          market,
          symbol,
          prevPeriod.periodEnd,
          prevPeriod.periodType
        );
        const prevRows = toRows(prevReport, 'adjusted');
        if (prevRows.length === 0) {
          note = `上一期（${prevPeriod.periodLabel}）未披露经调整调节表，单期无法推算。`;
          rows = baseRows.map((r) => ({ ...r, current: null, prior: null }));
        } else {
          const derived = subtractCumulativeRows(baseRows, prevRows);
          rows = derived.rows;
          note =
            `单期数值 = 本期累计 − 上一期累计（${period.periodLabel} − ${prevPeriod.periodLabel}）。` +
            (derived.missing > 0 ? `其中 ${derived.missing} 个科目上一期未披露，显示 —。` : '');
        }
      } catch (err) {
        note = `无法推算单期经调整口径：${err instanceof Error ? err.message : String(err)}`;
        rows = baseRows.map((r) => ({ ...r, current: null, prior: null }));
      }
    }
  }
  const found = rows.some((r) => ADJUSTED_TOTAL_RE.test(r.label) && (r.current != null || r.prior != null));
  return {
    rows: scaleRowsForDisplay(rows, report.unitScale || 1),
    found,
    ...(note ? { note } : {}),
  };
}

/** Get one statement (optionally single-period view) for a stock/report period. */
export async function getFinancialStatement(
  db: DatabaseSync,
  market: Market,
  symbol: string,
  statement: StatementType,
  periodEnd: string,
  periodType: FinancialPeriodType,
  view: StatementView
): Promise<FinancialStatementPayload> {
  const normSymbol = market === 'HK' ? normalizeHkCode(symbol) : symbol;
  const report = await ensureReportCached(db, market, normSymbol, periodEnd, periodType);
  const baseRows = toRows(report, statement);
  if (baseRows.length === 0) {
    throw new FinancialsError(
      `该期公告未解析出${statement === 'income' ? '利润表' : statement === 'balance' ? '资产负债表' : '现金流量表'}，请查看公告原文`,
      report.announcementUrl,
      report.announcementTitle
    );
  }

  let rows = baseRows;
  let note: string | undefined;
  if (view === 'single' && statement !== 'balance') {
    const periods = await listFinancialPeriods(db, market, normSymbol).catch(() => [] as FinancialPeriod[]);
    // Ensure the selected period itself exists in the list
    const period =
      periods.find((p) => p.periodEnd === periodEnd && p.periodType === periodType) ||
      ({
        periodEnd,
        periodType,
        periodLabel: report.periodLabel,
        fiscalYear: report.fiscalYear,
        currency: report.currency,
        unitLabel: report.unitLabel,
        announcementTitle: report.announcementTitle,
        announcementUrl: report.announcementUrl,
        pdfUrl: report.pdfUrl,
        cached: true,
        source: report.source,
      } satisfies FinancialPeriod);
    const derived = await deriveSinglePeriod(
      db,
      market,
      normSymbol,
      period,
      statement,
      report,
      periods.length > 0 ? periods : [period]
    );
    rows = derived.rows;
    note = derived.note;
  } else if (view === 'single' && statement === 'balance') {
    note = '资产负债表为时点数据，不区分累计与单期。';
  }

  // Values are converted to base currency units for 亿/万 formatting (same rule
  // as consensus data); per-share / share-count lines keep their raw values.
  rows = scaleRowsForDisplay(rows, report.unitScale || 1);

  let adjusted: AdjustedNetProfitBlock | undefined;
  if (statement === 'income') {
    adjusted = await buildAdjustedBlock(
      db,
      market,
      normSymbol,
      report,
      periodEnd,
      periodType,
      view
    );
  }

  const period: FinancialPeriod = {
    periodEnd: report.periodEnd,
    periodType: normalizePeriodType(report.periodType),
    periodLabel: report.periodLabel,
    fiscalYear: report.fiscalYear,
    currency: report.currency,
    unitLabel: report.unitLabel,
    announcementTitle: report.announcementTitle,
    announcementUrl: report.announcementUrl,
    pdfUrl: report.pdfUrl,
    cached: true,
    source: report.source,
  };

  return {
    market,
    symbol: normSymbol,
    statement,
    view: statement === 'balance' ? 'cumulative' : view,
    ...(adjusted ? { adjusted } : {}),
    period,
    currency: report.currency,
    unitLabel: report.unitLabel,
    currentLabel: report.currentLabel || '本期',
    priorLabel: report.priorLabel || '上期',
    rows,
    announcementTitle: report.announcementTitle,
    announcementUrl: report.announcementUrl,
    pdfUrl: report.pdfUrl,
    source: report.source,
    ...(note ? { note } : {}),
  };
}
