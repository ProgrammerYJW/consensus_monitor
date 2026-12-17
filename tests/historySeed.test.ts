import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getFixedFyHistoryForStock,
  getRollingHistoryForStock,
  loadHistorySeedBundle,
} from '../src/server/services/historySeed.js';

describe('Lightweight 2026 history bundle loader', () => {
  it('loads assets/history_2026.json.gz cleanly when present and returns 2026 TTM + FY26/27/28 series for 600519', () => {
    const bundlePath = path.resolve(process.cwd(), 'assets', 'history_2026.json.gz');
    if (!fs.existsSync(bundlePath)) {
      expect(getRollingHistoryForStock('CN', '600519')).toEqual([]);
      return;
    }

    const stat = fs.statSync(bundlePath);
    expect(stat.size).toBeGreaterThan(100_000);
    expect(stat.size).toBeLessThan(15_000_000); // Lightweight (<15MB)

    const bundle = loadHistorySeedBundle(true);
    expect(bundle).not.toBeNull();
    const series = getRollingHistoryForStock('CN', '600519');
    expect(series.length).toBeGreaterThan(100);
    expect(series[0].date.startsWith('2026-')).toBe(true);
    expect(series[0].netProfit).toBeGreaterThan(1e10);
    expect(series[0].price).toBeGreaterThan(500);

    const fySeries = getFixedFyHistoryForStock('CN', '600519');
    const years = new Set(fySeries.map((x) => x.fiscalYear));
    expect(years.has(2026)).toBe(true);
    expect(years.has(2027)).toBe(true);
    expect(years.has(2028)).toBe(true);
  });
});
