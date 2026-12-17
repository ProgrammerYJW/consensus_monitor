import type { ForecastRecord, StockRecord } from '../../shared/types.js';
import { normalizeSymbol } from '../../shared/presets.js';
import { httpRequest, randomDelay } from '../http/client.js';
import { todayDateString, type AdapterSyncResult } from './types.js';

interface CrumbCache {
  proxy: string;
  cookie: string;
  crumb: string;
  expiresAt: number;
}

let crumbCache: CrumbCache | null = null;

export async function getYahooCrumb(proxy?: string, forceRefresh = false): Promise<{ cookie: string; crumb: string }> {
  const proxyKey = (proxy || '').trim();
  if (!forceRefresh && crumbCache && crumbCache.proxy === proxyKey && crumbCache.expiresAt > Date.now()) {
    return { cookie: crumbCache.cookie, crumb: crumbCache.crumb };
  }

  // Step 1: Visit fc.yahoo.com to obtain Set-Cookie
  const r1 = await httpRequest('https://fc.yahoo.com', {
    proxy: proxyKey || undefined,
    timeoutMs: 12000,
    retries: 1,
  });
  const setCookie = r1.headers['set-cookie'] || '';
  const cookie = setCookie
    .split(/,(?=\s*[A-Za-z0-9_-]+=)/)
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');

  // Step 2: Exchange cookie for crumb
  const r2 = await httpRequest('https://query1.finance.yahoo.com/v1/test/getcrumb', {
    proxy: proxyKey || undefined,
    headers: cookie ? { Cookie: cookie } : {},
    timeoutMs: 12000,
    retries: 1,
  });
  if (r2.status !== 200) {
    throw new Error(`Yahoo getcrumb HTTP ${r2.status} (请检查代理设置)`);
  }
  const crumb = r2.text('utf-8').trim();
  if (!crumb || crumb.includes('<html')) {
    throw new Error('Yahoo crumb 无效，请检查代理连通性');
  }

  crumbCache = {
    proxy: proxyKey,
    cookie,
    crumb,
    expiresAt: Date.now() + 25 * 60 * 1000,
  };
  return { cookie, crumb };
}

export async function testYahooConnectivity(proxy?: string): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const t0 = Date.now();
  try {
    await getYahooCrumb(proxy, true);
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      message: 'Yahoo Finance 代理连通正常（成功获取 crumb）',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

interface YahooQuoteSummary {
  quoteSummary?: {
    result?: Array<{
      price?: {
        shortName?: string;
        longName?: string;
        currency?: string;
        regularMarketPrice?: { raw?: number };
        regularMarketPreviousClose?: { raw?: number };
        marketCap?: { raw?: number };
      };
      defaultKeyStatistics?: {
        sharesOutstanding?: { raw?: number };
      };
      financialData?: {
        targetHighPrice?: { raw?: number };
        targetLowPrice?: { raw?: number };
        targetMeanPrice?: { raw?: number };
        numberOfAnalystOpinions?: { raw?: number };
        financialCurrency?: string;
      };
      earningsTrend?: {
        trend?: Array<{
          period?: string;
          endDate?: string;
          earningsEstimate?: {
            avg?: { raw?: number };
            numberOfAnalysts?: { raw?: number };
          };
          revenueEstimate?: {
            avg?: { raw?: number };
            numberOfAnalysts?: { raw?: number };
          };
        }>;
      };
    }>;
  };
}

export function parseYahooSummary(
  symbolRaw: string,
  payload: YahooQuoteSummary,
  snapshotDate: string
): { stock: StockRecord | null; forecasts: ForecastRecord[] } {
  const symbol = normalizeSymbol('US', symbolRaw);
  const res = payload?.quoteSummary?.result?.[0];
  if (!res) return { stock: null, forecasts: [] };

  const now = new Date().toISOString();
  const ccy = res.financialData?.financialCurrency || res.price?.currency || 'USD';
  const priceCcy = res.price?.currency || 'USD';

  const stock: StockRecord = {
    market: 'US',
    symbol,
    secucode: `${symbol}.US`,
    name: res.price?.shortName || res.price?.longName || symbol,
    priceCurrency: priceCcy,
    latestPrice: res.price?.regularMarketPrice?.raw ?? null,
    prevClose: res.price?.regularMarketPreviousClose?.raw ?? null,
    totalShares: res.defaultKeyStatistics?.sharesOutstanding?.raw ?? null,
    marketCap: res.price?.marketCap?.raw ?? null,
    priceDate: snapshotDate,
    updatedAt: now,
  };

  const forecasts: ForecastRecord[] = [];
  const trends = res.earningsTrend?.trend || [];
  let refFy = new Date().getFullYear();

  for (const t of trends) {
    // Annual periods only ('0y', '+1y')
    if (t.period !== '0y' && t.period !== '+1y') continue;
    const endDate = t.endDate || null;
    const fy = endDate && /^\d{4}/.test(endDate) ? Number(endDate.slice(0, 4)) : refFy;
    if (t.period === '0y') refFy = fy;

    const epsAvg = t.earningsEstimate?.avg?.raw;
    const analysts = t.earningsEstimate?.numberOfAnalysts?.raw ?? null;
    if (typeof epsAvg === 'number' && Number.isFinite(epsAvg)) {
      forecasts.push({
        market: 'US',
        symbol,
        fiscalYear: fy,
        periodEnd: endDate,
        isActual: false,
        metric: 'eps',
        value: Number(epsAvg.toFixed(4)),
        currency: ccy,
        analystCount: analysts,
        source: 'yahoo',
        snapshotDate,
        updatedAt: now,
      });
    }

    const revAvg = t.revenueEstimate?.avg?.raw;
    if (typeof revAvg === 'number' && Number.isFinite(revAvg)) {
      forecasts.push({
        market: 'US',
        symbol,
        fiscalYear: fy,
        periodEnd: endDate,
        isActual: false,
        metric: 'revenue',
        value: revAvg,
        currency: ccy,
        analystCount: t.revenueEstimate?.numberOfAnalysts?.raw ?? analysts,
        source: 'yahoo',
        snapshotDate,
        updatedAt: now,
      });
    }
  }

  const fd = res.financialData;
  if (fd?.targetMeanPrice?.raw) {
    forecasts.push({
      market: 'US',
      symbol,
      fiscalYear: refFy,
      isActual: false,
      metric: 'target_price_mean',
      value: fd.targetMeanPrice.raw,
      currency: priceCcy,
      analystCount: fd.numberOfAnalystOpinions?.raw ?? null,
      source: 'yahoo',
      snapshotDate,
      updatedAt: now,
    });
  }
  if (fd?.targetHighPrice?.raw) {
    forecasts.push({
      market: 'US',
      symbol,
      fiscalYear: refFy,
      isActual: false,
      metric: 'target_price_high',
      value: fd.targetHighPrice.raw,
      currency: priceCcy,
      analystCount: fd.numberOfAnalystOpinions?.raw ?? null,
      source: 'yahoo',
      snapshotDate,
      updatedAt: now,
    });
  }
  if (fd?.targetLowPrice?.raw) {
    forecasts.push({
      market: 'US',
      symbol,
      fiscalYear: refFy,
      isActual: false,
      metric: 'target_price_low',
      value: fd.targetLowPrice.raw,
      currency: priceCcy,
      analystCount: fd.numberOfAnalystOpinions?.raw ?? null,
      source: 'yahoo',
      snapshotDate,
      updatedAt: now,
    });
  }

  return { stock, forecasts };
}

export async function syncYahooUS(
  symbols: string[],
  proxy?: string,
  onProgress?: (done: number, total: number, current: string) => void
): Promise<AdapterSyncResult> {
  const unique = Array.from(new Set(symbols.map((s) => normalizeSymbol('US', s))));
  const stocks: StockRecord[] = [];
  const forecasts: ForecastRecord[] = [];
  const warnings: string[] = [];
  const snapshotDate = todayDateString();

  if (unique.length === 0) {
    return { stocks, forecasts, brokerEvents: [], warnings };
  }

  let { cookie, crumb } = await getYahooCrumb(proxy);

  for (let i = 0; i < unique.length; i++) {
    const sym = unique[i];
    try {
      const fetchOnce = async () => {
        const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
          sym
        )}?modules=earningsTrend,defaultKeyStatistics,financialData,price&crumb=${encodeURIComponent(crumb)}`;
        return httpRequest(url, {
          proxy: proxy || undefined,
          headers: cookie ? { Cookie: cookie } : {},
          timeoutMs: 15000,
          retries: 1,
        });
      };

      let res = await fetchOnce();
      if (res.status === 401 || res.status === 403) {
        ({ cookie, crumb } = await getYahooCrumb(proxy, true));
        res = await fetchOnce();
      }
      if (res.status !== 200) {
        throw new Error(`HTTP ${res.status}`);
      }
      const parsed = parseYahooSummary(sym, res.json<YahooQuoteSummary>(), snapshotDate);
      if (parsed.stock) stocks.push(parsed.stock);
      forecasts.push(...parsed.forecasts);
    } catch (err) {
      warnings.push(`美股 ${sym} (Yahoo) 采集失败：${err instanceof Error ? err.message : String(err)}`);
    }
    onProgress?.(i + 1, unique.length, sym);
    if (i + 1 < unique.length) {
      await randomDelay(300, 600);
    }
  }

  return { stocks, forecasts, brokerEvents: [], warnings };
}
