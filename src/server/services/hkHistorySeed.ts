import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

interface HkHistoryBundle {
  version: number;
  market: 'HK';
  year: number;
  dates: string[];
  prices: Record<string, [number, Array<number | null>]>;
  ratings: Record<string, Array<[string, string, string | null, number | null]>>;
}

export interface HkSeedPricePoint {
  date: string;
  price: number;
  currency: string;
}

export interface HkSeedRatingEvent {
  date: string;
  brokerName: string;
  rating: string | null;
  targetPrice: number | null;
  currency: string;
  source: string;
}

let cachedBundle: HkHistoryBundle | null = null;
let loadAttempted = false;

function resolveBundlePath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'assets/hk_history_2026.json.gz'),
    path.resolve(process.cwd(), '../assets/hk_history_2026.json.gz'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function loadHkHistorySeedBundle(): HkHistoryBundle | null {
  if (loadAttempted) return cachedBundle;
  loadAttempted = true;

  const filePath = resolveBundlePath();
  if (!filePath) return null;

  try {
    const t0 = Date.now();
    const gz = fs.readFileSync(filePath);
    const parsed = JSON.parse(zlib.gunzipSync(gz).toString('utf8')) as HkHistoryBundle;
    cachedBundle = parsed;
    const stockCount = Object.keys(parsed.prices || {}).length;
    console.log(`[hk-history] 已加载内置 2026 港股行情与评级包：${stockCount} 只标的 (${Date.now() - t0}ms)`);
    return cachedBundle;
  } catch (err) {
    console.warn(
      `[hk-history] 无法加载港股 2026 历史数据包 (${filePath}): ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  }
}

function normalizeHkSymbol(symbol: string): string {
  return symbol.trim().replace(/^0+/, '').padStart(5, '0');
}

export function getHkPriceHistoryForStock(symbol: string): HkSeedPricePoint[] {
  const bundle = loadHkHistorySeedBundle();
  if (!bundle) return [];
  const norm = normalizeHkSymbol(symbol);
  const entry = bundle.prices?.[norm];
  if (!entry || !Array.isArray(entry) || entry.length < 2) return [];

  const [startIdx, values] = entry;
  const out: HkSeedPricePoint[] = [];
  for (let i = 0; i < values.length; i++) {
    const px = values[i];
    const dt = bundle.dates[startIdx + i];
    if (dt && px != null && Number.isFinite(px) && px > 0) {
      out.push({ date: dt, price: px, currency: 'HKD' });
    }
  }
  return out;
}

export function getHkSeedRatingsForStock(symbol: string): HkSeedRatingEvent[] {
  const bundle = loadHkHistorySeedBundle();
  if (!bundle) return [];
  const norm = normalizeHkSymbol(symbol);
  const rows = bundle.ratings?.[norm];
  if (!Array.isArray(rows) || rows.length === 0) return [];

  return rows.map(([date, brokerName, rating, targetPrice]) => ({
    date,
    brokerName,
    rating: rating || null,
    targetPrice: targetPrice != null && Number.isFinite(targetPrice) && targetPrice > 0 ? targetPrice : null,
    currency: 'HKD',
    source: 'hk_rating_seed',
  }));
}

export function getHkHistorySeedStats(): {
  loaded: boolean;
  stockCount: number;
  ratingStockCount: number;
  dateCount: number;
} {
  const bundle = loadHkHistorySeedBundle();
  if (!bundle) {
    return { loaded: false, stockCount: 0, ratingStockCount: 0, dateCount: 0 };
  }
  return {
    loaded: true,
    stockCount: Object.keys(bundle.prices || {}).length,
    ratingStockCount: Object.keys(bundle.ratings || {}).length,
    dateCount: bundle.dates?.length || 0,
  };
}
