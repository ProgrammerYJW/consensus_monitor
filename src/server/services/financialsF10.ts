/**
 * A-share financial statements from EastMoney F10.
 * Field labels / order / indentation are read from EastMoney's own F10 report
 * templates (one per industry: 通用/银行/保险/证券), then paired with the F10
 * statement API data rows so the rendered structure mirrors the standard
 * announcement layout.
 */
import { httpRequest } from '../http/client.js';
import type {
  FinancialPeriodType,
  FinancialStatementRow,
  StatementType,
} from '../../shared/financials.js';

const DATACENTER_URL = 'https://datacenter.eastmoney.com/securities/api/data/v1/get';
const F10_HEADERS = { Referer: 'https://emweb.securities.eastmoney.com/' };

export interface F10ReportMeta {
  periodEnd: string;
  periodType: FinancialPeriodType;
  periodLabel: string;
  fiscalYear: number;
  currency: string | null;
  orgType: string | null;
  noticeDate: string | null;
}

interface F10TemplateRow {
  label: string;
  field: string;
  indent: number;
  kind: FinancialStatementRow['kind'];
}

const TEMPLATE_IDS: Record<StatementType, string> = {
  income: 'lrb',
  balance: 'zcfzb',
  cashflow: 'xjllb',
};

const REPORT_PREFIX: Record<string, string> = {
  通用: 'G',
  银行: 'B',
  保险: 'I',
  证券: 'S',
};

const REPORT_SUFFIX: Record<StatementType, string> = {
  income: 'INCOME',
  balance: 'BALANCE',
  cashflow: 'CASHFLOW',
};

export function cnSecucode(symbol: string): string {
  const s = symbol.trim();
  if (/\.(SH|SZ|BJ)$/i.test(s)) return s.toUpperCase();
  const digits = s.replace(/\D/g, '');
  if (/^(4|8|92)/.test(digits)) return `${digits}.BJ`;
  if (/^[023]/.test(digits)) return `${digits}.SZ`;
  if (/^[69]/.test(digits)) return `${digits}.SH`;
  return `${digits}.SH`;
}

function cnF10Code(symbol: string): string {
  const sec = cnSecucode(symbol);
  const [digits, suffix] = sec.split('.');
  return `${suffix}${digits}`;
}

function periodTypeFromReportType(rt: string): FinancialPeriodType | null {
  const t = (rt || '').trim();
  if (t.includes('年报')) return 'annual';
  if (t.includes('半年') || t === '中报') return 'interim';
  if (t.includes('一季')) return 'q1';
  if (t.includes('三季')) return 'q3';
  return null;
}

function periodLabelFromType(year: number, type: FinancialPeriodType): string {
  switch (type) {
    case 'q1':
      return `${year}一季报`;
    case 'interim':
      return `${year}中报`;
    case 'q3':
      return `${year}三季报`;
    case 'annual':
      return `${year}年报`;
    default:
      return `${year}报告`;
  }
}

const reportsCache = new Map<string, F10ReportMeta[]>();

/** List A-share report periods available in EastMoney F10 (newest first). */
export async function listF10Reports(symbol: string): Promise<F10ReportMeta[]> {
  const sec = cnSecucode(symbol);
  if (reportsCache.has(sec)) return reportsCache.get(sec)!;
  const params = new URLSearchParams({
    reportName: 'RPT_F10_FINANCE_GINCOME',
    columns: 'SECUCODE,REPORT_DATE,REPORT_TYPE,REPORT_DATE_NAME,NOTICE_DATE,CURRENCY,ORG_TYPE',
    filter: `(SECUCODE="${sec}")`,
    sortColumns: 'REPORT_DATE',
    sortTypes: '-1',
    pageNumber: '1',
    pageSize: '100',
    source: 'HSF10',
    client: 'PC',
  });
  const res = await httpRequest(`${DATACENTER_URL}?${params.toString()}`, {
    headers: F10_HEADERS,
    timeoutMs: 15000,
    retries: 1,
    cacheTtlMs: 30 * 60 * 1000,
  });
  const payload = res.json<{
    result?: {
      data?: Array<{
        REPORT_DATE?: string;
        REPORT_TYPE?: string;
        NOTICE_DATE?: string | null;
        CURRENCY?: string | null;
        ORG_TYPE?: string | null;
      }>;
    };
  }>();
  const seen = new Set<string>();
  const out: F10ReportMeta[] = [];
  for (const row of payload?.result?.data || []) {
    const date = (row.REPORT_DATE || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const type = periodTypeFromReportType(row.REPORT_TYPE || '');
    if (!type) continue;
    const key = `${date}#${type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const year = Number(date.slice(0, 4));
    out.push({
      periodEnd: date,
      periodType: type,
      periodLabel: periodLabelFromType(year, type),
      fiscalYear: year,
      currency: row.CURRENCY || null,
      orgType: row.ORG_TYPE || null,
      noticeDate: row.NOTICE_DATE ? row.NOTICE_DATE.slice(0, 10) : null,
    });
  }
  reportsCache.set(sec, out);
  return out;
}

const templateCache = new Map<string, Record<StatementType, F10TemplateRow[]>>();

export function parseF10Templates(html: string): Record<StatementType, F10TemplateRow[]> {
  const result: Record<StatementType, F10TemplateRow[]> = { income: [], balance: [], cashflow: [] };
  for (const stmt of ['income', 'balance', 'cashflow'] as StatementType[]) {
    const idBase = TEMPLATE_IDS[stmt];
    const m = html.match(
      new RegExp(`<script type="text/template" id="${idBase}_(?:qy|yh|bx|qs)">([\\s\\S]*?)</script>`)
    );
    if (!m) continue;
    const tpl = m[1];
    const trs = tpl.match(/<tr>[\s\S]*?<\/tr>/g) || [];
    for (const tr of trs) {
      const labelMatch = tr.match(
        /<td class="(tips-fieldname-Left[^"]*)">\s*<span>([^<]+)<\/span>/
      );
      const fieldMatch = tr.match(/value\.([A-Z0-9_]+)/);
      if (!labelMatch || !fieldMatch) continue;
      const cls = labelMatch[1];
      const label = labelMatch[2].replace(/&nbsp;/g, ' ').trim();
      const field = fieldMatch[1];
      const indent = /\bpl(\d+)\b/.test(cls) ? 1 : 0;
      const bold = cls.includes('font-bold');
      result[stmt].push({
        label,
        field,
        indent,
        kind: bold ? 'subtotal' : 'item',
      });
    }
  }
  return result;
}

async function getF10Templates(symbol: string): Promise<Record<StatementType, F10TemplateRow[]>> {
  const code = cnF10Code(symbol);
  if (templateCache.has(code)) return templateCache.get(code)!;
  const url = `https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/Index?type=web&code=${encodeURIComponent(code)}`;
  const res = await httpRequest(url, {
    headers: F10_HEADERS,
    timeoutMs: 20000,
    retries: 1,
    cacheTtlMs: 24 * 3600 * 1000,
  });
  const tpl = parseF10Templates(res.text());
  templateCache.set(code, tpl);
  return tpl;
}

async function fetchF10Row(
  secucode: string,
  reportPrefix: string,
  stmt: StatementType,
  reportDate: string
): Promise<Record<string, unknown> | null> {
  const reportName = `RPT_F10_FINANCE_${reportPrefix}${REPORT_SUFFIX[stmt]}`;
  const params = new URLSearchParams({
    reportName,
    columns: 'ALL',
    filter: `(SECUCODE="${secucode}")(REPORT_DATE='${reportDate}')`,
    pageNumber: '1',
    pageSize: '2',
    source: 'HSF10',
    client: 'PC',
  });
  const res = await httpRequest(`${DATACENTER_URL}?${params.toString()}`, {
    headers: F10_HEADERS,
    timeoutMs: 20000,
    retries: 1,
    cacheTtlMs: 30 * 60 * 1000,
  });
  const payload = res.json<{ result?: { data?: Array<Record<string, unknown>> } }>();
  return payload?.result?.data?.[0] || null;
}

export interface FetchedF10Statement {
  currency: string | null;
  rows: FinancialStatementRow[];
  periodLabel?: string;
}

export async function fetchF10Statement(
  symbol: string,
  report: F10ReportMeta,
  statement: StatementType
): Promise<FetchedF10Statement> {
  const sec = cnSecucode(symbol);
  const prefix = REPORT_PREFIX[report.orgType || ''] || 'G';
  const templates = await getF10Templates(symbol);
  const mapping = templates[statement];
  if (!mapping || mapping.length === 0) {
    throw new Error('未获取到东财 F10 报表科目模板');
  }
  const priorDate = `${report.fiscalYear - 1}${report.periodEnd.slice(4)}`;
  const [curRow, priorRow] = await Promise.all([
    fetchF10Row(sec, prefix, statement, report.periodEnd),
    fetchF10Row(sec, prefix, statement, priorDate).catch(() => null),
  ]);
  if (!curRow) {
    throw new Error(`东财 F10 未返回 ${report.periodLabel} 的${statement}数据`);
  }
  const toNum = (v: unknown): number | null => {
    if (v == null || v === '' || v === '-') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const rows: FinancialStatementRow[] = [];
  for (const item of mapping) {
    const current = toNum(curRow[item.field]);
    const prior = priorRow ? toNum(priorRow[item.field]) : null;
    if (current == null && prior == null) continue;
    if (/平衡项目$/.test(item.label) && (current == null || current === 0) && (prior == null || prior === 0)) {
      continue;
    }
    rows.push({
      label: item.label,
      noteRef: null,
      current,
      prior,
      indent: item.indent,
      kind: item.kind,
    });
  }
  return {
    currency: (curRow.CURRENCY as string) || report.currency || 'CNY',
    rows,
  };
}

// --- A-share announcement link (EastMoney notice API) ---

export interface CnAnnouncement {
  title: string;
  url: string;
  pdfUrl: string;
  artCode: string;
  noticeDate: string;
}

const announcementCache = new Map<string, CnAnnouncement[]>();

async function fetchCnAnnouncementList(symbol: string): Promise<CnAnnouncement[]> {
  if (announcementCache.has(symbol)) return announcementCache.get(symbol)!;
  const all: CnAnnouncement[] = [];
  for (let page = 1; page <= 5; page++) {
    const url = `https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=50&page_index=${page}&ann_type=A&client_source=web&stock_list=${encodeURIComponent(symbol)}&f_node=1`;
    try {
      const res = await httpRequest(url, {
        headers: { Referer: 'https://data.eastmoney.com/' },
        timeoutMs: 12000,
        retries: 1,
        cacheTtlMs: 30 * 60 * 1000,
      });
      const payload = res.json<{
        data?: { list?: Array<{ art_code?: string; title?: string; notice_date?: string }> };
      }>();
      const list = payload?.data?.list || [];
      for (const item of list) {
        if (!item.art_code || !item.title) continue;
        all.push({
          artCode: item.art_code,
          title: item.title.replace(/^[^:：]+[:：]/, '').trim(),
          noticeDate: (item.notice_date || '').slice(0, 10),
          url: `https://data.eastmoney.com/notices/detail/${symbol}/${item.art_code}.html`,
          pdfUrl: '',
        });
      }
      if (list.length < 50) break;
    } catch {
      break;
    }
  }
  announcementCache.set(symbol, all);
  return all;
}

async function resolveCnPdfUrl(artCode: string): Promise<string | null> {
  try {
    const res = await httpRequest(
      `https://np-cnotice-stock.eastmoney.com/api/content/ann?art_code=${encodeURIComponent(artCode)}&client_source=web&page_index=1`,
      {
        headers: { Referer: 'https://data.eastmoney.com/' },
        timeoutMs: 12000,
        retries: 1,
        cacheTtlMs: 6 * 3600 * 1000,
      }
    );
    const payload = res.json<{ data?: { attach_url?: string; attach_url_web?: string } }>();
    const url = payload?.data?.attach_url || payload?.data?.attach_url_web || null;
    return url || null;
  } catch {
    return null;
  }
}

/** Find the official announcement PDF for an A-share report period. */
export async function findCnAnnouncement(
  symbol: string,
  periodEnd: string,
  periodType: FinancialPeriodType
): Promise<CnAnnouncement | null> {
  const list = await fetchCnAnnouncementList(symbol);
  const year = periodEnd.slice(0, 4);
  const patterns: Record<string, RegExp[]> = {
    annual: [new RegExp(`${year}年.*年度报告(?!摘要)`), new RegExp(`${year}.*年度报告`)],
    interim: [new RegExp(`${year}年.*半年度报告(?!摘要)`), new RegExp(`${year}.*半年度报告`)],
    q1: [new RegExp(`${year}年.*第一季度报告`), new RegExp(`${year}.*一季度报告`)],
    q3: [new RegExp(`${year}年.*第三季度报告`), new RegExp(`${year}.*三季度报告`)],
    other: [],
  };
  const exclude = /摘要|英文|English|更正|补充|取消|已取消/;
  const candidates = list.filter((a) => !exclude.test(a.title));
  let hit: CnAnnouncement | null = null;
  for (const re of patterns[periodType] || []) {
    hit = candidates.find((a) => re.test(a.title)) || null;
    if (hit) break;
  }
  if (!hit) return null;
  const pdf = await resolveCnPdfUrl(hit.artCode);
  return { ...hit, pdfUrl: pdf || hit.url };
}
