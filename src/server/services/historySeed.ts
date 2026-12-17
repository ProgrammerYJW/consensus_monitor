import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Market } from '../../shared/types.js';

interface CompactHistoryBundle {
  v: number;
  market: Market;
  profitUnit: 'CNY_WAN';
  priceUnit: 'CNY_FEN';
  dates: string[];
  stocks: Record<
    string,
    {
      d: number[];
      p: Array<number | null>;
      c: Array<number | null>;
      fy?: Record<string, Array<number | null>>;
    }
  >;
}

export interface RollingHistoryPoint {
  date: string;
  netProfit: number | null; // in CNY yuan
  price: number | null;     // in CNY yuan
  currency: string;
}

export interface FixedFyHistoryPoint {
  date: string;
  fiscalYear: number;
  netProfit: number | null;
  netProfitCurrency: string;
  price: number | null;
}

let loaded = false;
let bundleCache: CompactHistoryBundle | null = null;

function resolveBundlePath(): string {
  const candidates = [
    process.env.CMON_HISTORY_BUNDLE,
    path.resolve(process.cwd(), 'assets', 'history_2026.json.gz'),
  ].filter((p): p is string => Boolean(p));

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[candidates.length - 1];
}

export function loadHistorySeedBundle(forceReload = false): CompactHistoryBundle | null {
  if (loaded && !forceReload) return bundleCache;
  loaded = true;

  const bundlePath = resolveBundlePath();
  if (!fs.existsSync(bundlePath)) {
    bundleCache = null;
    return null;
  }

  try {
    const t0 = Date.now();
    const gz = fs.readFileSync(bundlePath);
    const raw = zlib.gunzipSync(gz).toString('utf8');
    bundleCache = JSON.parse(raw) as CompactHistoryBundle;
    const symCount = Object.keys(bundleCache.stocks || {}).length;
    console.log(
      `[history] 已加载内置 2026 历史数据包 (v${bundleCache.v || 1})：${symCount} 只标的 (${Date.now() - t0}ms)`
    );
    return bundleCache;
  } catch (err) {
    console.warn(`[history] 加载历史数据包失败（不影响正常使用）：${err instanceof Error ? err.message : String(err)}`);
    bundleCache = null;
    return null;
  }
}

export function getRollingHistoryForStock(market: Market, symbol: string): RollingHistoryPoint[] {
  if (market !== 'CN') return [];
  const bundle = loadHistorySeedBundle();
  if (!bundle) return [];

  const key = symbol.trim().padStart(6, '0');
  const entry = bundle.stocks[key];
  if (!entry) return [];

  const out: RollingHistoryPoint[] = [];
  const dates = bundle.dates;
  for (let i = 0; i < entry.d.length; i++) {
    const dt = dates[entry.d[i]];
    if (!dt) continue;
    const pWan = entry.p[i];
    const cFen = entry.c[i];
    out.push({
      date: dt,
      netProfit: pWan != null ? pWan * 10000 : null,
      price: cFen != null ? Number((cFen / 100).toFixed(2)) : null,
      currency: 'CNY',
    });
  }
  return out;
}

export function getFixedFyHistoryForStock(market: Market, symbol: string): FixedFyHistoryPoint[] {
  if (market !== 'CN') return [];
  const bundle = loadHistorySeedBundle();
  if (!bundle) return [];

  const key = symbol.trim().padStart(6, '0');
  const entry = bundle.stocks[key];
  if (!entry?.fy) return [];

  const out: FixedFyHistoryPoint[] = [];
  const dates = bundle.dates;
  for (const [fyStr, arr] of Object.entries(entry.fy)) {
    const fiscalYear = Number(fyStr);
    if (!Number.isFinite(fiscalYear)) continue;
    for (let i = 0; i < entry.d.length; i++) {
      const dt = dates[entry.d[i]];
      const pWan = arr[i];
      if (!dt || pWan == null) continue;
      const cFen = entry.c[i];
      out.push({
        date: dt,
        fiscalYear,
        netProfit: pWan * 10000,
        netProfitCurrency: 'CNY',
        price: cFen != null ? Number((cFen / 100).toFixed(2)) : null,
      });
    }
  }
  return out;
}
