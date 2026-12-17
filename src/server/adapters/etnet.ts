import * as cheerio from 'cheerio';
import crypto from 'node:crypto';
import type {
  BrokerEventRecord,
  ForecastRecord,
  RatingChangeType,
  StockRecord,
} from '../../shared/types.js';
import { normalizeSymbol } from '../../shared/presets.js';
import { httpRequest, randomDelay } from '../http/client.js';
import { todayDateString, type AdapterSyncResult } from './types.js';

const ETNET_PROFIT_URL = 'https://www.etnet.com.hk/www/sc/stocks/realtime/quote_profit.php';

function parseNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/,/g, '').replace(/\s+/g, '').trim();
  if (!cleaned || cleaned === '--' || cleaned === '-' || cleaned === 'N/A') return null;
  // Handle negative values wrapped in parentheses e.g. (123.4)
  const negMatch = cleaned.match(/^\(([\d.]+)\)$/);
  const val = negMatch ? -Number(negMatch[1]) : Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

function detectCurrency(headerText: string, fallback = 'HKD'): string {
  if (headerText.includes('人民币') || headerText.includes('RMB') || headerText.includes('CNY')) return 'CNY';
  if (headerText.includes('美元') || headerText.includes('USD')) return 'USD';
  if (headerText.includes('港元') || headerText.includes('港币') || headerText.includes('HKD')) return 'HKD';
  if (headerText.includes('欧元') || headerText.includes('EUR')) return 'EUR';
  if (headerText.includes('英镑') || headerText.includes('GBP')) return 'GBP';
  return fallback;
}

function detectProfitScale(headerText: string): number {
  if (headerText.includes('百万')) return 1e6;
  if (headerText.includes('千')) return 1e3;
  if (headerText.includes('亿')) return 1e8;
  return 1e6; // etnet default is millions
}

function detectPerShareScale(headerText: string): number {
  if (headerText.includes('分') || headerText.includes('仙') || headerText.toLowerCase().includes('cent')) {
    return 0.01;
  }
  return 1;
}

function parseDdMmYyyy(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
}

function inferHkRatingChange(rating: string): RatingChangeType {
  if (!rating) return 'unknown';
  if (rating.includes('上调')) return 'upgrade';
  if (rating.includes('下调')) return 'downgrade';
  if (rating.includes('首予') || rating.includes('首次')) return 'initiate';
  return 'unknown';
}

export interface EtnetParseOutput {
  stockName: string | null;
  forecasts: ForecastRecord[];
  brokerEvents: BrokerEventRecord[];
}

export function parseEtnetProfitHtml(
  symbolRaw: string,
  html: string,
  snapshotDate: string
): EtnetParseOutput {
  const symbol = normalizeSymbol('HK', symbolRaw);
  const now = new Date().toISOString();
  const $ = cheerio.load(html);

  // Try extracting stock name from page title or quote header
  let stockName: string | null = null;
  const headerName = $('#QuoteNameA, .QuoteNameA, h1').first().text().trim();
  if (headerName) {
    stockName =
      headerName
        .replace(/^\d{4,5}\s+/, '')
        .replace(/\s*\(?\d{4,5}\.HK\)?/i, '')
        .trim() || null;
  }
  if (!stockName) {
    const titleText = $('title').text();
    const m = titleText.match(/^\s*([^\s-–—|]+)\s+\(?\d{4,5}\)?/);
    if (m) stockName = m[1].trim();
  }

  const forecasts: ForecastRecord[] = [];
  const brokerEvents: BrokerEventRecord[] = [];
  const brokerCountByYear = new Map<number, Set<string>>();
  const targetPrices: Array<{ value: number; currency: string; fy: number }> = [];

  $('table').each((_idx, tbl) => {
    const rows: string[][] = [];
    $(tbl)
      .find('tr')
      .each((_rIdx, tr) => {
        const cells: string[] = [];
        $(tr)
          .find('th, td')
          .each((_cIdx, cell) => {
            cells.push($(cell).text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim());
          });
        if (cells.length > 0) rows.push(cells);
      });

    if (rows.length < 2) return;
    const header = rows[0];
    const headerJoin = header.join(' ');

    // Table A: 综合盈利预测 (Consensus Summary) — has 财政年度 & 纯利 & 最高/最低, NO 证券商
    if (
      headerJoin.includes('财政年度') &&
      headerJoin.includes('纯利') &&
      (headerJoin.includes('最高') || headerJoin.includes('每股资产净值')) &&
      !headerJoin.includes('证券商')
    ) {
      const profitHdr = header[1] || '';
      const epsHdr = header[2] || '';
      const dpsHdr = header[3] || '';
      const profitCcy = detectCurrency(profitHdr, 'HKD');
      const profitScale = detectProfitScale(profitHdr);
      const epsCcy = detectCurrency(epsHdr, profitCcy);
      const epsScale = detectPerShareScale(epsHdr);
      const dpsScale = detectPerShareScale(dpsHdr);

      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const fyMatch = (row[0] || '').match(/(\d{4})/);
        if (!fyMatch) continue;
        const fy = Number(fyMatch[1]);

        const npRaw = parseNumber(row[1]);
        const epsRaw = parseNumber(row[2]);
        const dpsRaw = parseNumber(row[3]);

        if (npRaw !== null) {
          forecasts.push({
            market: 'HK',
            symbol,
            fiscalYear: fy,
            periodEnd: `${fy}-12-31`,
            isActual: false,
            metric: 'net_profit',
            value: Number((npRaw * profitScale).toFixed(2)),
            currency: profitCcy,
            source: 'etnet',
            snapshotDate,
            updatedAt: now,
          });
        }
        if (epsRaw !== null) {
          forecasts.push({
            market: 'HK',
            symbol,
            fiscalYear: fy,
            periodEnd: `${fy}-12-31`,
            isActual: false,
            metric: 'eps',
            value: Number((epsRaw * epsScale).toFixed(4)),
            currency: epsCcy,
            source: 'etnet',
            snapshotDate,
            updatedAt: now,
          });
        }
        if (dpsRaw !== null) {
          forecasts.push({
            market: 'HK',
            symbol,
            fiscalYear: fy,
            periodEnd: `${fy}-12-31`,
            isActual: false,
            metric: 'dps',
            value: Number((dpsRaw * dpsScale).toFixed(4)),
            currency: epsCcy,
            source: 'etnet',
            snapshotDate,
            updatedAt: now,
          });
        }
      }
      return;
    }

    // Table B: 盈利预测概览 (Per-Broker Detail) — has 证券商 & 目标价 & 更新日期
    if (headerJoin.includes('证券商') && headerJoin.includes('更新日期')) {
      const profitHdr = header[1] || '';
      const epsHdr = header[2] || '';
      const tpHdr = header.find((h) => h.includes('目标价')) || '';
      const profitCcy = detectCurrency(profitHdr, 'HKD');
      const profitScale = detectProfitScale(profitHdr);
      const epsScale = detectPerShareScale(epsHdr);
      const tpCcy = detectCurrency(tpHdr, 'HKD');

      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const fyMatch = (row[0] || '').match(/(\d{4})/);
        if (!fyMatch) continue;
        const fy = Number(fyMatch[1]);

        const npRaw = parseNumber(row[1]);
        const epsRaw = parseNumber(row[2]);
        const brokerName = (row[4] || '').trim();
        const rating = (row[5] || '').trim();
        const tpRaw = parseNumber(row[6]);

        // Spacer column tolerance: locate the DD/MM/YYYY date anywhere in trailing cells
        let publishDate: string | null = null;
        for (let c = row.length - 1; c >= 6; c--) {
          const parsed = parseDdMmYyyy(row[c] || '');
          if (parsed) {
            publishDate = parsed;
            break;
          }
        }
        if (!brokerName || !publishDate) continue;

        if (!brokerCountByYear.has(fy)) brokerCountByYear.set(fy, new Set());
        brokerCountByYear.get(fy)!.add(brokerName);

        if (tpRaw !== null && tpRaw > 0) {
          targetPrices.push({ value: tpRaw, currency: tpCcy, fy });
        }

        const uidHash = crypto
          .createHash('sha1')
          .update(`etnet|${symbol}|${fy}|${brokerName}|${publishDate}`)
          .digest('hex')
          .slice(0, 16);

        brokerEvents.push({
          eventUid: `etnet:${uidHash}`,
          market: 'HK',
          symbol,
          stockName,
          brokerName,
          publishDate,
          title: `${brokerName} 更新 ${fy} 财年盈利预测`,
          rating: rating || null,
          ratingChange: inferHkRatingChange(rating),
          fiscalYear: fy,
          epsForecast: epsRaw !== null ? Number((epsRaw * epsScale).toFixed(4)) : null,
          netProfit: npRaw !== null ? Number((npRaw * profitScale).toFixed(2)) : null,
          targetPrice: tpRaw,
          currency: profitCcy,
          reportUrl: `${ETNET_PROFIT_URL}?code=${parseInt(symbol, 10)}`,
          source: 'etnet',
          createdAt: now,
        });
      }
    }
  });

  // Backfill analyst_count on consensus forecasts from distinct broker count per fiscal year
  for (const f of forecasts) {
    const brokers = brokerCountByYear.get(f.fiscalYear);
    if (brokers && brokers.size > 0) {
      f.analystCount = brokers.size;
    }
  }

  // Synthesize consensus target_price_mean / high / low from per-broker targets
  if (targetPrices.length > 0) {
    const refFy = Math.min(...targetPrices.map((t) => t.fy));
    const vals = targetPrices.map((t) => t.value);
    const tpCcy = targetPrices[0].currency;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const high = Math.max(...vals);
    const low = Math.min(...vals);

    forecasts.push(
      {
        market: 'HK',
        symbol,
        fiscalYear: refFy,
        isActual: false,
        metric: 'target_price_mean',
        value: Number(mean.toFixed(2)),
        currency: tpCcy,
        analystCount: vals.length,
        source: 'etnet',
        snapshotDate,
        updatedAt: now,
      },
      {
        market: 'HK',
        symbol,
        fiscalYear: refFy,
        isActual: false,
        metric: 'target_price_high',
        value: Number(high.toFixed(2)),
        currency: tpCcy,
        analystCount: vals.length,
        source: 'etnet',
        snapshotDate,
        updatedAt: now,
      },
      {
        market: 'HK',
        symbol,
        fiscalYear: refFy,
        isActual: false,
        metric: 'target_price_low',
        value: Number(low.toFixed(2)),
        currency: tpCcy,
        analystCount: vals.length,
        source: 'etnet',
        snapshotDate,
        updatedAt: now,
      }
    );
  }

  return { stockName, forecasts, brokerEvents };
}

export async function fetchEtnetSingleStock(symbolRaw: string): Promise<EtnetParseOutput> {
  const symbol = normalizeSymbol('HK', symbolRaw);
  const codeInt = parseInt(symbol, 10);
  if (!Number.isFinite(codeInt) || codeInt <= 0) {
    throw new Error(`Invalid HK symbol: ${symbolRaw}`);
  }
  const url = `${ETNET_PROFIT_URL}?code=${codeInt}`;
  const res = await httpRequest(url, {
    timeoutMs: 15000,
    retries: 2,
    cacheTtlMs: 30 * 60 * 1000,
  });
  if (res.status !== 200) {
    throw new Error(`etnet HTTP ${res.status} for HK ${symbol}`);
  }
  return parseEtnetProfitHtml(symbol, res.text('utf-8'), todayDateString());
}

export async function syncEtnetHK(
  symbols: string[],
  concurrency = 3,
  onProgress?: (done: number, total: number, current: string) => void
): Promise<AdapterSyncResult> {
  const unique = Array.from(new Set(symbols.map((s) => normalizeSymbol('HK', s))));
  const now = new Date().toISOString();
  const stocks: StockRecord[] = [];
  const forecasts: ForecastRecord[] = [];
  const brokerEvents: BrokerEventRecord[] = [];
  const warnings: string[] = [];

  let cursor = 0;
  let completed = 0;
  const workerCount = Math.max(1, Math.min(concurrency, unique.length || 1));

  async function worker(): Promise<void> {
    while (cursor < unique.length) {
      const idx = cursor++;
      const sym = unique[idx];
      try {
        const parsed = await fetchEtnetSingleStock(sym);
        if (parsed.stockName) {
          stocks.push({
            market: 'HK',
            symbol: sym,
            secucode: `${sym}.HK`,
            name: parsed.stockName,
            priceCurrency: 'HKD',
            updatedAt: now,
          });
        }
        forecasts.push(...parsed.forecasts);
        brokerEvents.push(...parsed.brokerEvents);
      } catch (err) {
        warnings.push(`港股 ${sym} 采集失败：${err instanceof Error ? err.message : String(err)}`);
      }
      completed++;
      onProgress?.(completed, unique.length, sym);
      if (cursor < unique.length) {
        await randomDelay(250, 500);
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return { stocks, forecasts, brokerEvents, warnings };
}
