import type { FxRateMap, StockDetailResponse } from './types.js';

export const FALLBACK_FX_RATES: FxRateMap = {
  CNY_HKD: 1.075,
  HKD_CNY: 0.93,
  USD_HKD: 7.78,
  HKD_USD: 0.1285,
  USD_CNY: 7.24,
  CNY_USD: 0.1381,
};

/**
 * Convert an amount from `fromCurrency` to `toCurrency` using live or fallback FX rates.
 */
export function convertCurrency(
  amount: number,
  fromCurrency: string | null | undefined,
  toCurrency: string | null | undefined,
  fxRates: FxRateMap = FALLBACK_FX_RATES
): number {
  const from = (fromCurrency || '').toUpperCase();
  const to = (toCurrency || '').toUpperCase();
  if (!from || !to || from === to) return amount;

  const directKey = `${from}_${to}`;
  if (fxRates[directKey] && fxRates[directKey] > 0) {
    return amount * fxRates[directKey];
  }
  const inverseKey = `${to}_${from}`;
  if (fxRates[inverseKey] && fxRates[inverseKey] > 0) {
    return amount / fxRates[inverseKey];
  }
  if (FALLBACK_FX_RATES[directKey]) {
    return amount * FALLBACK_FX_RATES[directKey];
  }
  if (FALLBACK_FX_RATES[inverseKey]) {
    return amount / FALLBACK_FX_RATES[inverseKey];
  }
  return amount;
}

/**
 * Calculate Forward PE = Latest Price / Consensus EPS (converted to price currency).
 * Returns null if EPS <= 0 or inputs are missing.
 */
export function computeForwardPe(
  latestPrice: number | null | undefined,
  priceCurrency: string | null | undefined,
  eps: number | null | undefined,
  epsCurrency: string | null | undefined,
  fxRates: FxRateMap = FALLBACK_FX_RATES
): number | null {
  if (latestPrice == null || eps == null || latestPrice <= 0 || eps <= 0) {
    return null;
  }
  const epsInPriceCcy = convertCurrency(eps, epsCurrency, priceCurrency, fxRates);
  if (epsInPriceCcy <= 0) return null;
  const pe = latestPrice / epsInPriceCcy;
  return Number.isFinite(pe) && pe > 0 && pe < 5000 ? Number(pe.toFixed(2)) : null;
}

/**
 * Calculate upside % = (targetPrice / latestPrice) - 1.
 */
export function computeUpsidePct(
  latestPrice: number | null | undefined,
  priceCurrency: string | null | undefined,
  targetPrice: number | null | undefined,
  targetCurrency: string | null | undefined,
  fxRates: FxRateMap = FALLBACK_FX_RATES
): number | null {
  if (latestPrice == null || targetPrice == null || latestPrice <= 0 || targetPrice <= 0) {
    return null;
  }
  const targetInPriceCcy = convertCurrency(targetPrice, targetCurrency || priceCurrency, priceCurrency, fxRates);
  const upside = targetInPriceCcy / latestPrice - 1;
  return Number.isFinite(upside) ? Number(upside.toFixed(4)) : null;
}

/**
 * 打开详情页时抓取一次的实时行情字段（腾讯行情），用于刷新价格、市值与价格相关估值指标。
 */
export interface LiveQuoteSnapshot {
  latestPrice?: number | null;
  prevClose?: number | null;
  totalShares?: number | null;
  marketCap?: number | null;
  floatMarketCap?: number | null;
  peTtm?: number | null;
  priceDate?: string | null;
}

/**
 * 把一次实时行情快照应用到个股详情：更新最新价、昨收价、总市值、流通市值，
 * 并按最新价重算各财年的 PE一致预期 与 一致预期目标价上涨空间。
 * 不修改历史图表序列（仍保持日频收盘价口径）。
 */
export function applyLiveQuoteToDetail(
  detail: StockDetailResponse,
  quote: LiveQuoteSnapshot
): StockDetailResponse {
  const oldStock = detail.stock;
  const quotePrice =
    quote.latestPrice != null && Number.isFinite(quote.latestPrice) && quote.latestPrice > 0
      ? quote.latestPrice
      : null;
  const oldPrice =
    oldStock.latestPrice != null && Number.isFinite(oldStock.latestPrice) && oldStock.latestPrice > 0
      ? oldStock.latestPrice
      : null;
  const price = quotePrice ?? oldPrice ?? null;
  const totalShares = quote.totalShares ?? oldStock.totalShares ?? null;

  let marketCap = quote.marketCap ?? null;
  if (marketCap == null && quotePrice != null && totalShares != null) {
    marketCap = quotePrice * totalShares;
  }
  if (marketCap == null) marketCap = oldStock.marketCap ?? null;

  let floatMarketCap = quote.floatMarketCap ?? null;
  if (
    floatMarketCap == null &&
    quotePrice != null &&
    oldPrice != null &&
    oldStock.floatMarketCap != null &&
    oldStock.floatMarketCap > 0
  ) {
    // 未直接返回流通市值时，按流通股本不变的假设随最新价同比例换算
    floatMarketCap = (oldStock.floatMarketCap * quotePrice) / oldPrice;
  }
  if (floatMarketCap == null) floatMarketCap = oldStock.floatMarketCap ?? null;

  const stock = {
    ...oldStock,
    latestPrice: price,
    prevClose: quote.prevClose ?? oldStock.prevClose ?? null,
    priceDate: quote.priceDate ?? oldStock.priceDate ?? null,
    totalShares,
    marketCap,
    floatMarketCap,
    peTtm: quote.peTtm ?? oldStock.peTtm ?? null,
  };

  const fiscalYears =
    quotePrice != null
      ? detail.fiscalYears.map((fy) => ({
          ...fy,
          forwardPe: computeForwardPe(
            quotePrice,
            stock.priceCurrency,
            fy.eps,
            fy.epsCurrency,
            detail.fxRates
          ),
          upsidePct:
            fy.targetPriceMean != null
              ? computeUpsidePct(
                  quotePrice,
                  stock.priceCurrency,
                  fy.targetPriceMean,
                  stock.priceCurrency,
                  detail.fxRates
                )
              : fy.upsidePct,
        }))
      : detail.fiscalYears;

  return {
    ...detail,
    stock,
    fiscalYears,
    liveQuote: {
      latestPrice: stock.latestPrice ?? null,
      prevClose: stock.prevClose ?? null,
      priceDate: stock.priceDate ?? null,
    },
  };
}

/**
 * Estimate implied net profit (in base currency units, e.g., CNY yuan) from EPS * totalShares
 * when native net profit is unavailable (e.g., A-share EastMoney consensus).
 */
export function computeImpliedNetProfit(
  eps: number | null | undefined,
  totalShares: number | null | undefined
): number | null {
  if (eps == null || totalShares == null || totalShares <= 0) {
    return null;
  }
  const val = eps * totalShares;
  return Number.isFinite(val) ? val : null;
}

export function getCurrencyUnitZh(currency: string | null | undefined): string {
  const c = (currency || 'CNY').toUpperCase();
  if (c === 'CNY' || c === 'RMB') return '元';
  if (c === 'HKD') return '港元';
  if (c === 'USD') return '美元';
  if (c === 'EUR') return '欧元';
  if (c === 'GBP') return '英镑';
  if (c === 'JPY') return '日元';
  return c;
}

export function getCurrencyNameZh(currency: string | null | undefined): string {
  const c = (currency || 'CNY').toUpperCase();
  if (c === 'CNY' || c === 'RMB') return '人民币';
  if (c === 'HKD') return '港元';
  if (c === 'USD') return '美元';
  if (c === 'EUR') return '欧元';
  if (c === 'GBP') return '英镑';
  if (c === 'JPY') return '日元';
  if (c === 'SGD') return '新加坡元';
  if (c === 'TWD') return '新台币';
  return c;
}

export function getMarketFlagEmoji(market: string): string {
  if (market === 'CN') return '🇨🇳';
  if (market === 'HK') return '🇭🇰';
  if (market === 'US') return '🇺🇸';
  return market;
}

export function formatSourceLabel(source: string | null | undefined): string {
  switch (source) {
    case 'eastmoney':
      return '东方财富';
    case 'eastmoney_report':
      return '东方财富研报';
    case 'eastmoney_hk_rating':
      return '东方财富(内资)';
    case 'etnet':
      return '经济通';
    case 'thsc':
      return '同花顺';
    case 'yahoo':
      return '雅虎财经';
    case 'finnhub':
      return 'Finnhub';
    default:
      return source || '—';
  }
}

/**
 * Format consensus net profit strictly in the company's reporting currency (记账本位币).
 * Uses 亿 for |value| >= 1e8, and 万 for |value| < 1e8.
 * Example: CNY 836.28e8 -> "836.28 亿元", CNY 4520.5e4 -> "4520.50 万元", HKD 120e8 -> "120.00 亿港元".
 */
export function formatNetProfitByCurrency(
  value: number | null | undefined,
  currency: string | null | undefined = 'CNY'
): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  const unit = getCurrencyUnitZh(currency);
  if (abs >= 1e8) {
    return `${sign}${(abs / 1e8).toFixed(2)} 亿${unit}`;
  }
  return `${sign}${(abs / 1e4).toFixed(2)} 万${unit}`;
}

/**
 * Format EPS strictly to 2 decimal places in the company's reporting currency (记账本位币).
 */
export function formatEpsByCurrency(
  value: number | null | undefined,
  currency: string | null | undefined = 'CNY'
): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(2)} ${getCurrencyUnitZh(currency)}`;
}

export function formatPriceByCurrency(
  value: number | null | undefined,
  currency: string | null | undefined = 'CNY'
): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(2)} ${getCurrencyUnitZh(currency)}`;
}

export function formatMoneyCompact(value: number | null | undefined, currency = 'CNY'): string {
  return formatNetProfitByCurrency(value, currency);
}
