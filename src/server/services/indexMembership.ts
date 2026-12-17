import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Market } from '../../shared/types.js';

interface IndexMeta {
  asOf: string;
  count: number;
  weightAvailable: boolean;
  weightCoverage: 'full' | 'top50' | 'top10' | 'partial' | 'none' | string;
  weightSource: string;
  weightTotal: number | null;
  weightNote?: string;
}

interface IndicesSeedBundle {
  version: number;
  updatedAt: string;
  order: Record<Market, string[]>;
  indices: Record<Market, Record<string, string[]>>;
  weights?: Record<Market, Record<string, Record<string, number>>>;
  names?: Record<Market, Record<string, Record<string, string>>>;
  meta?: Record<Market, Record<string, IndexMeta>>;
}

export interface IndexSummary {
  market: Market;
  name: string;
  count: number;
  weightedCount: number;
  asOf: string;
  weightAvailable: boolean;
  weightCoverage: string;
  weightSource: string;
  weightTotal: number | null;
  weightNote?: string;
}

export interface IndexConstituent {
  symbol: string;
  name: string;
  weight: number | null;
}

export interface IndexDetail extends IndexSummary {
  updatedAt: string | null;
  constituents: IndexConstituent[];
}

let cachedBundle: IndicesSeedBundle | null = null;
let cachedReverseMap: Map<string, string[]> | null = null;
let loadAttempted = false;

function resolveIndicesPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'assets/indices_constituents.json.gz'),
    path.resolve(process.cwd(), '../assets/indices_constituents.json.gz'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function buildReverseMap(bundle: IndicesSeedBundle): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const markets: Market[] = ['CN', 'HK', 'US'];

  for (const market of markets) {
    const marketIndices = bundle.indices[market] || {};
    const orderedNames = bundle.order?.[market] || Object.keys(marketIndices);

    for (const indexName of orderedNames) {
      const members = marketIndices[indexName];
      if (!Array.isArray(members)) continue;
      for (const rawSym of members) {
        const sym = String(rawSym).trim().toUpperCase();
        if (!sym) continue;

        const keys = new Set<string>([`${market}:${sym}`]);
        if (market === 'HK' && /^\d+$/.test(sym)) {
          keys.add(`HK:${sym.padStart(5, '0')}`);
        } else if (market === 'US') {
          if (sym.includes('.')) keys.add(`US:${sym.replace(/\./g, '-')}`);
          if (sym.includes('-')) keys.add(`US:${sym.replace(/-/g, '.')}`);
        }

        for (const k of keys) {
          let list = map.get(k);
          if (!list) {
            list = [];
            map.set(k, list);
          }
          if (!list.includes(indexName)) {
            list.push(indexName);
          }
        }
      }
    }
  }

  return map;
}

export function loadIndicesBundle(): IndicesSeedBundle | null {
  if (loadAttempted) return cachedBundle;
  loadAttempted = true;

  const filePath = resolveIndicesPath();
  if (!filePath) return null;

  try {
    const gz = fs.readFileSync(filePath);
    const jsonStr = zlib.gunzipSync(gz).toString('utf8');
    const parsed = JSON.parse(jsonStr) as IndicesSeedBundle;
    cachedBundle = parsed;
    cachedReverseMap = buildReverseMap(parsed);
    return cachedBundle;
  } catch (err) {
    console.warn(
      `[indices] 无法加载指数成分股数据 (${filePath}): ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  }
}

export function getIndicesStats(): {
  loaded: boolean;
  updatedAt: string | null;
  indexCount: number;
  counts: Record<string, number>;
} {
  const bundle = loadIndicesBundle();
  if (!bundle) {
    return { loaded: false, updatedAt: null, indexCount: 0, counts: {} };
  }
  const counts: Record<string, number> = {};
  for (const m of ['CN', 'HK', 'US'] as Market[]) {
    for (const [name, list] of Object.entries(bundle.indices[m] || {})) {
      counts[name] = list.length;
    }
  }
  return {
    loaded: true,
    updatedAt: bundle.updatedAt,
    indexCount: Object.keys(counts).length,
    counts,
  };
}

export function getStockIndexBadges(market: Market, symbol: string): string[] {
  loadIndicesBundle();
  if (!cachedReverseMap) return [];
  const norm =
    market === 'HK'
      ? symbol.trim().replace(/^0+/, '').padStart(5, '0')
      : market === 'CN'
      ? symbol.trim().padStart(6, '0')
      : symbol.trim().toUpperCase();
  return cachedReverseMap.get(`${market}:${norm}`) ?? [];
}


function buildSummaryFromBundle(bundle: IndicesSeedBundle, market: Market, name: string): IndexSummary {
  const symbols = bundle.indices?.[market]?.[name] || [];
  const weights = bundle.weights?.[market]?.[name] || {};
  const meta = bundle.meta?.[market]?.[name];
  const weighted = Object.values(weights).filter((v) => Number.isFinite(v));
  const weightTotal =
    meta?.weightTotal != null
      ? meta.weightTotal
      : weighted.length > 0
      ? Number(weighted.reduce((a, b) => a + b, 0).toFixed(2))
      : null;
  const weightAvailable = meta?.weightAvailable ?? weighted.length > 0;
  return {
    market,
    name,
    count: symbols.length,
    weightedCount: weighted.length,
    asOf: meta?.asOf || bundle.updatedAt || '',
    weightAvailable,
    weightCoverage: meta?.weightCoverage || (weighted.length > 0 ? 'full' : 'none'),
    weightSource: meta?.weightSource || '内置资产包',
    weightTotal,
    ...(meta?.weightNote ? { weightNote: meta.weightNote } : {}),
  };
}

/** List the 20 bundled core indices with weight coverage metadata. */
export function listIndices(market?: Market): IndexSummary[] {
  const bundle = loadIndicesBundle();
  if (!bundle) return [];
  const markets: Market[] = market ? [market] : ['CN', 'HK', 'US'];
  const out: IndexSummary[] = [];
  for (const m of markets) {
    const names = bundle.order?.[m] || Object.keys(bundle.indices?.[m] || {});
    for (const name of names) {
      if (!bundle.indices?.[m]?.[name]) continue;
      out.push(buildSummaryFromBundle(bundle, m, name));
    }
  }
  return out;
}

/** Get one index's current constituents (with official weights when available), sorted by weight desc. */
export function getIndexDetail(nameQuery: string, market?: Market): IndexDetail | null {
  const bundle = loadIndicesBundle();
  if (!bundle) return null;
  const raw = nameQuery.trim();
  if (!raw) return null;
  const markets: Market[] = market ? [market] : ['CN', 'HK', 'US'];
  let matchedMarket: Market | null = null;
  let matchedName: string | null = null;
  // exact match first
  for (const m of markets) {
    const names = bundle.order?.[m] || Object.keys(bundle.indices?.[m] || {});
    for (const n of names) {
      if (n === raw) {
        matchedMarket = m;
        matchedName = n;
        break;
      }
    }
    if (matchedName) break;
  }
  // then unique substring / alias (e.g. "恒生科技" -> 恒生科技指数)
  if (!matchedName) {
    const candidates: Array<{ market: Market; name: string }> = [];
    for (const m of markets) {
      const names = bundle.order?.[m] || Object.keys(bundle.indices?.[m] || {});
      for (const n of names) {
        if (n.includes(raw) || raw.includes(n)) candidates.push({ market: m, name: n });
      }
    }
    if (candidates.length === 1) {
      matchedMarket = candidates[0].market;
      matchedName = candidates[0].name;
    }
  }
  if (!matchedMarket || !matchedName) return null;
  const symbols = bundle.indices?.[matchedMarket]?.[matchedName] || [];
  const weights = bundle.weights?.[matchedMarket]?.[matchedName] || {};
  const names = bundle.names?.[matchedMarket]?.[matchedName] || {};
  const constituents: IndexConstituent[] = symbols.map((sym) => ({
    symbol: sym,
    name: names[sym] || sym,
    weight: weights[sym] != null && Number.isFinite(weights[sym]) ? weights[sym] : null,
  }));
  constituents.sort((a, b) => {
    if (a.weight != null && b.weight != null) return b.weight - a.weight;
    if (a.weight != null) return -1;
    if (b.weight != null) return 1;
    return a.symbol.localeCompare(b.symbol, 'en', { numeric: true });
  });
  const summary = buildSummaryFromBundle(bundle, matchedMarket, matchedName);
  return { ...summary, updatedAt: bundle.updatedAt || null, constituents };
}

export function getIndicesBundleUpdatedAt(): string | null {
  const bundle = loadIndicesBundle();
  return bundle?.updatedAt || null;
}
