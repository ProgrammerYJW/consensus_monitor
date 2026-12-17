import * as cheerio from 'cheerio';
import crypto from 'node:crypto';
import type { BrokerEventRecord, RatingChangeType } from '../../shared/types.js';
import { normalizeSymbol } from '../../shared/presets.js';
import { httpRequest, sleep } from '../http/client.js';

/**
 * 同花顺港股 F10 投资评级页（服务端渲染 HTML）：
 *   https://basic.10jqka.com.cn/HK1357/rating.html
 * 表头：日期 | 机构名称 | 最新评级 | 同机构前次评级 | 目标价(港元) | 较上期变化
 * 覆盖机构比 etnet / 东财港股 F10 广（含华泰证券、华泰金融(HK)、中信证券、浙商证券等），
 * 但不含研报标题、分析师姓名与 PDF 链接。
 */

export const THS_HK_RATING_BASE = 'https://basic.10jqka.com.cn';

export function thsHkCode(symbolRaw: string): string {
  const symbol = normalizeSymbol('HK', symbolRaw);
  const n = parseInt(symbol, 10);
  return Number.isFinite(n) ? String(n).padStart(4, '0') : symbol;
}

export function thsHkRatingUrl(symbolRaw: string): string {
  return `${THS_HK_RATING_BASE}/HK${thsHkCode(symbolRaw)}/rating.html`;
}

function parseNum(raw: string): number | null {
  const s = (raw || '').replace(/,/g, '').replace(/\s+/g, '').trim();
  if (!s || s === '--' || s === '-' || s === 'N/A') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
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

export function inferHkRatingChangeFromLabels(
  curr: string | null | undefined,
  prev: string | null | undefined
): RatingChangeType {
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

function normalizeOrgKey(name: string): string {
  return name
    .replace(/股份|有限|责任|公司|证券|研究|所/g, '')
    .replace(/[（(](?:香港|中国)[）)]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

export function parseThsHkRatingHtml(symbolRaw: string, html: string): BrokerEventRecord[] {
  const symbol = normalizeSymbol('HK', symbolRaw);
  const now = new Date().toISOString();
  const $ = cheerio.load(html);
  const events: BrokerEventRecord[] = [];
  const seen = new Set<string>();

  $('table').each((_ti, tbl) => {
    const rows: string[][] = [];
    $(tbl)
      .find('tr')
      .each((_ri, tr) => {
        const cells: string[] = [];
        $(tr)
          .find('th, td')
          .each((_ci, cell) => {
            cells.push(
              $(cell)
                .text()
                .replace(/\u00a0/g, ' ')
                .replace(/\s+/g, ' ')
                .trim()
            );
          });
        if (cells.length > 0) rows.push(cells);
      });
    if (rows.length < 2) return;
    const head = rows[0].join('|');
    if (!(head.includes('日期') && head.includes('机构名称') && head.includes('最新评级'))) return;

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const publishDate = (row[0] || '').trim();
      const brokerName = (row[1] || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(publishDate) || !brokerName) continue;
      const ratingRaw = (row[2] || '').trim();
      const prevRaw = (row[3] || '').trim();
      const rating = ratingRaw && ratingRaw !== '--' ? ratingRaw : null;
      const prevRating = prevRaw && prevRaw !== '--' ? prevRaw : null;
      const targetPriceRaw = parseNum(row[4] || '');
      const targetPrice = targetPriceRaw != null && targetPriceRaw > 0 ? targetPriceRaw : null;

      const orgKey = normalizeOrgKey(brokerName) || brokerName;
      const uidKey = `${symbol}|${publishDate}|${orgKey}`;
      if (seen.has(uidKey)) continue;
      seen.add(uidKey);
      const hash = crypto.createHash('sha1').update(uidKey).digest('hex').slice(0, 12);

      const titleParts = [`${brokerName} 港股机构评级：${rating ?? '覆盖跟踪'}`];
      if (targetPrice != null) titleParts.push(`目标价 ${targetPrice.toFixed(2)} 港元`);
      if (prevRating && rating && prevRating !== rating) titleParts.push(`前次 ${prevRating}`);

      events.push({
        eventUid: `thsc:${symbol}:${hash}`,
        market: 'HK',
        symbol,
        stockName: null,
        brokerName,
        publishDate,
        title: titleParts.join(' · '),
        rating,
        ratingChange: inferHkRatingChangeFromLabels(rating, prevRating),
        fiscalYear: null,
        epsForecast: null,
        netProfit: null,
        targetPrice,
        currency: 'HKD',
        reportUrl: thsHkRatingUrl(symbol),
        pdfUrl: null,
        source: 'thsc',
        createdAt: now,
      });
    }
  });

  events.sort((a, b) => b.publishDate.localeCompare(a.publishDate));
  return events;
}

export async function fetchThsHkRatings(symbolRaw: string): Promise<BrokerEventRecord[]> {
  const symbol = normalizeSymbol('HK', symbolRaw);
  const url = thsHkRatingUrl(symbol);
  const res = await httpRequest(url, {
    headers: { Referer: 'https://basic.10jqka.com.cn/' },
    timeoutMs: 15000,
    retries: 2,
    cacheTtlMs: 30 * 60 * 1000,
  });
  if (res.status !== 200) {
    throw new Error(`THS HK rating HTTP ${res.status} for HK ${symbol}`);
  }
  return parseThsHkRatingHtml(symbol, res.text('utf-8'));
}

// ---------------------------------------------------------------------------
// 同花顺 A 股免费机构评级（vis.10jqka.com.cn）
//   https://vis.10jqka.com.cn/free/jgpj/index/stockCode/600519/ctime/-12
// 表头：评级时间 | 股票代码 | 股票名称 | 最新评级 | 评级变化 | 机构名称 |
//       现价 | 目标价 | 上涨空间 | 研究报告
// 覆盖近一年最多约 9 页（20 条/页），比东财研报流收录的机构更广
// （含华创、中信建投、浙商、国泰海通等），含评级变化与目标价，无原始 PDF。
// ---------------------------------------------------------------------------

export const THS_VIS_BASE = 'https://vis.10jqka.com.cn';
const THS_CN_RATING_BASE = `${THS_VIS_BASE}/free/jgpj/index/stockCode`;

export function thsCnRatingUrl(symbolRaw: string): string {
  const symbol = normalizeSymbol('CN', symbolRaw);
  return `${THS_CN_RATING_BASE}/${symbol}`;
}

export function parseThsCnTotalPages(html: string): number {
  let max = 1;
  const re = /pageNum\/(\d+)\/curPage\/\d+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

function resolveThsCnPublishDate(raw: string, now: Date): string | null {
  const s = raw.replace(/\u00a0/g, ' ').replace(/\s+/g, '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})月(\d{1,2})日$/);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const nowMonth = now.getMonth() + 1;
  const nowDay = now.getDate();
  // The page only renders month/day; within the last-12-months window,
  // a month/day later than today belongs to the previous calendar year.
  const year = month > nowMonth || (month === nowMonth && day > nowDay) ? now.getFullYear() - 1 : now.getFullYear();
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function mapThsCnRatingChange(raw: string): RatingChangeType {
  const s = (raw || '').trim();
  if (!s || /^[-—]+$/.test(s)) return 'unknown';
  if (/首次|新增|新进|首次覆盖/.test(s)) return 'initiate';
  if (/调高|上调|提高|调升|升级/.test(s)) return 'upgrade';
  if (/调低|下调|降低|调降|降级/.test(s)) return 'downgrade';
  if (/维持|保持不变|保持在/.test(s)) return 'maintain';
  if (/不变/.test(s)) return 'maintain';
  return 'unknown';
}

export function parseThsCnRatingHtml(
  symbolRaw: string,
  html: string,
  now: Date = new Date()
): BrokerEventRecord[] {
  const symbol = normalizeSymbol('CN', symbolRaw);
  const createdAt = now.toISOString();
  const $ = cheerio.load(html);
  const events: BrokerEventRecord[] = [];
  const seen = new Set<string>();
  const fallbackUrl = thsCnRatingUrl(symbol);

  $('table').each((_ti, tbl) => {
    const headText = $(tbl).text();
    if (!(headText.includes('评级时间') && headText.includes('机构名称'))) return;

    $(tbl)
      .find('tr')
      .each((_ri, tr) => {
        const cls = $(tr).attr('class') || '';
        if (cls.includes('detailbox')) return;
        const tds = $(tr).find('td');
        if (tds.length < 10) return;

        const cells: string[] = [];
        tds.each((_ci, td) => {
          cells.push(
            $(td)
              .text()
              .replace(/\u00a0/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
          );
        });

        const publishDate = resolveThsCnPublishDate(cells[0] || '', now);
        const brokerName = (cells[5] || '').trim();
        if (!publishDate || !brokerName) return;
        if (cells[1] && cells[1].trim() !== symbol) return;

        const ratingRaw = (cells[3] || '').trim();
        const rating = ratingRaw && !/^[-—]+$/.test(ratingRaw) ? ratingRaw : null;
        const changeRaw = (cells[4] || '').trim();
        const targetPriceRaw = parseNum(cells[7] || '');
        const targetPrice = targetPriceRaw != null && targetPriceRaw > 0 ? targetPriceRaw : null;
        const href = $(tr).find('a.viewzy').attr('href') || '';
        const reportUrl =
          href && !/^javascript:/i.test(href) ? new URL(href, THS_VIS_BASE).toString() : fallbackUrl;

        const orgKey = normalizeOrgKey(brokerName) || brokerName;
        const uidKey = `${symbol}|${publishDate}|${orgKey}`;
        if (seen.has(uidKey)) return;
        seen.add(uidKey);
        const hash = crypto.createHash('sha1').update(uidKey).digest('hex').slice(0, 12);

        const titleParts = [`${brokerName} A股机构评级：${rating ?? '覆盖跟踪'}`];
        if (changeRaw && !/^[-—]+$/.test(changeRaw)) {
          titleParts[0] += `（${changeRaw}）`;
        }
        if (targetPrice != null) titleParts.push(`目标价 ${targetPrice.toFixed(2)} 元`);

        events.push({
          eventUid: `thsc:${symbol}:${hash}`,
          market: 'CN',
          symbol,
          stockName: null,
          brokerName,
          publishDate,
          title: titleParts.join(' · '),
          rating,
          ratingChange: mapThsCnRatingChange(changeRaw),
          fiscalYear: null,
          epsForecast: null,
          netProfit: null,
          targetPrice,
          currency: 'CNY',
          reportUrl,
          pdfUrl: null,
          source: 'thsc',
          createdAt,
        });
      });
  });

  events.sort((a, b) => b.publishDate.localeCompare(a.publishDate));
  return events;
}

export async function fetchThsCnRatings(
  symbolRaw: string,
  now: Date = new Date()
): Promise<BrokerEventRecord[]> {
  const symbol = normalizeSymbol('CN', symbolRaw);
  const base = `${thsCnRatingUrl(symbol)}/ctime/-12`;
  const fetchPage = (url: string) =>
    httpRequest(url, {
      headers: { Referer: 'https://www.10jqka.com.cn/' },
      timeoutMs: 15000,
      retries: 2,
      cacheTtlMs: 30 * 60 * 1000,
    });

  const first = await fetchPage(base);
  if (first.status !== 200) {
    throw new Error(`THS CN rating HTTP ${first.status} for CN ${symbol}`);
  }
  const firstHtml = first.text('utf-8');
  const totalPages = Math.min(parseThsCnTotalPages(firstHtml), 40);
  const collected = new Map<string, BrokerEventRecord>();
  for (const ev of parseThsCnRatingHtml(symbol, firstHtml, now)) {
    collected.set(ev.eventUid, ev);
  }

  for (let page = 2; page <= totalPages; page++) {
    try {
      const res = await fetchPage(`${base}/pageNum/${totalPages}/curPage/${page}`);
      if (res.status !== 200) break;
      for (const ev of parseThsCnRatingHtml(symbol, res.text('utf-8'), now)) {
        if (!collected.has(ev.eventUid)) collected.set(ev.eventUid, ev);
      }
      await sleep(80);
    } catch {
      // Keep partial results if a later page fails transiently.
      break;
    }
  }

  return Array.from(collected.values()).sort((a, b) => b.publishDate.localeCompare(a.publishDate));
}
