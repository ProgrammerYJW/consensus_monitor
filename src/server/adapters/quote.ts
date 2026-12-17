import type { FxRateMap, Market, StockRecord } from '../../shared/types.js';
import { FALLBACK_FX_RATES } from '../../shared/valuation.js';
import { httpRequest, sleep } from '../http/client.js';
import { todayDateString } from './types.js';

const TENCENT_QT_URL = 'http://qt.gtimg.cn/q=';

export function toTencentCode(market: Market, symbol: string, secucode?: string | null): string | null {
  if (market === 'HK') {
    return `hk${symbol.padStart(5, '0')}`;
  }
  if (market === 'US') {
    return `us${symbol.trim().toUpperCase()}`;
  }
  if (market === 'CN') {
    if (secucode) {
      const upper = secucode.toUpperCase();
      if (upper.endsWith('.SH')) return `sh${symbol}`;
      if (upper.endsWith('.SZ')) return `sz${symbol}`;
      if (upper.endsWith('.BJ')) return `bj${symbol}`;
    }
    if (symbol.startsWith('6')) return `sh${symbol}`;
    if (symbol.startsWith('0') || symbol.startsWith('3')) return `sz${symbol}`;
    if (symbol.startsWith('8') || symbol.startsWith('4') || symbol.startsWith('9')) return `bj${symbol}`;
    return `sh${symbol}`;
  }
  return null;
}

function toNum(v: string | undefined): number | null {
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

export function parseTencentQuoteLines(text: string, priceDate: string): StockRecord[] {
  const now = new Date().toISOString();
  const records: StockRecord[] = [];

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('v_')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const prefix = line.slice(2, eqIdx).toLowerCase(); // e.g. sh600519 / hk00700
    const body = line.slice(eqIdx + 1).replace(/^"/, '').replace(/";?$/, '');
    if (!body) continue;

    const parts = body.split('~');
    if (parts.length < 46) continue;

    const market: Market = prefix.startsWith('hk')
      ? 'HK'
      : prefix.startsWith('us')
      ? 'US'
      : 'CN';
    const symbol =
      market === 'HK'
        ? prefix.slice(2).padStart(5, '0')
        : market === 'US'
        ? prefix.slice(2).toUpperCase()
        : prefix.slice(2).padStart(6, '0');
    const name = parts[1]?.trim() || symbol;
    const latestPrice = toNum(parts[3]);
    const prevClose = toNum(parts[4]);
    const peTtm = toNum(parts[39]);
    const totalMvYi = toNum(parts[45]); // 亿元 / 亿港元 / 亿美元
    const marketCap = totalMvYi != null ? totalMvYi * 1e8 : null;
    const floatMvYi = toNum(parts[44]); // 流通市值（亿元 / 亿港元 / 亿美元）
    const floatMarketCap = floatMvYi != null ? floatMvYi * 1e8 : null;

    let totalShares: number | null = null;
    let priceCurrency = market === 'HK' ? 'HKD' : market === 'US' ? 'USD' : 'CNY';

    if (market === 'CN') {
      totalShares = toNum(parts[72]) ?? (marketCap && latestPrice ? marketCap / latestPrice : null);
      if (parts[82] && /^[A-Z]{3}$/.test(parts[82])) priceCurrency = parts[82];
    } else if (market === 'HK') {
      totalShares = toNum(parts[69]) ?? (marketCap && latestPrice ? marketCap / latestPrice : null);
      if (parts[75] && /^[A-Z]{3}$/.test(parts[75])) priceCurrency = parts[75];
    } else {
      totalShares = toNum(parts[62]) ?? (marketCap && latestPrice ? marketCap / latestPrice : null);
      priceCurrency = 'USD';
    }

    records.push({
      market,
      symbol,
      secucode:
        market === 'HK'
          ? `${symbol}.HK`
          : market === 'US'
          ? `${symbol}.US`
          : `${symbol}.${prefix.slice(0, 2).toUpperCase()}`,
      name,
      priceCurrency,
      latestPrice,
      prevClose,
      totalShares,
      marketCap,
      floatMarketCap,
      peTtm,
      priceDate,
      updatedAt: now,
    });
  }

  return records;
}

export async function fetchTencentQuotesBatch(
  targets: Array<{ market: Market; symbol: string; secucode?: string | null }>
): Promise<StockRecord[]> {
  const codes = Array.from(
    new Set(
      targets
        .map((t) => toTencentCode(t.market, t.symbol, t.secucode))
        .filter((c): c is string => Boolean(c))
    )
  );
  if (codes.length === 0) return [];

  const priceDate = todayDateString();
  const batchSize = 500;
  const results: StockRecord[] = [];

  for (let i = 0; i < codes.length; i += batchSize) {
    const slice = codes.slice(i, i + batchSize);
    const res = await httpRequest(`${TENCENT_QT_URL}${slice.join(',')}`, {
      timeoutMs: 12000,
      retries: 2,
    });
    if (res.status === 200) {
      const text = res.text('gbk');
      results.push(...parseTencentQuoteLines(text, priceDate));
    }
    if (i + batchSize < codes.length) {
      await sleep(150);
    }
  }

  return results;
}

/**
 * Fetch live FX reference rates from open.er-api.com (free, no key) with graceful fallback.
 */
export async function fetchReferenceFxRates(): Promise<FxRateMap> {
  try {
    const res = await httpRequest('https://open.er-api.com/v6/latest/USD', {
      timeoutMs: 8000,
      retries: 1,
      cacheTtlMs: 6 * 60 * 60 * 1000,
    });
    if (res.status !== 200) return { ...FALLBACK_FX_RATES };
    const data = res.json<{ rates?: Record<string, number> }>();
    const cny = data?.rates?.CNY;
    const hkd = data?.rates?.HKD;
    if (cny && hkd && cny > 0 && hkd > 0) {
      return {
        USD_CNY: Number(cny.toFixed(4)),
        CNY_USD: Number((1 / cny).toFixed(4)),
        USD_HKD: Number(hkd.toFixed(4)),
        HKD_USD: Number((1 / hkd).toFixed(4)),
        CNY_HKD: Number((hkd / cny).toFixed(4)),
        HKD_CNY: Number((cny / hkd).toFixed(4)),
      };
    }
  } catch {
    // Graceful fallback
  }
  return { ...FALLBACK_FX_RATES };
}
