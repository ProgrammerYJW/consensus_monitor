import { describe, expect, it } from 'vitest';
import type { StockDetailResponse } from '../src/shared/types.js';
import {
  applyLiveQuoteToDetail,
  computeForwardPe,
  computeImpliedNetProfit,
  computeUpsidePct,
  formatEpsByCurrency,
  formatNetProfitByCurrency,
  formatSourceLabel,
  getCurrencyNameZh,
  getMarketFlagEmoji,
} from '../src/shared/valuation.js';

describe('Valuation, reporting-currency formatting, and label helpers', () => {
  it('converts CNY EPS to HKD when computing HK stock Forward PE', () => {
    const pe = computeForwardPe(351.2, 'HKD', 24.9355, 'CNY', { CNY_HKD: 1.08 });
    expect(pe).toBeCloseTo(13.04, 2);
  });

  it('returns null Forward PE for negative or zero EPS', () => {
    expect(computeForwardPe(100, 'CNY', -1.5, 'CNY')).toBeNull();
    expect(computeForwardPe(100, 'CNY', 0, 'CNY')).toBeNull();
  });

  it('computes upside percentage and implied net profit accurately', () => {
    expect(computeUpsidePct(100, 'HKD', 125, 'HKD')).toBeCloseTo(0.25, 4);
    expect(computeImpliedNetProfit(66.9, 1.25e9)).toBeCloseTo(83625000000, 0);
  });

  it('applies a live quote to price, market caps and price-dependent valuation metrics', () => {
    const detail = {
      stock: {
        market: 'CN',
        symbol: '600519',
        name: '贵州茅台',
        priceCurrency: 'CNY',
        latestPrice: 1500,
        prevClose: 1480,
        totalShares: 1.25e9,
        marketCap: 1.875e12,
        floatMarketCap: 1.2e12,
        priceDate: '2026-12-16',
        updatedAt: '',
      },
      indexBadges: [],
      inWatchlist: false,
      watchlistGroups: [],
      fxRates: {},
      fiscalYears: [
        {
          fiscalYear: 2026,
          isActual: false,
          periodEnd: null,
          eps: 60,
          epsCurrency: 'CNY',
          netProfit: null,
          netProfitEstimated: false,
          netProfitCurrency: null,
          dps: null,
          targetPriceHigh: null,
          targetPriceLow: null,
          targetPriceMean: 1800,
          forwardPe: 25,
          upsidePct: 0.2,
          analystCount: 10,
          ratingBuy: null,
          ratingAdd: null,
          ratingNeutral: null,
          ratingReduce: null,
          ratingSell: null,
          snapshotDate: '2026-12-16',
          source: 'eastmoney',
        },
      ],
      history: [],
      rollingHistory: [],
      changes: [],
      brokerEvents: [],
    } as unknown as StockDetailResponse;

    const next = applyLiveQuoteToDetail(detail, {
      latestPrice: 1800,
      prevClose: 1490,
      totalShares: 1.25e9,
      marketCap: 2.25e12,
      floatMarketCap: 1.44e12,
      priceDate: '2026-12-17',
    });
    expect(next.stock.latestPrice).toBe(1800);
    expect(next.stock.prevClose).toBe(1490);
    expect(next.stock.marketCap).toBe(2.25e12);
    expect(next.stock.floatMarketCap).toBe(1.44e12);
    expect(next.fiscalYears[0].forwardPe).toBe(30);
    expect(next.fiscalYears[0].upsidePct).toBe(0);
    expect(next.liveQuote).toEqual({ latestPrice: 1800, prevClose: 1490, priceDate: '2026-12-17' });

    // Without explicit caps from the quote, derive them from the old caps / shares.
    const derived = applyLiveQuoteToDetail(detail, {
      latestPrice: 1800,
      prevClose: 1490,
      totalShares: 1.25e9,
      priceDate: '2026-12-17',
    });
    expect(derived.stock.marketCap).toBeCloseTo(2.25e12, 0);
    expect(derived.stock.floatMarketCap).toBeCloseTo(1.44e12, 0);
  });

  it('formats consensus net profit in company reporting currency using 亿 (>=1e8) or 万 (<1e8)', () => {
    expect(formatNetProfitByCurrency(836.28e8, 'CNY')).toBe('836.28 亿元');
    expect(formatNetProfitByCurrency(4520.5e4, 'CNY')).toBe('4520.50 万元');
    expect(formatNetProfitByCurrency(-8500e4, 'CNY')).toBe('-8500.00 万元');
    expect(formatNetProfitByCurrency(2267.95e8, 'CNY')).toBe('2267.95 亿元');
    expect(formatNetProfitByCurrency(120.5e8, 'HKD')).toBe('120.50 亿港元');
    expect(formatNetProfitByCurrency(950.25e8, 'USD')).toBe('950.25 亿美元');
  });

  it('formats EPS strictly to 2 decimals in company reporting currency', () => {
    expect(formatEpsByCurrency(66.8979, 'CNY')).toBe('66.90 元');
    expect(formatEpsByCurrency(24.9355, 'CNY')).toBe('24.94 元');
    expect(formatEpsByCurrency(12.3, 'HKD')).toBe('12.30 港元');
    expect(formatEpsByCurrency(9.4339, 'USD')).toBe('9.43 美元');
  });

  it('maps Chinese source names and market flag emojis cleanly', () => {
    expect(formatSourceLabel('eastmoney')).toBe('东方财富');
    expect(formatSourceLabel('etnet')).toBe('经济通');
    expect(formatSourceLabel('yahoo')).toBe('雅虎财经');
    expect(getMarketFlagEmoji('CN')).toBe('🇨🇳');
    expect(getMarketFlagEmoji('HK')).toBe('🇭🇰');
    expect(getMarketFlagEmoji('US')).toBe('🇺🇸');
    expect(getCurrencyNameZh('CNY')).toBe('人民币');
    expect(getCurrencyNameZh('HKD')).toBe('港元');
    expect(getCurrencyNameZh('USD')).toBe('美元');
    expect(getCurrencyNameZh('GBP')).toBe('英镑');
  });
});
