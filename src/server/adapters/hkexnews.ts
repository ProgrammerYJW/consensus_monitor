/**
 * HKEXnews (港交所披露易) announcement search + PDF download helpers.
 * No API key required; uses the same public endpoints as the HKEXnews search page.
 */
import { httpRequest } from '../http/client.js';

const HKEX_BASE = 'https://www1.hkexnews.hk';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
  Referer: 'https://www1.hkexnews.hk/',
};

export interface HkexAnnouncement {
  title: string;
  dateTime: string;
  fileLink: string;
  url: string;
  longText?: string;
}

interface RawHkexRow {
  TITLE?: string;
  DATE_TIME?: string;
  FILE_LINK?: string;
  LONG_TEXT?: string;
  STOCK_CODE?: string;
}

const stockIdCache = new Map<string, string | null>();

export function normalizeHkCode(symbol: string): string {
  return symbol.trim().replace(/^0+/, '').padStart(5, '0');
}

export async function resolveHkexStockId(symbol: string): Promise<string | null> {
  const code = normalizeHkCode(symbol);
  if (stockIdCache.has(code)) return stockIdCache.get(code) ?? null;
  try {
    const res = await httpRequest(
      `${HKEX_BASE}/search/prefix.do?callback=callback&lang=ZH&type=A&name=${encodeURIComponent(code)}&market=SEHK`,
      { headers: HEADERS, timeoutMs: 15000, retries: 1, cacheTtlMs: 24 * 3600 * 1000 }
    );
    const m = res.text().match(/"stockId":(\d+)/);
    const id = m ? m[1] : null;
    stockIdCache.set(code, id);
    return id;
  } catch {
    stockIdCache.set(code, null);
    return null;
  }
}

async function searchRaw(
  stockId: string,
  params: {
    fromDate: string;
    toDate: string;
    title?: string;
    searchType?: string;
    t1code?: string;
    t2code?: string;
    rowRange?: number;
    lang?: 'ZH' | 'EN';
  }
): Promise<HkexAnnouncement[]> {
  const qs = new URLSearchParams({
    sortDir: '0',
    sortByOptions: 'DateTime',
    category: '0',
    market: 'SEHK',
    stockId,
    documentType: '-1',
    fromDate: params.fromDate,
    toDate: params.toDate,
    title: params.title ?? '',
    searchType: params.searchType ?? '1',
    t1code: params.t1code ?? '-2',
    t2Gcode: '-2',
    t2code: params.t2code ?? '-2',
    rowRange: String(params.rowRange ?? 100),
    lang: params.lang ?? 'ZH',
  });
  try {
    const res = await httpRequest(`${HKEX_BASE}/search/titleSearchServlet.do?${qs.toString()}`, {
      headers: HEADERS,
      timeoutMs: 20000,
      retries: 1,
      cacheTtlMs: 10 * 60 * 1000,
    });
    if (res.status !== 200) return [];
    const payload = JSON.parse(res.text()) as { result?: string };
    const rows = JSON.parse(payload.result || '[]') as RawHkexRow[];
    return rows
      .filter((r) => r.FILE_LINK && r.TITLE)
      .map((r) => ({
        title: String(r.TITLE).replace(/<br\s*\/?>/gi, ' ').replace(/&amp;/g, '&').trim(),
        dateTime: String(r.DATE_TIME || ''),
        fileLink: String(r.FILE_LINK),
        url: `${HKEX_BASE}${r.FILE_LINK}`,
        longText: r.LONG_TEXT,
      }));
  } catch {
    return [];
  }
}

export function cnNumber(input: string): number | null {
  const s = input.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const digits: Record<string, number> = {
    零: 0,
    〇: 0,
    O: 0,
    o: 0,
    一: 1,
    壹: 1,
    二: 2,
    两: 2,
    貳: 2,
    三: 3,
    參: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  // Pure digit-by-digit form used for years: 二零二六
  if (!/[十百]/.test(s)) {
    let n = 0;
    for (const ch of s) {
      const d = digits[ch];
      if (d === undefined) return null;
      n = n * 10 + d;
    }
    return n;
  }
  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (ch === '十') {
      if (current === 0) current = 1;
      total += current * 10;
      current = 0;
    } else if (ch === '百') {
      total += (current || 1) * 100;
      current = 0;
    } else {
      const d = digits[ch];
      if (d === undefined) return null;
      current = d;
    }
  }
  return total + current;
}

/** Parse "截至二零二六年九月三十日止..." / "截至2026年9月30日止..." to YYYY-MM-DD. */
export function parseHkTitlePeriodEnd(title: string): string | null {
  const m = title.match(/截至(.+?)止/);
  if (m) {
    const part = m[1].replace(/\s+/g, '');
    const dateMatch = part.match(/^(.+?)[年\-/](.+?)[月\-/](.+?)日?$/);
    if (dateMatch) {
      const y = cnNumber(dateMatch[1]);
      const mo = cnNumber(dateMatch[2]);
      const d = cnNumber(dateMatch[3]);
      if (y && mo && d && y >= 1990 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${y}-${pad(mo)}-${pad(d)}`;
      }
    }
  }
  // English announcement title: "... ENDED 30 SEPTEMBER 2026" / "FOR THE YEAR ENDED 31 DECEMBER 2025"
  const en = title.match(
    /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b/i
  );
  if (en) {
    const months = [
      'january',
      'february',
      'march',
      'april',
      'may',
      'june',
      'july',
      'august',
      'september',
      'october',
      'november',
      'december',
    ];
    const mo = months.indexOf(en[2].toLowerCase()) + 1;
    const d = Number(en[1]);
    const y = Number(en[3]);
    if (mo >= 1 && d >= 1 && d <= 31 && y >= 1990 && y <= 2100) {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${y}-${pad(mo)}-${pad(d)}`;
    }
  }
  return null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Fiscal years mentioned in an announcement title (Arabic or Chinese numerals, e.g. 二零二六年). */
function titleYears(title: string): number[] {
  const out: number[] = [];
  const arabic = title.match(/(?:19|20)\d{2}/g) || [];
  for (const m of arabic) {
    const n = Number(m);
    if (n >= 1990 && n <= 2100) out.push(n);
  }
  const cn = title.match(/[零〇一二三四五六七八九十]{4}年/g) || [];
  for (const m of cn) {
    const n = cnNumber(m.replace(/年$/, ''));
    if (n != null && n >= 1990 && n <= 2100) out.push(n);
  }
  return Array.from(new Set(out));
}

function isResultsNotice(title: string): boolean {
  return /說明會|说明会|投資者關係|投资者关系|分析師|分析师|電話會議|电话会议|路演|簡報|新闻稿|新聞稿|海外監管公告|海外监管公告/.test(
    title
  );
}

/**
 * Find the official HKEXnews filing PDF for a given fiscal period.
 * Prefers full annual/interim reports; falls back to results announcements
 * (which also contain the consolidated statements) for quarterly periods.
 */
export async function findHkexFiling(
  symbol: string,
  periodEnd: string,
  periodType: string,
  language: 'ZH' | 'EN' = 'ZH'
): Promise<HkexAnnouncement | null> {
  const stockId = await resolveHkexStockId(symbol);
  if (!stockId) return null;
  const year = Number(periodEnd.slice(0, 4));
  const fromDate = `${Math.max(2000, year - 1)}0101`;
  const toDate = `${year + 1}1231`;
  const lang = language;

  const pickByYear = (rows: HkexAnnouncement[]): HkexAnnouncement | null => {
    const filtered = rows.filter(
      (r) =>
        !isResultsNotice(r.title) &&
        !/ESG|環境|环境|可持續|可持续|公司資料|公司资料|corporate governance|environmental/i.test(r.title) &&
        (titleYears(r.title).includes(year) || titleYears(r.title).includes(year - 1))
    );
    const exact = filtered.filter((r) => titleYears(r.title).includes(year));
    const pool = exact.length > 0 ? exact : filtered;
    pool.sort((a, b) => b.dateTime.localeCompare(a.dateTime));
    return pool[0] ?? null;
  };

  // 1) Full annual / interim report
  if (periodType === 'annual') {
    const rows = await searchRaw(stockId, {
      fromDate,
      toDate,
      t1code: '40000',
      t2code: '40100',
      searchType: '1',
      lang,
    });
    const hit = pickByYear(rows);
    if (hit) return hit;
  } else if (periodType === 'interim') {
    const rows = await searchRaw(stockId, {
      fromDate,
      toDate,
      t1code: '40000',
      t2code: '40200',
      searchType: '1',
      lang,
    });
    const hit = pickByYear(rows);
    if (hit) return hit;
  }

  // 2) Results announcements (業績公告) for the exact period end date
  const fromDate2 = `${year}${pad2(Number(periodEnd.slice(5, 7)))}${pad2(Number(periodEnd.slice(8, 10)))}`;
  const toDate2 = `${year + 1}1231`;
  const results = await searchRaw(stockId, {
    fromDate: fromDate2,
    toDate: toDate2,
    title: language === 'EN' ? 'RESULTS' : '業績',
    searchType: '0',
    rowRange: 100,
    lang,
  });
  const matched = results.filter((r) => !isResultsNotice(r.title) && parseHkTitlePeriodEnd(r.title) === periodEnd);
  if (matched.length > 0) {
    matched.sort((a, b) => a.dateTime.localeCompare(b.dateTime));
    return matched[0];
  }

  // 3) Fallback: any 業績 announcement within 120 days after period end
  const candidates = results.filter((r) => {
    if (isResultsNotice(r.title)) return false;
    const m = r.dateTime.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (!m) return false;
    const dt = `${m[3]}-${m[2]}-${m[1]}`;
    return dt >= periodEnd && dt <= `${year + 1}1231`;
  });
  if (candidates.length > 0) {
    candidates.sort((a, b) => a.dateTime.localeCompare(b.dateTime));
    return candidates[0];
  }
  return null;
}

/** Download a HKEXnews PDF and verify it looks like a PDF. */
export async function downloadHkexPdf(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`HKEXnews PDF HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  const head = Buffer.from(buf.slice(0, 5)).toString('latin1');
  if (head !== '%PDF-') throw new Error('HKEXnews 返回的不是有效 PDF');
  if (buf.length < 10_000) throw new Error('HKEXnews PDF 内容过小');
  return buf;
}
