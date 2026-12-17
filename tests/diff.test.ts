import { describe, expect, it } from 'vitest';
import { createDatabase } from '../src/server/db/client.js';
import {
  addWatchlistItems,
  getDashboardSummary,
  getStockDetail,
  listWatchlistGroups,
  queryRadarChanges,
  upsertBrokerEvents,
  upsertForecastSnapshots,
  upsertStocks,
} from '../src/server/db/repositories.js';
import { computeForecastChangesForDate } from '../src/server/services/diff.js';

describe('Diff engine & noise filtering', () => {
  it('computes 1D and 7D changes cleanly across intraday upserts and respects watchlist bypass', () => {
    const db = createDatabase(':memory:', true);
    const now = new Date().toISOString();

    upsertStocks(db, [
      { market: 'CN', symbol: '600519', name: '贵州茅台', priceCurrency: 'CNY', latestPrice: 1500, totalShares: 1.25e9, updatedAt: now },
      { market: 'CN', symbol: '000001', name: '平安银行', priceCurrency: 'CNY', latestPrice: 12, totalShares: 1.94e10, updatedAt: now },
    ]);

    // Add 000001 to watchlist so it bypasses full-market noise filter even with small delta
    const groups = listWatchlistGroups(db);
    addWatchlistItems(db, groups[0].id, [{ market: 'CN', symbol: '000001' }]);

    // Day -7 snapshot
    upsertForecastSnapshots(db, [
      { market: 'CN', symbol: '600519', fiscalYear: 2026, isActual: false, metric: 'eps', value: 60, currency: 'CNY', analystCount: 30, source: 'eastmoney', snapshotDate: '2026-12-07' },
    ]);

    // Day -1 snapshot
    upsertForecastSnapshots(db, [
      { market: 'CN', symbol: '600519', fiscalYear: 2026, isActual: false, metric: 'eps', value: 65, currency: 'CNY', analystCount: 30, source: 'eastmoney', snapshotDate: '2026-12-13' },
      { market: 'CN', symbol: '000001', fiscalYear: 2026, isActual: false, metric: 'eps', value: 2.0, currency: 'CNY', analystCount: 2, source: 'eastmoney', snapshotDate: '2026-12-13' },
    ]);

    // Today 10:00 then 15:00 intraday upsert on same snapshotDate
    upsertForecastSnapshots(db, [
      { market: 'CN', symbol: '600519', fiscalYear: 2026, isActual: false, metric: 'eps', value: 66, currency: 'CNY', analystCount: 31, source: 'eastmoney', snapshotDate: '2026-12-14' },
    ]);
    upsertForecastSnapshots(db, [
      { market: 'CN', symbol: '600519', fiscalYear: 2026, isActual: false, metric: 'eps', value: 68.25, currency: 'CNY', analystCount: 31, source: 'eastmoney', snapshotDate: '2026-12-14' },
      { market: 'CN', symbol: '000001', fiscalYear: 2026, isActual: false, metric: 'eps', value: 2.01, currency: 'CNY', analystCount: 2, source: 'eastmoney', snapshotDate: '2026-12-14' },
    ]);

    const changes = computeForecastChangesForDate(db, '2026-12-14', ['CN']);
    const c1d = changes.find((c) => c.symbol === '600519' && c.windowDays === 1);
    const c7d = changes.find((c) => c.symbol === '600519' && c.windowDays === 7);

    expect(c1d).toBeDefined();
    expect(c1d!.oldValue).toBe(65);
    expect(c1d!.newValue).toBe(68.25);
    expect(c1d!.deltaPct).toBeCloseTo(0.05, 4);

    expect(c7d).toBeDefined();
    expect(c7d!.oldValue).toBe(60);
    expect(c7d!.deltaPct).toBeCloseTo(0.1375, 4);

    // Radar query with strict threshold (analysts >= 3, delta >= 2%) still shows watchlist 000001 (+0.5%, 2 analysts)
    const radar = queryRadarChanges(db, {
      market: 'CN',
      windowDays: 1,
      fiscalYear: 2026,
      scope: 'all',
      minAnalysts: 3,
      minDeltaPct: 0.02,
    });
    expect(radar.mode).toBe('changes');
    expect(radar.rows.map((r) => r.symbol).sort()).toEqual(['000001', '600519']);

    const summary = getDashboardSummary(db);
    expect(summary.totalStocks.CN).toBe(2);
    expect(summary.todayUpCount).toBe(2);
    expect(summary.watchlistChangedCount).toBe(1);

    // Dynamic FY1 matching + broker net profit derivation (when FY2027 is the first forecast year, a 2026 report picks epsFy2!)
    upsertForecastSnapshots(db, [
      { market: 'CN', symbol: '600519', fiscalYear: 2026, isActual: true, metric: 'eps', value: 66.9, currency: 'CNY', analystCount: 30, source: 'eastmoney', snapshotDate: '2027-04-01' },
      { market: 'CN', symbol: '600519', fiscalYear: 2027, isActual: false, metric: 'eps', value: 72.0, currency: 'CNY', analystCount: 30, source: 'eastmoney', snapshotDate: '2027-04-01' },
    ]);
    upsertBrokerEvents(db, [
      {
        eventUid: 'em:TEST20261119',
        market: 'CN',
        symbol: '600519',
        stockName: '贵州茅台',
        brokerName: '中邮证券',
        publishDate: '2026-11-19',
        title: '测试研报',
        rating: '买入',
        ratingChange: 'maintain',
        fiscalYear: 2026,
        epsForecast: 66.87,
        epsFy1: 66.87,
        epsFy2: 70.66,
        epsFy3: 75.16,
        netProfit: null,
        currency: 'CNY',
        source: 'eastmoney_report',
      },
    ]);
    const detail = getStockDetail(db, 'CN', '600519');
    expect(detail?.brokerEvents[0].fiscalYear).toBe(2027);
    expect(detail?.brokerEvents[0].epsForecast).toBeCloseTo(70.66, 2);
    expect(detail?.brokerEvents[0].netProfit).toBeCloseTo(70.66 * 1.25e9, 0);

    db.close();
  });
});
