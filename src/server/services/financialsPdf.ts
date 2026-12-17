/**
 * Extract consolidated financial statements from official HKEXnews PDF reports
 * using pdfjs-dist text coordinates. The output preserves the announcement's
 * own row labels, order, section headings, note refs and current/prior columns.
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import type { FinancialStatementRow, StatementType } from '../../shared/financials.js';
import { cnNumber } from '../adapters/hkexnews.js';
import { toSimplified } from './chinese.js';

interface PdfToken {
  str: string;
  x: number;
  y: number;
  w: number;
}

interface PdfLine {
  page: number;
  y: number;
  tokens: PdfToken[];
  text: string;
  x0: number;
}

interface PdfPage {
  number: number; // 1-based
  width: number;
  height: number;
  lines: PdfLine[];
}

export interface ParsedFinancialReport {
  currency: string | null;
  unitLabel: string | null;
  unitScale: number;
  currentLabel: string;
  priorLabel: string;
  statements: Record<StatementType, FinancialStatementRow[]>;
  /** reconciliation table from reported profit to adjusted net profit (if disclosed) */
  adjusted: FinancialStatementRow[];
  adjustedFound: boolean;
}

const ADJUSTED_KEYWORD_RE =
  /經調整|经调整|調整後|调整后|非國際財務報告準則|非国际财务报告准则|非公認會計準則|非公认会计准则|Non-IFRS|adjusted net (?:profit|loss)|adjusted profit/i;
const ADJUSTED_TOTAL_RE =
  /(?:經調整|经调整|非國際財務報告準則|非国际财务报告准则|非公認會計準則|非公认会计准则|Non-IFRS|adjusted)[^\n]{0,24}(?:淨利潤|净利润|淨虧損|净亏损|盈利|虧損|亏损|溢利|profit|loss)/i;

/**
 * Locate and parse the reconciliation table that bridges reported profit to
 * adjusted (non-IFRS) net profit, when the announcement discloses one.
 */
function parseAdjustedLine(line: PdfLine): FinancialStatementRow | null {
  const t = line.text.replace(/\s+/g, '');
  if (!t) return null;
  if (/^\d{1,3}$/.test(t)) return null; // page number
  const valueTokens = line.tokens
    .filter((tok) => parseNumberToken(tok.str).isValue)
    .sort((a, b) => a.x - b.x);
  const firstRealIdx = valueTokens.findIndex((tok) => !isNoteLikeToken(tok.str));
  const noteTokens = firstRealIdx > 0 ? valueTokens.slice(0, firstRealIdx) : [];
  const vals = firstRealIdx >= 0 ? valueTokens.slice(firstRealIdx) : [];
  const used = new Set< PdfToken >([...noteTokens, ...vals]);
  const label = joinTokens(line.tokens.filter((tok) => !used.has(tok)));
  if (!label || label.length > 60) return null; // skip narrative sentences
  const current = vals[0] ? parseNumberToken(vals[0].str).value : null;
  const prior = vals[1] ? parseNumberToken(vals[1].str).value : null;
  const hasValues = vals.length > 0;
  return {
    label,
    noteRef: noteTokens.length ? joinTokens(noteTokens) : null,
    current,
    prior,
    indent: 0,
    kind: hasValues ? 'item' : 'heading',
  };
}

const CONNECTOR_RE = /^[加减扣除其中調整调整：:－-]/;
const ADJ_BOUNDARY_RE =
  /^(資產|负债|負債|權益|权益|財務概要|简明综合|簡明綜合|綜合財務狀況表|综合财务状况表|綜合現金流量表|综合现金流量表|綜合權益變動表|附註|附注|目錄|目录|業務回顧|业务回顾|管理層討論|管理层讨论|經營資料|经营资料|財務狀況|财务状况)/;

/**
 * Locate and parse the reconciliation table that bridges reported profit to
 * adjusted (non-IFRS) net profit, when the announcement discloses one.
 * Uses a line-based reader (first two numeric columns = current / prior).
 */
export function parseAdjustedReconciliation(pages: PdfPage[]): {
  rows: FinancialStatementRow[];
  found: boolean;
} {
  const candidates: Array<{ rows: FinancialStatementRow[]; score: number }> = [];

  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi];
    for (let i = 0; i < page.lines.length; i++) {
      const line = page.lines[i];
      const heading = line.text.replace(/\s+/g, '');
      if (!ADJUSTED_KEYWORD_RE.test(heading)) continue;
      // A reconciliation starts at a heading line without numbers of its own.
      if (line.tokens.some((tok) => parseNumberToken(tok.str).isValue)) continue;

      // Gather following lines (reconciliations may span several pages).
      const gathered: PdfLine[] = [];
      for (let pj = pi; pj < Math.min(pages.length, pi + 6); pj++) {
        const startIdx = pj === pi ? i + 1 : 0;
        for (let k = startIdx; k < pages[pj].lines.length; k++) gathered.push(pages[pj].lines[k]);
      }

      const rows: FinancialStatementRow[] = [];
      let pendingHeading = heading;
      let foundTotal = false;
      let connectors = 0;
      for (const ln of gathered.slice(0, 260)) {
        const r = parseAdjustedLine(ln);
        if (!r) continue;
        const rt = r.label.replace(/\s+/g, '');
        if (!rt) continue;
        if (ADJ_BOUNDARY_RE.test(rt)) break;
        const vals = [r.current, r.prior].filter((v): v is number => v != null);
        if (vals.length > 0 && vals.every((v) => Number.isInteger(v) && v >= 1990 && v <= 2100)) continue; // year header
        if (
          vals.length === 0 &&
          /^(人民幣|人民币|港元|美元|千|百萬|百万|萬|万|未經審計|未經審核|經審計|已審計)/.test(rt)
        ) {
          continue; // unit / audit header
        }
        const hasValues = vals.length > 0;
        const valuedSoFar = rows.filter((x) => x.current != null || x.prior != null).length;
        if (
          !hasValues &&
          !CONNECTOR_RE.test(rt) &&
          valuedSoFar >= 1 &&
          !/^(期内|期内亏损|期内溢利|年度|本公司|母公司|股东|非控股|非控制)/.test(rt)
        ) {
          if (rows.length > 0) break; // next section
        }
        rows.push(r);
        if (CONNECTOR_RE.test(rt)) connectors++;
        const continuation =
          /^(持有人|應佔|应占|本公司|母公司)/.test(rt) &&
          !/[：:]$/.test(pendingHeading) &&
          pendingHeading.length >= 6;
        if (
          hasValues &&
          (ADJUSTED_TOTAL_RE.test(r.label) ||
            (continuation && ADJUSTED_TOTAL_RE.test(pendingHeading + rt)))
        ) {
          foundTotal = true;
          if (!ADJUSTED_TOTAL_RE.test(r.label)) r.label = `${pendingHeading}${r.label}`;
          break;
        }
        if (!hasValues && ADJUSTED_KEYWORD_RE.test(rt)) pendingHeading = rt;
      }
      if (!foundTotal) continue;
      const valuedRows = rows.filter((x) => x.current != null || x.prior != null).length;
      // A real reconciliation has connectors (加：/調整：) or several valued rows;
      // single-line summary mentions are not a calculation process.
      if (connectors === 0 && valuedRows < 3) continue;
      // Drop leading header rows (dates / units / audit notes) and prepend the heading.
      let first = 0;
      while (first < rows.length) {
        const r = rows[first];
        const t = r.label.replace(/\s+/g, '');
        const hasValues = r.current != null || r.prior != null;
        if (hasValues) break;
        if (/^[（(]?(截至|於|于|未經審計|未经审计|未經審核|經審計|已審計|人民幣|人民币|港元|美元|千|百萬|百万|萬|万|\d{4}年)/.test(t)) {
          first++;
          continue;
        }
        break;
      }
      const block = rows.slice(first).slice(-60);
      if (block.length === 0) continue;
      candidates.push({
        rows: [{ label: heading, noteRef: null, current: null, prior: null, indent: 0, kind: 'heading' }, ...block],
        score: (connectors > 0 ? 3 : 0) + Math.min(valuedRows, 6),
      });
    }
  }

  if (candidates.length === 0) return { rows: [], found: false };
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  for (const r of best.rows) {
    if (ADJUSTED_TOTAL_RE.test(r.label)) r.kind = 'subtotal';
  }
  return { rows: best.rows, found: true };
}

function simplifyRows(rows: FinancialStatementRow[]): FinancialStatementRow[] {
  return rows.map((r) => ({ ...r, label: toSimplified(r.label) }));
}

const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const NUMBER_RE = /^\(?[-–—]?\d[\d,]*(?:\.\d+)?\)?%?$/;

/** Normalize Kangxi radicals / CJK compatibility glyphs (e.g. ⾄⽇⽌ -> 至日止) used by some HK PDF fonts. */
function normalizePdfCjk(text: string): string {
  if (!/[\u2e80-\u2fdf]/.test(text)) return text;
  let out = '';
  for (const ch of text) {
    out += /[\u2e80-\u2fdf]/.test(ch) ? ch.normalize('NFKC') : ch;
  }
  return out;
}

function joinTokens(tokens: PdfToken[]): string {
  let out = '';
  let prev: PdfToken | null = null;
  for (const t of tokens) {
    const s = normalizePdfCjk(
      t.str
        .replace(/\s+/g, ' ')
        .trim()
    )
      // PDFs sometimes emit spaced-out CJK glyphs ("人 民 幣") inside one token
      .replace(/([\u2e80-\u9fff\u3000-\u303f\uff00-\uffef])\s+(?=[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef])/g, '$1');
    if (!s) continue;
    if (!out) {
      out = s;
      prev = t;
      continue;
    }
    const gap = prev ? t.x - (prev.x + prev.w) : 0;
    const last = out.slice(-1);
    const first = s[0];
    const needSpace = gap > 2.4 && !(CJK_RE.test(last) && CJK_RE.test(first));
    out += (needSpace ? ' ' : '') + s;
    prev = t;
  }
  return out.replace(/\s+/g, ' ').trim();
}

async function loadPdfDocument(data: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve('pdfjs-dist/package.json');
  const base = path.dirname(pkgPath);
  return pdfjs.getDocument({
    data,
    useSystemFonts: true,
    disableFontFace: true,
    cMapUrl: path.join(base, 'cmaps') + path.sep,
    cMapPacked: true,
    standardFontDataUrl: path.join(base, 'standard_fonts') + path.sep,
    verbosity: 0,
  }).promise;
}

const NUMERIC_FRAGMENT_RE = /^[0-9(),.%\-–—]+$/;

/**
 * Some PDFs split a number across several text items (e.g. "279" + "," + "255"
 * or "(" + "42,155" + ")"). Stitch horizontally contiguous numeric fragments
 * back into one token before line assembly.
 */
function mergeNumericFragments(tokens: PdfToken[]): PdfToken[] {
  const out: PdfToken[] = [];
  for (const t of tokens) {
    const prev = out[out.length - 1];
    if (
      prev &&
      NUMERIC_FRAGMENT_RE.test(prev.str) &&
      NUMERIC_FRAGMENT_RE.test(t.str) &&
      Math.abs(prev.y - t.y) <= 3 &&
      t.x - (prev.x + prev.w) <= 2.5 &&
      t.x - (prev.x + prev.w) >= -3
    ) {
      out[out.length - 1] = {
        str: `${prev.str}${t.str}`,
        x: prev.x,
        y: prev.y,
        w: t.x + t.w - prev.x,
      };
    } else {
      out.push(t);
    }
  }
  return out;
}

export async function extractPages(data: Uint8Array): Promise<PdfPage[]> {
  const doc = await loadPdfDocument(data);
  const pages: PdfPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const tokens: PdfToken[] = [];
    for (const item of tc.items as Array<{ str?: string; transform?: number[]; width?: number }>) {
      const str = item.str;
      if (!str || !str.trim()) continue;
      const tr = item.transform || [1, 0, 0, 1, 0, 0];
      tokens.push({ str: str.trim(), x: tr[4], y: tr[5], w: item.width || str.length * 5 });
    }
    tokens.sort((a, b) => b.y - a.y || a.x - b.x);
    const clusters: Array<{ y: number; tokens: PdfToken[] }> = [];
    for (const t of tokens) {
      const last = clusters[clusters.length - 1];
      if (last && Math.abs(last.y - t.y) <= 3) last.tokens.push(t);
      else clusters.push({ y: t.y, tokens: [t] });
    }
    const lines: PdfLine[] = clusters.map((c) => {
      const sorted = mergeNumericFragments(c.tokens.slice().sort((a, b) => a.x - b.x));
      return {
        page: n,
        y: c.y,
        tokens: sorted,
        text: joinTokens(sorted),
        x0: sorted[0]?.x ?? 0,
      };
    });
    pages.push({ number: n, width: viewport.width, height: viewport.height, lines });
    page.cleanup();
  }
  return pages;
}

interface StatementHeadingInfo {
  kind: StatementType;
  /** "综合全面收益表" style heading without "损益" — may be a combined P&L+OCI table or a separate OCI table. */
  combinedIncome: boolean;
}

function detectStatementHeading(text: string): StatementHeadingInfo | null {
  const raw = normalizePdfCjk(text.replace(/\u00a0/g, ' ')).trim();
  if (!raw) return null;
  const spaced = raw.replace(/\s+/g, ' ');

  // English headings (keep word spaces; headings may span two lines and be joined by caller)
  if (/[A-Za-z]{4,}/.test(spaced)) {
    if (/Statements?\s+of\s+Profit\s+or\s+Loss|Statements?\s+of\s+Profit\s+and\s+Loss|Income\s+Statements?/i.test(spaced)) {
      return { kind: 'income', combinedIncome: false };
    }
    if (/Statements?\s+of\s+Comprehensive\s+Income/i.test(spaced)) {
      return { kind: 'income', combinedIncome: true };
    }
    if (/Statements?\s+of\s+Financial\s+Position|Balance\s+Sheets?/i.test(spaced)) {
      return { kind: 'balance', combinedIncome: false };
    }
    if (/Statements?\s+of\s+Cash\s+Flows?/i.test(spaced)) {
      return { kind: 'cashflow', combinedIncome: false };
    }
    return null;
  }

  const t = spaced
    .replace(/\s+/g, '')
    .replace(/[╱/]?[（(](?:虧損|亏损|利潤|利润)[）)]/g, '')
    .replace(/[（(](?:續|续|未經審核|未经审核|未經審計|未经审计|經審核|经审核|已審計|已审计)[）)]$/g, '');
  if (!t) return null;
  // Chinese headings must end with 表 and stay short (avoids notes lines),
  // except "现金流量表及自由现金流" used in US-listed HK results announcements.
  const cashflowWithFcf = /(?:現金流量表|现金流量表)(?:及自由現金流量?|及自由现金流)$/.test(t);
  if (!/表$/.test(t) && !cashflowWithFcf) return null;
  if (t.length > 40) return null;
  if (/權益變動|权益变动|股東權益|股东权益|所有者权益/.test(t)) return null;
  // Combined P&L + OCI statement or PRC GAAP "合并利润表"/"合并及公司利润表"
  if (/損益|损益|利润表|利潤表|綜合虧損表|综合亏损表/.test(t)) return { kind: 'income', combinedIncome: false };
  // "经营状况表" (US-listed HK results announcements) / "收入表" (HK insurers) are P&L statements
  if (/(?:经营状况表|經營狀況表|经营成果表|經營成果表|经营业绩表|經營業績表|收入表)$/.test(t)) {
    return { kind: 'income', combinedIncome: false };
  }
  if (/收益表$/.test(t)) {
    // Plain income statement ("综合收益表"); "综合全面收益表" is kept as a candidate
    // and later validated by content so a separate OCI statement is not misused.
    return { kind: 'income', combinedIncome: /全面收益/.test(t) };
  }
  if (/(財務狀況表|财务状况表|資產負債表|资产负债表)$/.test(t)) {
    return { kind: 'balance', combinedIncome: false };
  }
  if (/(現金流量表|现金流量表)(?:及自由現金流量?|及自由现金流)?$/.test(t)) {
    return { kind: 'cashflow', combinedIncome: false };
  }
  return null;
}

/** Index of the first line after the statement heading (handles headings wrapped over 2-3 lines). */
function statementHeadingStart(pageLines: PdfLine[]): number {
  const top = pageLines.slice(0, 8);
  for (let i = 0; i < Math.min(top.length, 6); i++) {
    for (let span = 1; span <= 3 && i + span <= top.length; span++) {
      const joined = top
        .slice(i, i + span)
        .map((l) => l.text)
        .join(' ');
      if (detectStatementHeading(joined)) return i + span;
    }
  }
  return 0;
}

function pageHeading(page: PdfPage): StatementHeadingInfo | null {
  const end = statementHeadingStart(page.lines);
  if (end <= 0) return null;
  // Re-run the window scan to return the matched heading info.
  const top = page.lines.slice(0, 8);
  for (let i = 0; i < Math.min(top.length, 6); i++) {
    for (let span = 1; span <= 3 && i + span <= top.length; span++) {
      const joined = top
        .slice(i, i + span)
        .map((l) => l.text)
        .join(' ');
      const info = detectStatementHeading(joined);
      if (info) return info;
    }
  }
  return null;
}

const SKIP_ROW_PATTERNS: RegExp[] = [
  /^附註$/,
  /^(未經審計|未经过审计|經審計|已審計|未审计|经审计)([（(].*[）)])?$/,
  /^(截至|於|于).*止.*(年|月|日)/,
  /^[0-9]{4}年$/,
  /^[0-9]{4}年[0-9]{1,2}月[0-9]{1,2}日$/,
  /^[0-9]{4}年[0-9]{1,2}-[0-9]{1,2}月$/,
  /^[0-9]{1,2}月[0-9]{1,2}日$/,
  /^(人民幣|人民币|港元|港幣|美元|美金)?\s*(千|百萬|百万|萬|万)?\s*(元|美元|港元|港幣)?$/,
  /^(千美元|千港元|千元|百萬美元|百萬港元|百萬元|人民币百万元|人民幣百萬元|万美元|万美元)$/,
  /^[0-9]{1,3}$/,
];

function isHeaderNoise(text: string): boolean {
  const t = text.replace(/\s+/g, '');
  if (!t) return true;
  if (detectStatementHeading(t)) return true;
  if (SKIP_ROW_PATTERNS.some((re) => re.test(t))) return true;
  if (/^(截至|於|于).*(止|日)/.test(t) && /(年度|六個月|九個月|三個月|三個月及九個月|期間|年度)/.test(t)) return true;
  if (/^(未經審核|未经过审核|未經審計|未经过审计|經審計|已審計|未审计|经审计|經審核)+$/.test(t)) return true;
  if (/(未經審計|未经过审计|經審計|已審計|未审计|经审计)/.test(t) && t.length < 24) return true;
  if (/^(財務資料|财务资料|簡明綜合|简明综合)$/.test(t)) return true;
  if (/列示[）)]?$/.test(t) && t.length <= 24) return true;
  if (/^[（(]?(?:附註|附注|Note)/i.test(t)) return true;
  if (/^(?:截至|於|于)[0-9零〇一二三四五六七八九十百\-年月日/（）()截至於于]+$/.test(t) && t.length <= 30) return true;
  if (/^(?:截至|於|于).{0,14}(?:日期|止|半年|六個月|六个月|三個月|三个月|九個月|九个月|年度|期間|期间|半年度)/.test(t) && t.length <= 36) {
    return true;
  }
  if (/^[0-9]{1,2}月[0-9]{1,2}日止?(?:[0-9]{1,2}月[0-9]{1,2}日止?)*$/.test(t)) return true;
  if (/^[（(]?(?:未經審核|未经审核|未經審計|未经审计|經審核|经审核|已審計|已审计)[）)]?$/.test(t)) return true;
  if (/^[（(](?:千元|千元|百萬元|百万元|百萬|百万|千|万|萬|元|美元|港元|人民幣|人民币).{0,24}(?:除外|每股).*[）)]$/.test(t)) {
    return true;
  }
  if (/^[（(]除.{0,24}(?:除外|每股).{0,32}[）)]$/.test(t)) return true;
  if (/^(?:[（(](?:人民幣|人民币|港元|港幣|美元|美金|百萬元|百万元|百萬|百万|千元|千|萬元|万元|元)[）)]){2,}$/.test(t)) {
    return true;
  }
  if (/^(?:(?:止)?(?:六個月|六个月|三個月|三个月|九個月|九个月))+$/.test(t)) return true;
  if (/^[（(]?(?:以|按)(?:千|百萬|百万|萬|万)[计計](?:[，,].*)?[）)]?$/.test(t)) return true;
  if (/每股数据除外|每股數據除外|另有指明者除外/.test(t) && /^[（(]?以/.test(t)) return true;
  // Column header line containing only years (e.g. "2026年 2025年" / "二零二五年二零二四年")
  if (/^(?:(?:19|20)\d{2}年?|[零〇一二三四五六七八九十]{2,4}年){2,}$/.test(t)) return true;
  // Header line made only of date/period tokens, e.g. "於年於年" / "月日12月日"
  if (/^[於于0-9零〇一二三四五六七八九十百\-年月日/]+$/.test(t) && /[年月日]/.test(t)) return true;
  // Repeated unit header, e.g. "千美元千美元" / "人民幣百萬元人民幣百萬元"
  const unitTok = '(?:人民幣|人民币|港元|港幣|美元|美金)?(?:千|百萬|百万|萬|万)?(?:美元|港元|港幣|元)';
  if (new RegExp(`^${unitTok}(?:${unitTok})+$`).test(t)) return true;
  // Repeated table sub-headers on continuation pages, e.g. "项目合并公司合并公司" /
  // "附注期末余额期初余额" / "项目附注本期金额上年同期金额".
  if (
    /^(?:项目|項目|附注|附註|期末余额|期末餘額|期初余额|期初餘額|本期金额|本期金額|上年同期金额|上年同期金額|本年金额|上年金额|上期金额|合并|合併|公司|母公司|本公司|金额|金額|余额|餘額){2,}$/.test(
      t
    ) &&
    /(?:余额|餘額|金额|金額|合并|合併|公司|余额|餘額)/.test(t)
  ) {
    return true;
  }
  if (/^(编制单位|編製單位|公司法定代表人)/.test(t)) return true;
  // Page headers/footers such as "2026年中期报告36" / "2025/2026中期报告...5",
  // "XX股份有限公司 28" or "第66至119页的随附附注...".
  if (/^[0-9]{4}年?(?:中期|年度|半年度)?(?:报告|報告)[0-9]{0,3}$/.test(t)) return true;
  if (/^(?:19|20)\d{2}[/\-](?:19|20)?\d{2,4}年?(?:中期|年度|半年度)?(?:报告|報告)/.test(t)) return true;
  if (/第[0-9]+至[0-9]+[页頁]/.test(t)) return true;
  if (/(?:中期报告|年度报告|中期報告|年度報告)[|｜]?.*(?:19|20)\d{2}.*[0-9]{1,3}$/.test(t)) return true;
  if (/^[^0-9]{0,14}[|｜]?(?:19|20)\d{2}(?:中期报告|年度报告|中期報告|年度報告)[0-9]{1,3}$/.test(t)) return true;
  if (
    /(?:未經審核|未经审核|未經審計|未经过审计|附註|附注)/.test(t) &&
    /(?:百万|百萬|千|美元|港元|港幣|人民币|人民幣)/.test(t) &&
    t.length <= 36
  ) {
    return true;
  }
  if (/[0-9]{1,3}$/.test(t) && /(?:股份有限公司|有限公司)$/.test(t.replace(/[0-9]{1,3}$/, ''))) return true;
  // Currency-only column header, e.g. "人民币人民币美元".
  if (/^(?:人民币|人民幣|港元|港幣|美元|美金|RMB|CNY|HKD|USD|US\$)+$/i.test(t)) return true;
  // English report headers/footers.
  const en = normalizePdfCjk(text.replace(/\u00a0/g, ' ')).replace(/\s+/g, ' ').trim();
  if (/^(?:Unaudited|Audited|Reviewed|Unreviewed)(?:\s+(?:Unaudited|Audited|Reviewed|Unreviewed))*$/i.test(en)) {
    return true;
  }
  if (/^\(?(?:Expressed|Stated|Amounts?)\s+in\b.{0,70}\)?$/i.test(en) && en.length <= 100) return true;
  if (/^(?:For\s+the|As\s+of|As\s+at|Three\s+months|Six\s+months|Nine\s+months|Twelve\s+months|Year\s+ended)\b.{0,90}$/i.test(en)) {
    return true;
  }
  if (/^(?:Note\s+)?(?:(?:19|20)\d{2}\s*)+$/i.test(en)) return true;
  if (/^(?:(?:RMB|USD|HKD|US\$|HK\$|CNY)[’']?(?:000|thousands?|millions?)\s*)+$/i.test(en)) return true;
  if (/^The above\b.{0,160}(?:notes|read\s+in\s+conjunction)/i.test(en)) return true;
  if (/^[0-9]{1,3}$/.test(en)) return true;
  return false;
}

function parseNumberToken(raw: string): { isValue: boolean; value: number | null } {
  const s = raw.trim();
  if (s === '–' || s === '—' || s === '-' || s === '−') return { isValue: true, value: null };
  if (!NUMBER_RE.test(s)) return { isValue: false, value: null };
  const pct = s.endsWith('%');
  let neg = false;
  let body = s.replace(/%$/, '');
  if (/^\(.*\)$/.test(body)) {
    neg = true;
    body = body.slice(1, -1);
  }
  body = body.replace(/^[–—−-]/, (m) => {
    if (m !== '-') neg = true;
    return '';
  });
  if (/^-/.test(body)) {
    neg = true;
    body = body.slice(1);
  }
  const num = Number(body.replace(/,/g, ''));
  if (!Number.isFinite(num)) return { isValue: false, value: null };
  const v = neg ? -num : num;
  return { isValue: true, value: pct ? v / 100 : v };
}

interface AnchorSample {
  right: number;
  x: number;
  noteLike: boolean;
}

function isNoteLikeToken(str: string): boolean {
  return /^[0-9]{1,3}(?:\([a-z]\))?$/i.test(str.trim());
}

function clusterAnchors(values: AnchorSample[]): number[] {
  if (values.length === 0) return [];
  const clusters: Array<{ sum: number; count: number; noteLike: number }> = [];
  for (const v of values.slice().sort((a, b) => a.right - b.right)) {
    let placed = false;
    for (const c of clusters) {
      const mean = c.sum / c.count;
      // Page-scoped margins can shift a column by up to ~17pt between pages;
      // 20pt still stays well below the ~60pt gap between adjacent value columns.
      if (Math.abs(v.right - mean) <= 20) {
        c.sum += v.right;
        c.count++;
        if (v.noteLike) c.noteLike++;
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push({ sum: v.right, count: 1, noteLike: v.noteLike ? 1 : 0 });
  }
  const all = clusters.filter((c) => c.count >= 2);
  // Drop note-reference columns (mostly small integers like "4", "43(a)").
  const valueClusters = all.filter((c) => c.noteLike / c.count < 0.6);
  const use = valueClusters.length >= 2 ? valueClusters : all;
  if (use.length === 0) return [];
  // Ignore sparse one-off clusters (page numbers / stray dates) that cannot be value columns.
  const maxCount = Math.max(...use.map((c) => c.count));
  const significant = use.filter((c) => c.count >= Math.max(2, Math.ceil(maxCount * 0.12)));
  const chosen = significant.length >= 1 ? significant : use;
  return chosen
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((c) => c.sum / c.count)
    .sort((a, b) => a - b);
}

function detectUnitAndCurrency(allLines: PdfLine[]): {
  currency: string | null;
  unitLabel: string | null;
  unitScale: number;
} {
  let currency: string | null = null;
  let unitLabel: string | null = null;
  let unitScale = 1;
  for (const line of allLines) {
    const t = line.text.replace(/\s+/g, '');
    if (!/千|百萬|百万|萬|万|元|美元|港元|港幣|人民幣|人民币/.test(t)) continue;
    if (t.length > 40) continue;
    const currencies = new Set<string>();
    const cnyCount = (t.match(/人民幣|人民币|RMB|CNY/g) || []).length;
    const hkdCount = (t.match(/港元|港幣|HKD/g) || []).length;
    const usdCount = (t.match(/美元|美金|USD/g) || []).length;
    if (cnyCount > 0) currencies.add('CNY');
    if (hkdCount > 0) currencies.add('HKD');
    if (usdCount > 0) currencies.add('USD');
    if (!currency && currencies.size >= 1) {
      // Mixed-currency column headers (e.g. "人民币人民币美元") still reveal the primary currency.
      const counts: Array<[string, number]> = [
        ['CNY', cnyCount],
        ['HKD', hkdCount],
        ['USD', usdCount],
      ];
      counts.sort((a, b) => b[1] - a[1]);
      currency = counts[0][0];
    }
    // A mixed-currency column header line is not the report unit line.
    if (currencies.size > 1) continue;
    // "（以百万计…）" style unit-only headers (currency stated in column headers).
    const scaleOnly = t.match(/(?:以|按)(千|百萬|百万|萬|万)[计計]/);
    if (scaleOnly && !unitLabel) {
      const mag = scaleOnly[1];
      if (/千/.test(mag)) unitScale = 1e3;
      else if (/百萬|百万/.test(mag)) unitScale = 1e6;
      else unitScale = 1e4;
      const ccyWord =
        currency === 'USD' ? '美元' : currency === 'HKD' ? '港元' : currency === 'CNY' ? '人民币' : '';
      unitLabel = `${ccyWord}${mag === '百萬' ? '百万' : mag}元`;
      continue;
    }
    const unitMatch = t.match(
      /(人民幣|人民币|港元|港幣|美元|美金)?(千|百萬|百万|萬|万)?(美元|港元|港幣|元)/
    );
    if (unitMatch && !unitLabel) {
      const prefix = unitMatch[1] || '';
      const mag = unitMatch[2] || '';
      const base = unitMatch[3] || '';
      if (/千/.test(mag)) unitScale = 1e3;
      else if (/百萬|百万/.test(mag)) unitScale = 1e6;
      else if (/萬|万/.test(mag)) unitScale = 1e4;
      else unitScale = 1;
      unitLabel = `${prefix}${mag}${base}`;
    }
  }

  // English reports: "Expressed in RMB", "RMB'000", "Amounts in millions" ...
  if (!currency || !unitLabel) {
    for (const line of allLines) {
      const en = normalizePdfCjk(line.text.replace(/\u00a0/g, ' ')).replace(/\s+/g, ' ').trim();
      if (!en || en.length > 120) continue;
      if (!currency) {
        if (/\b(?:RMB|Renminbi|CNY)\b/i.test(en)) currency = 'CNY';
        else if (/\b(?:HK\$|HKD)\b/i.test(en)) currency = 'HKD';
        else if (/\b(?:US\$|USD)\b/i.test(en)) currency = 'USD';
      }
      if (!unitLabel) {
        const m = en.match(
          /\b(RMB|US\$|USD|HK\$|HKD|CNY)[’']?(000|thousands?|millions?|billions?)\b/i
        );
        const m2 = !m ? en.match(/\bin\s+(thousands?|millions?|billions?)\b/i) : null;
        const scaleWord = (m ? m[2] : m2?.[1] || '').toLowerCase();
        if (scaleWord) {
          const mag = /000|thousand/.test(scaleWord)
            ? '千元'
            : /million/.test(scaleWord)
            ? '百万元'
            : '十亿元';
          if (mag === '千元') unitScale = 1e3;
          else if (mag === '百万元') unitScale = 1e6;
          else unitScale = 1e9;
          const ccyWord =
            currency === 'USD' ? '美元' : currency === 'HKD' ? '港元' : currency === 'CNY' ? '人民币' : '';
          unitLabel = `${ccyWord}${mag}`;
        }
      }
      if (currency && unitLabel) break;
    }
  }
  return { currency, unitLabel, unitScale };
}

function detectColumnLabels(allLines: PdfLine[]): { currentLabel: string; priorLabel: string } {
  for (const line of allLines) {
    const t = line.text.replace(/\s+/g, ' ');
    if (/截至.*止/.test(t)) continue;
    const arabicMatches = Array.from(t.matchAll(/(?:19|20)\d{2}/g));
    if (arabicMatches.length >= 2) {
      const first = arabicMatches[0];
      const second = arabicMatches[1];
      const between = t.slice((first.index ?? 0) + first[0].length, second.index ?? 0);
      // Skip fiscal-year labels such as "2025/2026中期报告" and year ranges.
      if (/[/\-–—]/.test(between)) continue;
      const uniq = Array.from(new Set(arabicMatches.map((m) => m[0]))).sort((a, b) => Number(b) - Number(a));
      if (uniq.length >= 2) return { currentLabel: `${uniq[0]}年`, priorLabel: `${uniq[1]}年` };
    }
    const cn = t.match(/[零〇一二三四五六七八九十]{2,4}年/g);
    if (cn && cn.length >= 2) {
      const years = Array.from(
        new Set(
          cn
            .map((x) => cnNumber(x.replace(/年$/, '')))
            .filter((n): n is number => n != null && n >= 1990 && n <= 2100)
        )
      ).sort((a, b) => b - a);
      if (years.length >= 2) return { currentLabel: `${years[0]}年`, priorLabel: `${years[1]}年` };
    }
  }
  return { currentLabel: '本期', priorLabel: '上期' };
}

function anchorMatchThreshold(anchors: number[]): number {
  if (anchors.length < 2) return 60;
  let minGap = Infinity;
  for (let i = 1; i < anchors.length; i++) {
    const gap = anchors[i] - anchors[i - 1];
    if (gap > 0) minGap = Math.min(minGap, gap);
  }
  if (!Number.isFinite(minGap) || minGap <= 0) return 60;
  return Math.max(18, Math.min(55, minGap * 0.48));
}

function nearestAnchorIndex(center: number, anchors: number[], threshold: number): number {
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < anchors.length; i++) {
    const dist = Math.abs(center - anchors[i]);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return bestDist <= threshold ? best : -1;
}

const CURRENCY_TOKEN_RE =
  /^(?:(?:人民幣|人民币)(?:千元|百万元|百萬元|千|百萬|百万|萬|万|元)?|(?:港元|港幣|美元|美金)(?:千元|百万元|百萬元|千|百萬|百万|萬|万|元)?|RMB|CNY|HKD|USD|US\$|HK\$)$/i;

function tokenCurrency(raw: string): string | null {
  const s = normalizePdfCjk(raw).replace(/\s+/g, '').replace(/[’']/g, "'").trim();
  if (/^(?:RMB|CNY)(?:'?000|thousands?|millions?)?$/i.test(s)) return 'CNY';
  if (/^(?:HK\$|HKD)(?:'?000|thousands?|millions?)?$/i.test(s)) return 'HKD';
  if (/^(?:US\$|USD)(?:'?000|thousands?|millions?)?$/i.test(s)) return 'USD';
  if (!CURRENCY_TOKEN_RE.test(s)) return null;
  if (/人民幣|人民币|RMB|CNY/i.test(s)) return 'CNY';
  if (/港元|港幣|HKD|HK\$/i.test(s)) return 'HKD';
  if (/美元|美金|USD|US\$/i.test(s)) return 'USD';
  return null;
}

/** Map each numeric value anchor to the currency label positioned above it (if mixed-currency columns exist). */
function detectAnchorCurrencies(lines: PdfLine[], anchors: number[]): Array<string | null> {
  const none = anchors.map(() => null);
  if (anchors.length < 2) return none;
  const threshold = anchorMatchThreshold(anchors);
  for (const line of lines.slice(0, 60)) {
    const curTokens: Array<{ currency: string; center: number }> = [];
    for (const t of line.tokens) {
      const currency = tokenCurrency(t.str);
      if (currency) curTokens.push({ currency, center: t.x + t.w / 2 });
    }
    if (curTokens.length < 2) continue;
    if (new Set(curTokens.map((c) => c.currency)).size < 2) continue;
    const mapped: Array<string | null> = anchors.map(() => null);
    let mappedCount = 0;
    for (const c of curTokens) {
      const idx = nearestAnchorIndex(c.center, anchors, threshold);
      if (idx >= 0 && mapped[idx] == null) {
        mapped[idx] = c.currency;
        mappedCount++;
      }
    }
    if (mappedCount >= 2) return mapped;
  }
  return none;
}

function tokenYear(raw: string): number | null {
  const s = normalizePdfCjk(raw).trim().replace(/\s+/g, '');
  const arabic = s.match(/^((?:19|20)\d{2})年?$/);
  if (arabic) return Number(arabic[1]);
  const cn = s.match(/^([零〇一二三四五六七八九十]{2,4})年?$/);
  if (!cn) return null;
  const n = cnNumber(cn[1]);
  return n != null && n >= 1990 && n <= 2100 ? n : null;
}

/** Map each numeric value anchor to the column's year label (current vs prior orientation). */
function detectAnchorYears(lines: PdfLine[], anchors: number[]): Array<number | null> {
  const none = anchors.map(() => null);
  if (anchors.length < 2) return none;
  const threshold = anchorMatchThreshold(anchors);
  for (const line of lines.slice(0, 80)) {
    const yearTokens: Array<{ year: number; center: number }> = [];
    for (const t of line.tokens) {
      const year = tokenYear(t.str);
      if (year != null) yearTokens.push({ year, center: t.x + t.w / 2 });
    }
    if (yearTokens.length < 2) continue;
    const mapped: Array<number | null> = anchors.map(() => null);
    let mappedCount = 0;
    for (const y of yearTokens) {
      const idx = nearestAnchorIndex(y.center, anchors, threshold);
      if (idx >= 0 && mapped[idx] == null) {
        mapped[idx] = y.year;
        mappedCount++;
      }
    }
    if (mappedCount >= 2) return mapped;
  }
  return none;
}

const WRAPPED_END_RE =
  /(?:的|和|及|與|与|或|以|、|，|,|（|\(|「|-|－|号|號|╱|\/|及╱或|\b(?:the|and|or|of|to|for|in|on|with|from|by|at|as|that|which|through|including|excluding|before|after))$/i;
const STRONG_CONTINUATION_RE = /^(?:[）)」]|填列|號填列|号填列|的|有关|有關|收到|支付|流量|[a-z])/;

function joinLabelParts(parts: string[]): string {
  let out = '';
  for (const part of parts) {
    const s = part.trim();
    if (!s) continue;
    if (!out) {
      out = s;
      continue;
    }
    const last = out.slice(-1);
    const first = s[0];
    const needSpace = /[A-Za-z0-9)\]]/.test(last) && /[A-Za-z0-9(]/.test(first);
    out += (needSpace ? ' ' : '') + s;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function classifyRow(label: string, indent: number, hasValues: boolean): FinancialStatementRow['kind'] {
  if (!hasValues) return 'heading';
  const l = label.replace(/\s+/g, '');
  if (
    /^(總資產|總負債|總權益|總計|合計|總額|淨額|淨值|毛利|經營溢利|經營盈利|除稅前|除稅後|期內虧損|期內溢利|年度盈利|年度虧損|股東應佔|母公司擁有人應佔|全面收益總額|資產總額|負債總額|權益總額|流動資產總值|非流動資產總值|流動負債總額|非流動負債總額)$/.test(
      l
    ) ||
    /(總計|總額|淨額|淨值|總資產|總負債|總權益|毛利|經營溢利|經營盈利|除稅前|除稅後|全面收益總額)$/.test(l)
  ) {
    return 'subtotal';
  }
  if (indent === 0 && /應佔|以下各方|其中/.test(l) === false) return 'item';
  return 'item';
}

interface ColumnContext {
  anchors: number[];
  selectedCols: number[];
  valueAnchorStart: number;
}

function buildColumnContext(
  lines: PdfLine[],
  pageWidth: number,
  columnMode: 'rightmost' | 'leftmost',
  extraHeaderText: string,
  fallbackAnchors: number[] = []
): ColumnContext {
  const anchorSamples: AnchorSample[] = [];
  for (const line of lines) {
    if (isHeaderNoise(line.text)) continue;
    for (const t of line.tokens) {
      if (t.x + t.w < pageWidth * 0.33) continue;
      const parsed = parseNumberToken(t.str);
      if (!parsed.isValue) continue;
      anchorSamples.push({ right: t.x + t.w, x: t.x, noteLike: isNoteLikeToken(t.str) });
    }
  }
  let anchors = clusterAnchors(anchorSamples);
  if (anchors.length === 0 && fallbackAnchors.length > 0) anchors = fallbackAnchors;
  const headerText = `${lines
    .slice(0, 20)
    .map((l) => l.text.replace(/\s+/g, ''))
    .join(' ')} ${extraHeaderText}`;
  const prcDualColumns =
    anchors.length === 4 &&
    (headerText.match(/合併|合并/g) || []).length >= 2 &&
    (headerText.match(/公司/g) || []).length >= 2;
  const anchorCurrencies = detectAnchorCurrencies(lines, anchors);
  const anchorYears = detectAnchorYears(lines, anchors);
  let availableCols = anchors.map((_, i) => i);
  if (anchorCurrencies.some((c) => c != null)) {
    const counts = new Map<string, number>();
    for (const c of anchorCurrencies) {
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    }
    let dominant: string | null = null;
    let best = 0;
    for (const [ccy, count] of counts) {
      if (count > best) {
        best = count;
        dominant = ccy;
      }
    }
    if (dominant && best >= 2) {
      const filtered = availableCols.filter(
        (i) => anchorCurrencies[i] == null || anchorCurrencies[i] === dominant
      );
      if (filtered.length >= 2) availableCols = filtered;
    }
  }
  let selectedCols: number[];
  if (columnMode === 'leftmost') {
    selectedCols = anchors.map((_, i) => i).slice(0, 2);
  } else if (prcDualColumns) {
    selectedCols = [0, 2];
  } else if (availableCols.length >= 3) {
    // For multi-period HK results announcements (3M + 9M / 3M + 6M),
    // the right-most two primary-currency columns are the cumulative (YTD) figures.
    selectedCols = availableCols.slice(availableCols.length - 2);
  } else {
    selectedCols = availableCols;
  }
  if (selectedCols.length === 2) {
    const y0 = anchorYears[selectedCols[0]];
    const y1 = anchorYears[selectedCols[1]];
    if (y0 != null && y1 != null && y0 !== y1 && y0 < y1) {
      // Some announcements list prior period before current period (or after a
      // USD translation column); always map the later year to current.
      selectedCols = [selectedCols[1], selectedCols[0]];
    }
  }
  const valueAnchorStart = selectedCols.length > 0 ? anchors[selectedCols[0]] : Infinity;
  return { anchors, selectedCols, valueAnchorStart };
}

export function parseStatementPages(
  pages: PdfPage[],
  statement: StatementType,
  columnMode: 'rightmost' | 'leftmost' = 'rightmost'
): FinancialStatementRow[] {
  const pageLineGroups: PdfLine[][] = pages.map((p) => {
    // Skip repeated running headers above the statement heading on each page.
    const start = statementHeadingStart(p.lines);
    return p.lines.slice(start);
  });
  const lines = pageLineGroups.flat();
  if (lines.length === 0) return [];

  const pageWidth = pages[0].width;
  const extraHeaderText = pages
    .slice(0, 2)
    .flatMap((p) => p.lines.slice(0, 20))
    .map((l) => l.text.replace(/\s+/g, ''))
    .join(' ');
  // Global fallback anchors for sparse continuation pages.
  const globalSamples: AnchorSample[] = [];
  for (const line of lines) {
    if (isHeaderNoise(line.text)) continue;
    for (const t of line.tokens) {
      if (t.x + t.w < pageWidth * 0.33) continue;
      const parsed = parseNumberToken(t.str);
      if (!parsed.isValue) continue;
      globalSamples.push({ right: t.x + t.w, x: t.x, noteLike: isNoteLikeToken(t.str) });
    }
  }
  const globalAnchors = clusterAnchors(globalSamples);
  const contexts = pageLineGroups.map((pageLines) =>
    buildColumnContext(pageLines, pageWidth, columnMode, extraHeaderText, globalAnchors)
  );

  const rows: Array<FinancialStatementRow & { __x0?: number }> = [];

  const pushRow = (row: FinancialStatementRow & { __x0?: number }, x0?: number) => {
    if (x0 != null) row.__x0 = x0;
    rows.push(row);
  };

  for (let pageIdx = 0; pageIdx < pageLineGroups.length; pageIdx++) {
    const { anchors, selectedCols, valueAnchorStart } = contexts[pageIdx];
    const noteAnchorStart = anchors.length > 0 ? anchors[0] : Infinity;
    const pageLines = pageLineGroups[pageIdx];
    let leftMargin = Infinity;
  for (const line of pageLines) {
    const fullText = line.text;
    if (!fullText) continue;
    if (isHeaderNoise(fullText)) continue;
    // Repeated page header with company name (e.g. "JD.com, Inc." / "阿里巴巴集团控股有限公司").
    if (
      !line.tokens.some((t) => parseNumberToken(t.str).isValue) &&
      /(?:有限公司|股份有限公司|Limited|Ltd\.?|Inc\.?|Corporation|Corp\.?)[.,]?\s*$/i.test(fullText.trim())
    ) {
      continue;
    }

    const valueTokens: Array<{ token: PdfToken; value: number | null; col: number }> = [];
    const noteTokens: PdfToken[] = [];
    const labelTokens: PdfToken[] = [];
    const lineHasValueColumn =
      anchors.length > 0 &&
      line.tokens.some((t) => {
        const parsed = parseNumberToken(t.str);
        return (
          parsed.isValue &&
          selectedCols.some((ci) => Math.abs(t.x + t.w - anchors[ci]) <= 15)
        );
      });

    for (const t of line.tokens) {
      const parsed = parseNumberToken(t.str);
      const rawToken = t.str.trim();
      // Note reference (e.g. "4", "43(a)", "五、") sits between the label and the first
      // value column; only treat as a note on lines that actually have value columns,
      // so numeric fragments inside wrapped label lines stay in the label.
      if (
        lineHasValueColumn &&
        (/^[0-9]{1,3}(?:\([a-z]\))?[,;]?$/i.test(rawToken) ||
          /^[一二三四五六七八九十百零〇0-9]+、$/.test(rawToken)) &&
        t.x > 90 &&
        t.x + t.w >= noteAnchorStart - 115 &&
        t.x + t.w < noteAnchorStart - 10
      ) {
        noteTokens.push(t);
        continue;
      }
      if (parsed.isValue && anchors.length > 0) {
        let matched = false;
        for (let ci = 0; ci < anchors.length; ci++) {
          if (Math.abs(t.x + t.w - anchors[ci]) <= 15) {
            matched = true;
            const pos = selectedCols.indexOf(ci);
            if (pos >= 0) {
              valueTokens.push({ token: t, value: parsed.value, col: pos });
            } else {
              // Non-selected column (e.g. single-period or company column): ignore
              valueTokens.push({ token: t, value: parsed.value, col: -1 });
            }
            break;
          }
        }
        if (matched) continue;
      }
      // Numeric token not at anchor -> keep in label only if it is not a pure year/header token
      labelTokens.push(t);
    }

    const label = joinTokens(labelTokens);
    const hasValues = valueTokens.length > 0;

    // Pure page number or empty label lines
    if (!label && !hasValues) continue;
    if (!label && hasValues) {
      // Announcement rows without a label (e.g. a total row printed below a breakdown).
      let current: number | null = null;
      let prior: number | null = null;
      for (const vt of valueTokens) {
        if (vt.col === 0) current = vt.value;
        else if (vt.col === 1) prior = vt.value;
      }
      pushRow({
        label: '',
        noteRef: noteTokens.length ? joinTokens(noteTokens) : null,
        current,
        prior,
        indent: 0,
        kind: 'subtotal',
      });
      continue;
    }
    if (/^[0-9]{1,3}$/.test(label) && !hasValues) continue;

    const labelX0 = line.tokens.find((t) => labelTokens.includes(t))?.x ?? line.x0;
    if (hasValues) leftMargin = Math.min(leftMargin, labelX0);

    if (!hasValues) {
      // Keep no-value lines as heading rows; wrapped label fragments are merged into
      // the next valued row below.
      pushRow(
        {
          label,
          noteRef: noteTokens.length ? joinTokens(noteTokens) : null,
          current: null,
          prior: null,
          indent: 0,
          kind: 'heading',
        },
        labelX0
      );
      continue;
    }

    // Merge wrapped label fragments (e.g. "投资收益（损失以「-」号" + "填列）") into
    // the current valued row. Only trailing no-value rows since the last valued row
    // are candidates, so real section headings with values after them stay separate.
    let rowLabel = label;
    let rowIndent = 0;
    if (rows.length > 0 && rows[rows.length - 1].kind === 'heading') {
      let pendingStart = rows.length;
      while (pendingStart > 0 && rows[pendingStart - 1].kind === 'heading') pendingStart--;
      const pending = rows.slice(pendingStart);
      const strongContinuation = STRONG_CONTINUATION_RE.test(label);
      const lastPendingLabel = pending.length > 0 ? pending[pending.length - 1].label.replace(/\s+/g, '') : '';
      const hasIndentEvidence = pending.some(
        (r) => r.__x0 != null && r.__x0 <= labelX0 - 4
      );
      const canWrap =
        strongContinuation ||
        WRAPPED_END_RE.test(lastPendingLabel) ||
        (/[)）]$/.test(lastPendingLabel) && pending.length >= 2);
      let mergedCount = 0;
      if (hasIndentEvidence && canWrap) {
        // Wrapped continuations are indented one level deeper than the first line
        // (e.g. first line x=79, continuation x=87). Include same/indented trailing
        // fragments plus at most one preceding first-line fragment; stop before
        // earlier same-indent rows so unrelated no-value items are not swallowed.
        let idx = pending.length - 1;
        while (idx >= 0) {
          const px = pending[idx].__x0 ?? labelX0;
          if (px >= labelX0 - 3 && !/[：:]$/.test(pending[idx].label.trim())) {
            mergedCount++;
            idx--;
          } else {
            break;
          }
        }
        if (idx >= 0) {
          const px = pending[idx].__x0 ?? labelX0;
          if (px < labelX0 - 3 && !/[：:]$/.test(pending[idx].label.trim())) {
            mergedCount++;
          }
        }
      } else if (strongContinuation) {
        // "填列）" / "的现金净额" / "流量净额" etc. strongly indicate the current line
        // finishes a wrapped label.
        let idx = pending.length - 1;
        while (idx >= 0 && !/[：:]$/.test(pending[idx].label.trim())) {
          mergedCount++;
          idx--;
        }
      } else if (lastPendingLabel) {
        let idx = pending.length - 1;
        while (
          idx >= 0 &&
          WRAPPED_END_RE.test(pending[idx].label.replace(/\s+/g, '')) &&
          !/[：:]$/.test(pending[idx].label.trim())
        ) {
          mergedCount++;
          idx--;
        }
      }
      if (mergedCount > 0) {
        const taken = pending.slice(pending.length - mergedCount);
        rowLabel = joinLabelParts([...taken.map((r) => r.label), label]);
        rows.splice(pendingStart + pending.length - mergedCount, mergedCount);
      } else {
        rowIndent = 1;
      }
    }

    let current: number | null = null;
    let prior: number | null = null;
    for (const vt of valueTokens) {
      if (vt.col === 0) current = vt.value;
      else if (vt.col === 1) prior = vt.value;
    }
    if (selectedCols.length === 1 && valueTokens.length === 1) {
      // Only one column present: treat as current
      current = valueTokens.find((v) => v.col === 0)?.value ?? valueTokens[0].value;
    }

    const indent = hasValues && leftMargin < Infinity ? (labelX0 > leftMargin + 8 ? 1 : 0) : 0;
    const noteRef = noteTokens.length ? joinTokens(noteTokens) : null;
    const kind = classifyRow(rowLabel, indent, true);
    pushRow(
      {
        label: rowLabel,
        noteRef,
        current,
        prior,
        indent: rowIndent || indent,
        kind,
      },
      labelX0
    );
  }
  }

  for (const r of rows) delete r.__x0;
  return rows;
}

interface StatementRun {
  kind: StatementType;
  combinedIncome: boolean;
  pages: PdfPage[];
}

function pageContentScores(page: PdfPage): Record<StatementType, number> {
  const scores: Record<StatementType, number> = { income: 0, balance: 0, cashflow: 0 };
  for (const line of page.lines) {
    if (isHeaderNoise(line.text)) continue;
    const label = line.tokens
      .filter((t) => t.x < page.width * 0.6)
      .map((t) => t.str.replace(/\s+/g, ''))
      .join('');
    if (!label || label.length < 2) continue;
    if (INCOME_CONTENT_MARKER_RE.test(label) || /^(?:每股|其他全面收益|全面收益|净利润|淨利潤|年度利润|年度虧損|本期利润|本期虧損)/.test(label)) {
      scores.income++;
    }
    if (/(?:资产|資產|负债|負債|权益|權益|股本|储备|儲備|保留盈利|非控股权益)/.test(label)) {
      scores.balance++;
    }
    if (
      /(?:经营活动|經營活動|投资活动|投資活動|筹资活动|籌資活動|融资活动|融資活動|现金流入|现金流出|現金流入|現金流出|现金及现金等价物增加|现金及现金等价物减少)/.test(
        label
      )
    ) {
      scores.cashflow++;
    }
  }
  return scores;
}

function effectivePageHeadingInfo(page: PdfPage): StatementHeadingInfo | null {
  const info = pageHeading(page);
  if (!info) return null;
  const scores = pageContentScores(page);
  const own = scores[info.kind];
  if (own <= 1) {
    const other = (['income', 'balance', 'cashflow'] as const)
      .filter((k) => k !== info.kind)
      .map((k) => ({ kind: k, score: scores[k] }))
      .sort((a, b) => b.score - a.score)[0];
    // Some announcements repeat the wrong running heading on a continuation page
    // (e.g. JD's equity page printed "经营状况表"); rely on the actual content.
    if (other && other.score >= 3 && other.score - own >= 3) {
      return { kind: other.kind, combinedIncome: false };
    }
  }
  return info;
}

function firstDataRowLabel(page: PdfPage): string | null {
  for (const line of page.lines) {
    if (isHeaderNoise(line.text)) continue;
    const valueTokens = line.tokens.filter((t) => {
      const parsed = parseNumberToken(t.str);
      return parsed.isValue && !isNoteLikeToken(t.str);
    });
    if (valueTokens.length < 2) continue;
    const firstValX = Math.min(...valueTokens.map((t) => t.x));
    const label = joinTokens(line.tokens.filter((t) => t.x < firstValX - 2))
      .replace(/\s+/g, '');
    if (!label || /^[\d.,()\-]+$/.test(label)) continue;
    return label;
  }
  return null;
}

function collectStatementRuns(pages: PdfPage[]): StatementRun[] {
  const runs: StatementRun[] = [];
  let i = 0;
  while (i < pages.length) {
    const info = effectivePageHeadingInfo(pages[i]);
    if (!info) {
      i++;
      continue;
    }
    const run: StatementRun = {
      kind: info.kind,
      combinedIncome: info.combinedIncome,
      pages: [pages[i]],
    };
    const firstLabel = firstDataRowLabel(pages[i]);
    let j = i + 1;
    while (j < pages.length) {
      const next = effectivePageHeadingInfo(pages[j]);
      if (next && next.kind === run.kind && next.combinedIncome === run.combinedIncome) {
        // Adjacent supplementary table repeating the same first line item
        // (e.g. JD's free-cash-flow reconciliation after the cash flow statement)
        // starts a new run instead of duplicating the main statement rows.
        const nextLabel = firstDataRowLabel(pages[j]);
        if (firstLabel && nextLabel && firstLabel === nextLabel) break;
        run.pages.push(pages[j]);
        j++;
        continue;
      }
      if (!next) {
        const topText = pages[j].lines
          .slice(0, 3)
          .map((l) => l.text.replace(/\s+/g, ''))
          .join(' ');
        const isContinuationMarker = /[（(](?:續|续)[）)]/.test(topText);
        const looksLikeNotesOrNewSection =
          /附註|附注|Notes?\b|管理層|管理层|董事會|董事会|獨立|独立|審閱|审阅|重大事项|重大事項/i.test(topText);
        let contentContinuation = false;
        if (!isContinuationMarker && !looksLikeNotesOrNewSection) {
          const scores = pageContentScores(pages[j]);
          const own = scores[run.kind];
          const maxOther = Math.max(
            ...(['income', 'balance', 'cashflow'] as const)
              .filter((k) => k !== run.kind)
              .map((k) => scores[k])
          );
          contentContinuation = own >= 3 && own >= maxOther;
        }
        if (isContinuationMarker || contentContinuation) {
          run.pages.push(pages[j]);
          j++;
          continue;
        }
      }
      break;
    }
    runs.push(run);
    i = j;
  }
  return runs;
}

const INCOME_CONTENT_MARKER_RE =
  /^(?:收益|收入|營業收入|营业收入|营业额|營業額|總收益|总收益|销售成本|銷售成本|营业成本|營業成本|毛利|毛损|毛損|经营溢利|經營溢利|经营亏损|經營虧損|经营利润|經營利潤|营业利润|營業利潤|除税前|除稅前|除所得税前|除所得稅前|所得税|所得稅|利息收入|利息淨收入|利息净收入|手续费|手續費|保费|保費|保费收入|保費收入|保险收益|保險收益|投资收益|投資收益|其他收益|其他收入|溢利|盈利|淨溢利|净溢利|税项|稅項|开支|開支|费用|費用|成本|Revenue|Turnover|Cost of sales|Gross profit|Operating profit|Profit before tax|Interest income|Net interest income|Fee and commission|Premium)/i;

function runHasIncomeContent(run: StatementRun): boolean {
  let markers = 0;
  for (const page of run.pages) {
    for (const line of page.lines) {
      if (isHeaderNoise(line.text)) continue;
      const label = line.tokens
        .filter((t) => t.x < page.width * 0.55)
        .map((t) => t.str.replace(/\s+/g, ''))
        .join('');
      if (INCOME_CONTENT_MARKER_RE.test(label)) markers++;
    }
  }
  return markers >= 2;
}

function statementRunScore(run: StatementRun): number {
  let valuedLines = 0;
  for (const page of run.pages) {
    for (const line of page.lines) {
      if (isHeaderNoise(line.text)) continue;
      const hasValue = line.tokens.some((t) => {
        const parsed = parseNumberToken(t.str);
        return parsed.isValue && !isNoteLikeToken(t.str);
      });
      if (hasValue) valuedLines++;
    }
  }
  return valuedLines + run.pages.length * 2;
}

function selectStatementPages(pages: PdfPage[]): Record<StatementType, PdfPage[]> {
  const runs = collectStatementRuns(pages);
  const selected: Record<StatementType, PdfPage[]> = { income: [], balance: [], cashflow: [] };
  for (const kind of ['income', 'balance', 'cashflow'] as StatementType[]) {
    let candidates = runs.filter((r) => r.kind === kind);
    if (kind === 'income') {
      // "综合全面收益表" without "损益" is only used when it actually contains P&L
      // lines (combined statement) and no explicit P&L statement exists.
      candidates = candidates.filter((r) => !r.combinedIncome || runHasIncomeContent(r));
    }
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => {
      const bonus = (r: StatementRun) => (kind === 'income' && !r.combinedIncome ? 3 : 0);
      return statementRunScore(b) + bonus(b) - (statementRunScore(a) + bonus(a));
    });
    selected[kind] = candidates[0].pages;
  }
  return selected;
}

export async function parseHkFinancialPdf(
  pdfData: Uint8Array
): Promise<ParsedFinancialReport> {
  const pages = await extractPages(pdfData);
  const statementPages = selectStatementPages(pages);

  const result: Record<StatementType, FinancialStatementRow[]> = {
    income: [],
    balance: [],
    cashflow: [],
  };
  const allLinesForMeta: PdfLine[] = [];
  for (const kind of ['income', 'balance', 'cashflow'] as StatementType[]) {
    const pgs = statementPages[kind];
    if (pgs.length === 0) continue;
    for (const p of pgs) for (const l of p.lines) allLinesForMeta.push(l);
    result[kind] = parseStatementPages(pgs, kind);
  }

  const parsedKinds = (Object.keys(result) as StatementType[]).filter((k) => result[k].length >= 4);
  if (parsedKinds.length === 0) {
    throw new Error('未在 PDF 中定位到可解析的三大报表（可能为扫描件或非标准排版）');
  }
  // Statements that failed to locate: leave empty but don't crash the whole report
  const meta = detectUnitAndCurrency(allLinesForMeta);
  const cols = detectColumnLabels(allLinesForMeta);
  const adjusted = parseAdjustedReconciliation(pages);
  return {
    currency: meta.currency,
    unitLabel: toSimplified(meta.unitLabel),
    unitScale: meta.unitScale,
    currentLabel: toSimplified(cols.currentLabel),
    priorLabel: toSimplified(cols.priorLabel),
    statements: {
      income: simplifyRows(result.income),
      balance: simplifyRows(result.balance),
      cashflow: simplifyRows(result.cashflow),
    },
    adjusted: simplifyRows(adjusted.rows),
    adjustedFound: adjusted.found,
  };
}
