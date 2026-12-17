import { describe, expect, it } from 'vitest';
import { createDatabase } from '../src/server/db/client.js';
import {
  getStockDetail,
  queryRadarChanges,
  upsertForecastSnapshots,
  upsertStocks,
} from '../src/server/db/repositories.js';
import { parseYahooSummary } from '../src/server/adapters/yahoo.js';
import { parseTencentQuoteLines } from '../src/server/adapters/quote.js';
import { computeForecastChangesForDate } from '../src/server/services/diff.js';
import { createApp } from '../src/server/api/routes.js';
import {
  formatEpsByCurrency,
  formatNetProfitByCurrency,
  getCurrencyNameZh,
} from '../src/shared/valuation.js';

const SAMPLE_YAHOO_AAPL = {
  quoteSummary: {
    result: [
      {
        price: {
          shortName: 'Apple Inc.',
          currency: 'USD',
          regularMarketPrice: { raw: 248.5 },
          regularMarketPreviousClose: { raw: 246.2 },
          marketCap: { raw: 3727500000000 },
        },
        defaultKeyStatistics: {
          sharesOutstanding: { raw: 15000000000 },
        },
        financialData: {
          targetHighPrice: { raw: 300 },
          targetLowPrice: { raw: 210 },
          targetMeanPrice: { raw: 275.4 },
          numberOfAnalystOpinions: { raw: 42 },
          financialCurrency: 'USD',
        },
        earningsTrend: {
          trend: [
            {
              period: '0q',
              endDate: '2026-12-31',
              earningsEstimate: { avg: { raw: 2.91853 }, numberOfAnalysts: { raw: 25 } },
            },
            {
              period: '0y',
              endDate: '2027-09-30',
              earningsEstimate: { avg: { raw: 9.43394 }, numberOfAnalysts: { raw: 40 } },
              revenueEstimate: { avg: { raw: 440000000000 }, numberOfAnalysts: { raw: 38 } },
            },
            {
              period: '+1y',
              endDate: '2028-09-30',
              earningsEstimate: { avg: { raw: 10.35 }, numberOfAnalysts: { raw: 35 } },
            },
          ],
        },
      },
    ],
  },
};

describe('US market module (Yahoo parser, Tencent US quote, USD valuation, & API)', () => {
  it('parses Yahoo quoteSummary non-calendar fiscal years (0y / +1y) and ignores quarterly rows', () => {
    const parsed = parseYahooSummary('aapl', SAMPLE_YAHOO_AAPL, '2026-12-15');
    expect(parsed.stock).not.toBeNull();
    expect(parsed.stock!.market).toBe('US');
    expect(parsed.stock!.symbol).toBe('AAPL');
    expect(parsed.stock!.priceCurrency).toBe('USD');
    expect(parsed.stock!.totalShares).toBe(15000000000);

    const epsRows = parsed.forecasts.filter((f) => f.metric === 'eps');
    expect(epsRows).toHaveLength(2);
    expect(epsRows.map((r) => r.fiscalYear)).toEqual([2027, 2028]);
    expect(epsRows[0].periodEnd).toBe('2027-09-30');
    expect(epsRows[0].value).toBeCloseTo(9.4339, 4);
    expect(epsRows[0].analystCount).toBe(40);

    const tpMean = parsed.forecasts.find((f) => f.metric === 'target_price_mean');
    expect(tpMean?.value).toBe(275.4);
  });

  it('parses Tencent mainland-direct US quote line with total shares and USD market cap', () => {
    const mockParts = new Array(73).fill('');
    mockParts[0] = '200';
    mockParts[1] = '苹果';
    mockParts[2] = 'AAPL.OQ';
    mockParts[3] = '248.50';
    mockParts[4] = '246.20';
    mockParts[39] = '32.10';
    mockParts[44] = '36500.00';
    mockParts[45] = '37275.00';
    mockParts[62] = '15000000000';
    const line = `v_usAAPL="${mockParts.join('~')}";`;

    const records = parseTencentQuoteLines(line, '2026-12-15');
    expect(records).toHaveLength(1);
    expect(records[0].market).toBe('US');
    expect(records[0].symbol).toBe('AAPL');
    expect(records[0].name).toBe('苹果');
    expect(records[0].priceCurrency).toBe('USD');
    expect(records[0].latestPrice).toBe(248.5);
    expect(records[0].totalShares).toBe(15000000000);
    expect(records[0].marketCap).toBeCloseTo(3.7275e12, 0);
    expect(records[0].floatMarketCap).toBeCloseTo(3.65e12, 0);
  });

  it('computes US consensus diffs, Forward PE, target upside, and USD formatting end-to-end', async () => {
    const db = createDatabase(':memory:', false);
    const day1 = parseYahooSummary('AAPL', SAMPLE_YAHOO_AAPL, '2026-12-14');
    // Bump FY2027 EPS by +5% on Day 2
    const day2Payload = structuredClone(SAMPLE_YAHOO_AAPL);
    day2Payload.quoteSummary.result[0].earningsTrend.trend[1].earningsEstimate.avg.raw = 9.9056;
    const day2 = parseYahooSummary('AAPL', day2Payload, '2026-12-15');

    upsertStocks(db, [day2.stock!]);
    upsertForecastSnapshots(db, day1.forecasts);
    upsertForecastSnapshots(db, day2.forecasts);

    const changes = computeForecastChangesForDate(db, '2026-12-15', ['US']);
    const chg2027 = changes.find((c) => c.symbol === 'AAPL' && c.fiscalYear === 2027 && c.windowDays === 1);
    expect(chg2027).toBeDefined();
    expect(chg2027!.deltaPct).toBeCloseTo(0.05, 3);

    const radar = queryRadarChanges(db, {
      market: 'US',
      windowDays: 1,
      fiscalYear: 2027,
      scope: 'all',
      minAnalysts: 3,
      minDeltaPct: 0.02,
    });
    expect(radar.mode).toBe('changes');
    expect(radar.rows).toHaveLength(1);
    expect(radar.rows[0].forwardPe).toBeCloseTo(248.5 / 9.9056, 1);
    expect(radar.rows[0].upsidePct).toBeCloseTo(275.4 / 248.5 - 1, 3);

    const detail = getStockDetail(db, 'US', 'AAPL');
    expect(detail).not.toBeNull();
    expect(detail!.fiscalYears).toHaveLength(2);
    expect(getCurrencyNameZh(detail!.fiscalYears[0].epsCurrency)).toBe('美元');
    expect(formatEpsByCurrency(detail!.fiscalYears[0].eps, 'USD')).toBe('9.91 美元');
    expect(formatNetProfitByCurrency(detail!.fiscalYears[0].netProfit, 'USD')).toBe('1485.84 亿美元');

    // Verify API route serves US detail cleanly without 500
    const app = createApp(db);
    const res = await app.request('/api/stocks/US/AAPL');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stock: { symbol: string }; fiscalYears: unknown[] };
    expect(body.stock.symbol).toBe('AAPL');
    expect(body.fiscalYears).toHaveLength(2);

    db.close();
  });
});
