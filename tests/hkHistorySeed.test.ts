import { describe, expect, it } from 'vitest';
import {
  getHkHistorySeedStats,
  getHkPriceHistoryForStock,
  getHkSeedRatingsForStock,
} from '../src/server/services/hkHistorySeed.js';

describe('HK 2026 daily price & broker rating seed bundle', () => {
  it('loads assets/hk_history_2026.json.gz cleanly and returns 2026 series for 00700 and 01357', () => {
    const stats = getHkHistorySeedStats();
    expect(stats.loaded).toBe(true);
    expect(stats.stockCount).toBeGreaterThan(2000);
    expect(stats.dateCount).toBeGreaterThan(180);

    const tencentPx = getHkPriceHistoryForStock('00700');
    expect(tencentPx.length).toBeGreaterThan(180);
    expect(tencentPx[0].date.startsWith('2026-')).toBe(true);
    expect(tencentPx[0].price).toBeGreaterThan(100);

    const tencentRatings = getHkSeedRatingsForStock('00700');
    expect(tencentRatings.length).toBeGreaterThan(10);
    expect(tencentRatings.some((r) => r.targetPrice != null && r.targetPrice > 100)).toBe(true);

    const meituPx = getHkPriceHistoryForStock('1357');
    expect(meituPx.length).toBeGreaterThan(180);

    const meituRatings = getHkSeedRatingsForStock('01357');
    expect(meituRatings.length).toBeGreaterThan(3);
  });
});
