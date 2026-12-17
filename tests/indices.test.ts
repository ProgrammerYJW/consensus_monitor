import { describe, expect, it } from 'vitest';
import {
  getIndexDetail,
  getIndicesStats,
  getStockIndexBadges,
  listIndices,
} from '../src/server/services/indexMembership.js';

describe('20 Core Index Constituents Membership', () => {
  it('loads all 20 CN / HK / US indices from bundled gzip asset', () => {
    const stats = getIndicesStats();
    expect(stats.loaded).toBe(true);
    expect(stats.indexCount).toBe(20);

    expect(stats.counts['上证50']).toBe(50);
    expect(stats.counts['沪深300']).toBe(300);
    expect(stats.counts['中证500']).toBe(500);
    expect(stats.counts['中证1000']).toBe(1000);
    expect(stats.counts['科创50']).toBe(50);
    expect(stats.counts['科创100']).toBe(100);
    expect(stats.counts['科创综指']).toBeGreaterThan(400);
    expect(stats.counts['北证50']).toBe(50);
    expect(stats.counts['上证指数']).toBeGreaterThan(1500);
    expect(stats.counts['深证成指']).toBe(500);
    expect(stats.counts['深证100']).toBe(100);
    expect(stats.counts['创业板指']).toBe(100);

    expect(stats.counts['恒生指数']).toBeGreaterThanOrEqual(80);
    expect(stats.counts['恒生科技指数']).toBeGreaterThanOrEqual(30);
    expect(stats.counts['恒生中国企业指数']).toBe(50);
    expect(stats.counts['恒生生物医药指数']).toBeGreaterThanOrEqual(25);

    expect(stats.counts['道指']).toBe(30);
    expect(stats.counts['标普500']).toBeGreaterThanOrEqual(500);
    expect(stats.counts['纳斯达克100指数']).toBeGreaterThanOrEqual(100);
    expect(stats.counts['纳指']).toBeGreaterThan(2000);
  });

  it('returns accurate index constituent badges for representative CN, HK, and US stocks', () => {
    const moutai = getStockIndexBadges('CN', '600519');
    expect(moutai).toContain('上证50');
    expect(moutai).toContain('沪深300');
    expect(moutai).toContain('上证指数');
    expect(moutai).not.toContain('创业板指');

    const catl = getStockIndexBadges('CN', '300750');
    expect(catl).toContain('沪深300');
    expect(catl).toContain('创业板指');
    expect(catl).toContain('深证100');
    expect(catl).toContain('深证成指');

    const tencent = getStockIndexBadges('HK', '00700');
    expect(tencent).toContain('恒生指数');
    expect(tencent).toContain('恒生科技指数');
    expect(tencent).toContain('恒生中国企业指数');

    const aapl = getStockIndexBadges('US', 'AAPL');
    expect(aapl).toContain('道指');
    expect(aapl).toContain('标普500');
    expect(aapl).toContain('纳斯达克100指数');
    expect(aapl).toContain('纳指');

    // Dot/dash ticker normalization for US stocks (e.g., BRK.B vs BRK-B)
    const brkDash = getStockIndexBadges('US', 'BRK-B');
    const brkDot = getStockIndexBadges('US', 'BRK.B');
    expect(brkDash).toContain('标普500');
    expect(brkDot).toContain('标普500');
  });

  it('exposes index summaries, constituents and official weights', () => {
    const all = listIndices();
    expect(all).toHaveLength(20);
    const hs300 = all.find((i) => i.name === '沪深300')!;
    expect(hs300.market).toBe('CN');
    expect(hs300.count).toBeGreaterThanOrEqual(300);
    expect(hs300.weightCoverage).toBe('full');
    expect(hs300.weightTotal).toBeGreaterThan(99);

    const detail = getIndexDetail('沪深300', 'CN')!;
    expect(detail.constituents.length).toBeGreaterThanOrEqual(300);
    const bySym = new Map(detail.constituents.map((c) => [c.symbol, c]));
    const pingan = bySym.get('000001')!;
    expect(pingan.name).toBeTruthy();
    expect(pingan.weight).toBeGreaterThan(0);
    // sorted by weight desc
    expect(detail.constituents[0].weight!).toBeGreaterThanOrEqual(detail.constituents[1].weight!);

    const deri = getIndexDetail('恒生指数', 'HK')!;
    expect(deri.weightCoverage).toBe('top50');
    expect(deri.weightedCount).toBe(50);
    expect(deri.weightNote).toContain('前 50');

    const ndx = getIndexDetail('纳指', 'US')!;
    expect(ndx.weightAvailable).toBe(false);
    expect(ndx.constituents.length).toBeGreaterThan(2000);
    expect(ndx.constituents.every((c) => c.weight === null)).toBe(true);

    expect(getIndexDetail('不存在的指数')).toBeNull();
  });
});
