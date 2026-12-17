import type { DatabaseSync } from 'node:sqlite';
import type {
  AnalystRef,
  BrokerEventRecord,
  DataSource,
  ForecastChangeRecord,
  ForecastRecord,
  FxRateMap,
  Market,
  MetricType,
  RadarRow,
  RatingChangeType,
  StockDetailResponse,
  StockRecord,
  SyncRunRecord,
  TriggerType,
  WatchlistGroup,
  WatchlistItem,
} from '../../shared/types.js';
import {
  computeForwardPe,
  computeImpliedNetProfit,
  computeUpsidePct,
  convertCurrency,
  FALLBACK_FX_RATES,
} from '../../shared/valuation.js';
import { getFixedFyHistoryForStock, getRollingHistoryForStock } from '../services/historySeed.js';
import { getHkPriceHistoryForStock, getHkSeedRatingsForStock } from '../services/hkHistorySeed.js';
import { getStockIndexBadges } from '../services/indexMembership.js';

function parseResearchersJson(raw: string | null | undefined): AnalystRef[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const valid = parsed.filter(
      (x): x is AnalystRef =>
        Boolean(x) && typeof x === 'object' && typeof (x as AnalystRef).name === 'string' && (x as AnalystRef).name.trim().length > 0
    );
    return valid.length > 0 ? valid : undefined;
  } catch {
    return undefined;
  }
}

export function getFxRates(db: DatabaseSync): FxRateMap {
  const rows = db.prepare('SELECT pair, rate FROM fx_rates').all() as Array<{ pair: string; rate: number }>;
  const map: FxRateMap = { ...FALLBACK_FX_RATES };
  for (const r of rows) {
    map[r.pair] = r.rate;
  }
  return map;
}

export function upsertFxRates(db: DatabaseSync, rates: FxRateMap): void {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO fx_rates (pair, rate, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(pair) DO UPDATE SET rate = excluded.rate, updated_at = excluded.updated_at
  `);
  db.exec('BEGIN');
  try {
    for (const [pair, rate] of Object.entries(rates)) {
      if (Number.isFinite(rate) && rate > 0) {
        stmt.run(pair, rate, now);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function upsertStocks(db: DatabaseSync, stocks: StockRecord[]): number {
  if (stocks.length === 0) return 0;
  const stmt = db.prepare(`
    INSERT INTO stocks (
      market, symbol, secucode, name, industry, price_currency,
      latest_price, prev_close, total_shares, market_cap, float_market_cap, pe_ttm, price_date, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(market, symbol) DO UPDATE SET
      secucode = COALESCE(excluded.secucode, stocks.secucode),
      name = CASE WHEN excluded.name != '' AND excluded.name != excluded.symbol THEN excluded.name ELSE stocks.name END,
      industry = COALESCE(excluded.industry, stocks.industry),
      price_currency = COALESCE(excluded.price_currency, stocks.price_currency),
      latest_price = COALESCE(excluded.latest_price, stocks.latest_price),
      prev_close = COALESCE(excluded.prev_close, stocks.prev_close),
      total_shares = COALESCE(excluded.total_shares, stocks.total_shares),
      market_cap = COALESCE(excluded.market_cap, stocks.market_cap),
      float_market_cap = COALESCE(excluded.float_market_cap, stocks.float_market_cap),
      pe_ttm = COALESCE(excluded.pe_ttm, stocks.pe_ttm),
      price_date = COALESCE(excluded.price_date, stocks.price_date),
      updated_at = excluded.updated_at
  `);

  const priceHistStmt = db.prepare(`
    INSERT INTO price_history (market, symbol, price_date, close_price, currency, total_shares)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(market, symbol, price_date) DO UPDATE SET
      close_price = excluded.close_price,
      currency = excluded.currency,
      total_shares = COALESCE(excluded.total_shares, price_history.total_shares)
  `);

  db.exec('BEGIN');
  try {
    for (const s of stocks) {
      stmt.run(
        s.market,
        s.symbol,
        s.secucode ?? null,
        s.name || s.symbol,
        s.industry ?? null,
        s.priceCurrency ?? null,
        s.latestPrice ?? null,
        s.prevClose ?? null,
        s.totalShares ?? null,
        s.marketCap ?? null,
        s.floatMarketCap ?? null,
        s.peTtm ?? null,
        s.priceDate ?? null,
        s.updatedAt
      );
      if (s.latestPrice != null && s.latestPrice > 0 && s.priceDate && s.priceCurrency) {
        priceHistStmt.run(
          s.market,
          s.symbol,
          s.priceDate,
          s.latestPrice,
          s.priceCurrency,
          s.totalShares ?? null
        );
      }
    }
    db.exec('COMMIT');
    return stocks.length;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function upsertForecastSnapshots(db: DatabaseSync, records: ForecastRecord[]): number {
  if (records.length === 0) return 0;
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO forecast_snapshot (
      market, symbol, fiscal_year, period_end, is_actual, metric, value, currency,
      analyst_count, rating_buy, rating_add, rating_neutral, rating_reduce, rating_sell,
      source, snapshot_date, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(market, symbol, fiscal_year, metric, source, snapshot_date) DO UPDATE SET
      period_end = COALESCE(excluded.period_end, forecast_snapshot.period_end),
      is_actual = excluded.is_actual,
      value = excluded.value,
      currency = excluded.currency,
      analyst_count = COALESCE(excluded.analyst_count, forecast_snapshot.analyst_count),
      rating_buy = COALESCE(excluded.rating_buy, forecast_snapshot.rating_buy),
      rating_add = COALESCE(excluded.rating_add, forecast_snapshot.rating_add),
      rating_neutral = COALESCE(excluded.rating_neutral, forecast_snapshot.rating_neutral),
      rating_reduce = COALESCE(excluded.rating_reduce, forecast_snapshot.rating_reduce),
      rating_sell = COALESCE(excluded.rating_sell, forecast_snapshot.rating_sell),
      updated_at = excluded.updated_at
  `);

  db.exec('BEGIN');
  try {
    for (const r of records) {
      if (!Number.isFinite(r.value)) continue;
      stmt.run(
        r.market,
        r.symbol,
        r.fiscalYear,
        r.periodEnd ?? null,
        r.isActual ? 1 : 0,
        r.metric,
        r.value,
        r.currency,
        r.analystCount ?? null,
        r.ratingBuy ?? null,
        r.ratingAdd ?? null,
        r.ratingNeutral ?? null,
        r.ratingReduce ?? null,
        r.ratingSell ?? null,
        r.source,
        r.snapshotDate,
        r.updatedAt || now
      );
    }
    db.exec('COMMIT');
    return records.length;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function upsertBrokerEvents(db: DatabaseSync, events: BrokerEventRecord[]): number {
  if (events.length === 0) return 0;
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO broker_event (
      event_uid, market, symbol, stock_name, broker_name, publish_date,
      title, rating, rating_change, fiscal_year, eps_forecast, net_profit,
      target_price, currency, report_url, pdf_url, eps_fy1, eps_fy2, eps_fy3,
      np_fy1, np_fy2, np_fy3, attach_pages, researchers,
      source, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(event_uid) DO UPDATE SET
      rating = COALESCE(excluded.rating, broker_event.rating),
      rating_change = CASE WHEN excluded.rating_change != 'unknown' THEN excluded.rating_change ELSE broker_event.rating_change END,
      eps_forecast = COALESCE(excluded.eps_forecast, broker_event.eps_forecast),
      net_profit = COALESCE(excluded.net_profit, broker_event.net_profit),
      target_price = COALESCE(excluded.target_price, broker_event.target_price),
      pdf_url = COALESCE(excluded.pdf_url, broker_event.pdf_url),
      eps_fy1 = COALESCE(excluded.eps_fy1, broker_event.eps_fy1),
      eps_fy2 = COALESCE(excluded.eps_fy2, broker_event.eps_fy2),
      eps_fy3 = COALESCE(excluded.eps_fy3, broker_event.eps_fy3),
      np_fy1 = COALESCE(excluded.np_fy1, broker_event.np_fy1),
      np_fy2 = COALESCE(excluded.np_fy2, broker_event.np_fy2),
      np_fy3 = COALESCE(excluded.np_fy3, broker_event.np_fy3),
      attach_pages = COALESCE(excluded.attach_pages, broker_event.attach_pages),
      researchers = COALESCE(excluded.researchers, broker_event.researchers)
  `);

  let inserted = 0;
  db.exec('BEGIN');
  try {
    for (const ev of events) {
      const researchersJson =
        ev.researchers && ev.researchers.length > 0 ? JSON.stringify(ev.researchers) : null;
      const res = stmt.run(
        ev.eventUid,
        ev.market,
        ev.symbol,
        ev.stockName ?? null,
        ev.brokerName,
        ev.publishDate,
        ev.title ?? null,
        ev.rating ?? null,
        ev.ratingChange || 'unknown',
        ev.fiscalYear ?? null,
        ev.epsForecast ?? null,
        ev.netProfit ?? null,
        ev.targetPrice ?? null,
        ev.currency ?? null,
        ev.reportUrl ?? null,
        ev.pdfUrl ?? null,
        ev.epsFy1 ?? null,
        ev.epsFy2 ?? null,
        ev.epsFy3 ?? null,
        ev.npFy1 ?? null,
        ev.npFy2 ?? null,
        ev.npFy3 ?? null,
        ev.attachPages ?? null,
        researchersJson,
        ev.source,
        ev.createdAt || now
      );
      if (Number(res.changes) > 0) inserted++;
    }
    db.exec('COMMIT');
    return inserted;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function brokerOrgKey(name: string): string {
  return name
    .replace(/股份|有限|责任|公司|证券|研究|所/g, '')
    .replace(/[（(](?:香港|中国)[）)]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

/**
 * Filter out events that duplicate an existing broker_event row on the same
 * (market, symbol, publish_date, normalised broker name). Used when merging
 * supplementary rating sources (e.g. 同花顺) on top of etnet / EastMoney HK F10.
 */
export function filterNewBrokerEventsByDateBroker(
  db: DatabaseSync,
  events: BrokerEventRecord[]
): BrokerEventRecord[] {
  if (events.length === 0) return [];
  const groups = new Map<string, Array<{ publish_date: string; broker_name: string }>>();
  const stmt = db.prepare('SELECT publish_date, broker_name FROM broker_event WHERE market = ? AND symbol = ?');
  for (const ev of events) {
    const gk = `${ev.market}:${ev.symbol}`;
    if (!groups.has(gk)) {
      groups.set(gk, stmt.all(ev.market, ev.symbol) as Array<{ publish_date: string; broker_name: string }>);
    }
  }
  const existingKeys = new Set<string>();
  for (const [gk, rows] of groups) {
    for (const r of rows) {
      existingKeys.add(`${gk}|${r.publish_date}|${brokerOrgKey(r.broker_name)}`);
    }
  }
  const out: BrokerEventRecord[] = [];
  const batchKeys = new Set<string>();
  for (const ev of events) {
    const key = `${ev.market}:${ev.symbol}|${ev.publishDate}|${brokerOrgKey(ev.brokerName)}`;
    if (existingKeys.has(key) || batchKeys.has(key)) continue;
    batchKeys.add(key);
    out.push(ev);
  }
  return out;
}

export function saveForecastChanges(db: DatabaseSync, changes: ForecastChangeRecord[]): number {
  if (changes.length === 0) return 0;
  const stmt = db.prepare(`
    INSERT INTO forecast_change (
      market, symbol, fiscal_year, metric, window_days, base_date, change_date,
      old_value, new_value, delta_abs, delta_pct, analyst_count, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(market, symbol, fiscal_year, metric, window_days, change_date, source) DO UPDATE SET
      base_date = excluded.base_date,
      old_value = excluded.old_value,
      new_value = excluded.new_value,
      delta_abs = excluded.delta_abs,
      delta_pct = excluded.delta_pct,
      analyst_count = excluded.analyst_count
  `);

  db.exec('BEGIN');
  try {
    for (const c of changes) {
      stmt.run(
        c.market,
        c.symbol,
        c.fiscalYear,
        c.metric,
        c.windowDays,
        c.baseDate,
        c.changeDate,
        c.oldValue,
        c.newValue,
        c.deltaAbs,
        c.deltaPct,
        c.analystCount ?? null,
        c.source
      );
    }
    db.exec('COMMIT');
    return changes.length;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// --- Watchlist ---

export function listWatchlistGroups(db: DatabaseSync): WatchlistGroup[] {
  const rows = db.prepare(`
    SELECT g.id, g.name, g.sort_order, g.created_at, COUNT(i.id) AS item_count
    FROM watchlist_groups g
    LEFT JOIN watchlist_items i ON i.group_id = g.id
    GROUP BY g.id
    ORDER BY g.sort_order ASC, g.id ASC
  `).all() as Array<{
    id: number;
    name: string;
    sort_order: number;
    created_at: string;
    item_count: number;
  }>;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    itemCount: r.item_count,
  }));
}

export function createWatchlistGroup(db: DatabaseSync, name: string): WatchlistGroup {
  const now = new Date().toISOString();
  const maxOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM watchlist_groups').get() as { m: number }).m;
  const res = db.prepare('INSERT INTO watchlist_groups (name, sort_order, created_at) VALUES (?, ?, ?)').run(
    name.trim(),
    maxOrder + 1,
    now
  );
  return {
    id: Number(res.lastInsertRowid),
    name: name.trim(),
    sortOrder: maxOrder + 1,
    createdAt: now,
    itemCount: 0,
  };
}

export function deleteWatchlistGroup(db: DatabaseSync, groupId: number): void {
  db.prepare('DELETE FROM watchlist_groups WHERE id = ?').run(groupId);
}

export function getWatchlistSymbolsByMarket(db: DatabaseSync, market?: Market): Array<{ market: Market; symbol: string }> {
  if (market) {
    return db
      .prepare('SELECT DISTINCT market, symbol FROM watchlist_items WHERE market = ? ORDER BY symbol ASC')
      .all(market) as Array<{ market: Market; symbol: string }>;
  }
  return db
    .prepare('SELECT DISTINCT market, symbol FROM watchlist_items ORDER BY market ASC, symbol ASC')
    .all() as Array<{ market: Market; symbol: string }>;
}

export function getWatchlistSet(db: DatabaseSync): Set<string> {
  const rows = db.prepare('SELECT DISTINCT market, symbol FROM watchlist_items').all() as Array<{
    market: string;
    symbol: string;
  }>;
  return new Set(rows.map((r) => `${r.market}:${r.symbol}`));
}

export function addWatchlistItems(
  db: DatabaseSync,
  groupId: number,
  items: Array<{ market: Market; symbol: string; name?: string; note?: string }>
): number {
  const now = new Date().toISOString();
  const insStock = db.prepare(`
    INSERT OR IGNORE INTO stocks (market, symbol, name, updated_at)
    VALUES (?, ?, ?, ?)
  `);
  const insItem = db.prepare(`
    INSERT INTO watchlist_items (group_id, market, symbol, note, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(group_id, market, symbol) DO UPDATE SET
      note = CASE WHEN excluded.note != '' THEN excluded.note ELSE watchlist_items.note END
  `);

  let count = 0;
  db.exec('BEGIN');
  try {
    for (const it of items) {
      insStock.run(it.market, it.symbol, it.name || it.symbol, now);
      const r = insItem.run(groupId, it.market, it.symbol, it.note || '', now);
      if (Number(r.changes) > 0) count++;
    }
    db.exec('COMMIT');
    return count;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function removeWatchlistItem(db: DatabaseSync, itemId: number): void {
  db.prepare('DELETE FROM watchlist_items WHERE id = ?').run(itemId);
}

export function clearWatchlistGroup(db: DatabaseSync, groupId: number): void {
  db.prepare('DELETE FROM watchlist_items WHERE group_id = ?').run(groupId);
}

export function listWatchlistItems(db: DatabaseSync, groupId?: number): WatchlistItem[] {
  const fxRates = getFxRates(db);
  const currentYear = new Date().getFullYear();

  const whereClause = groupId ? 'WHERE wi.group_id = ?' : '';
  const sql = `
    SELECT wi.id, wi.group_id, wg.name AS group_name, wi.market, wi.symbol, wi.note, wi.created_at,
           s.name AS stock_name, s.industry, s.latest_price, s.price_currency
    FROM watchlist_items wi
    JOIN watchlist_groups wg ON wg.id = wi.group_id
    LEFT JOIN stocks s ON s.market = wi.market AND s.symbol = wi.symbol
    ${whereClause}
    ORDER BY wg.sort_order ASC, wi.market ASC, wi.symbol ASC
  `;
  const baseRows = (groupId ? db.prepare(sql).all(groupId) : db.prepare(sql).all()) as Array<{
    id: number;
    group_id: number;
    group_name: string;
    market: Market;
    symbol: string;
    note: string;
    created_at: string;
    stock_name: string | null;
    industry: string | null;
    latest_price: number | null;
    price_currency: string | null;
  }>;

  const latestSnapStmt = db.prepare(`
    SELECT fiscal_year, value, currency, analyst_count, snapshot_date
    FROM forecast_snapshot
    WHERE market = ? AND symbol = ? AND metric = 'eps' AND is_actual = 0 AND fiscal_year >= ?
    ORDER BY snapshot_date DESC, fiscal_year ASC
    LIMIT 1
  `);

  const targetStmt = db.prepare(`
    SELECT metric, value, currency
    FROM forecast_snapshot
    WHERE market = ? AND symbol = ? AND metric IN ('target_price_mean', 'target_price_high', 'target_price_low')
    ORDER BY snapshot_date DESC, CASE WHEN metric = 'target_price_mean' THEN 0 ELSE 1 END ASC
    LIMIT 3
  `);

  const changeStmt = db.prepare(`
    SELECT window_days, delta_pct
    FROM forecast_change
    WHERE market = ? AND symbol = ? AND fiscal_year = ? AND metric = 'eps'
    ORDER BY change_date DESC
  `);

  return baseRows.map((row) => {
    const snap = latestSnapStmt.get(row.market, row.symbol, currentYear) as
      | { fiscal_year: number; value: number; currency: string; analyst_count: number | null; snapshot_date: string }
      | undefined;

    const targetRows = targetStmt.all(row.market, row.symbol) as Array<{
      metric: string;
      value: number;
      currency: string;
    }>;
    let targetMean: number | null = null;
    let targetCcy: string | null = null;
    if (targetRows.length > 0) {
      const exactMean = targetRows.find((t) => t.metric === 'target_price_mean');
      if (exactMean) {
        targetMean = exactMean.value;
        targetCcy = exactMean.currency;
      } else {
        targetMean = targetRows.reduce((acc, t) => acc + t.value, 0) / targetRows.length;
        targetCcy = targetRows[0].currency;
      }
    }

    let delta1d: number | null = null;
    let delta7d: number | null = null;
    let delta30d: number | null = null;
    if (snap) {
      const chgs = changeStmt.all(row.market, row.symbol, snap.fiscal_year) as Array<{
        window_days: number;
        delta_pct: number;
      }>;
      for (const c of chgs) {
        if (c.window_days === 1 && delta1d === null) delta1d = c.delta_pct;
        if (c.window_days === 7 && delta7d === null) delta7d = c.delta_pct;
        if (c.window_days === 30 && delta30d === null) delta30d = c.delta_pct;
      }
    }

    const forwardPe = computeForwardPe(
      row.latest_price,
      row.price_currency,
      snap?.value,
      snap?.currency,
      fxRates
    );
    const upsidePct = computeUpsidePct(
      row.latest_price,
      row.price_currency,
      targetMean,
      targetCcy || row.price_currency,
      fxRates
    );

    return {
      id: row.id,
      groupId: row.group_id,
      groupName: row.group_name,
      market: row.market,
      symbol: row.symbol,
      note: row.note,
      createdAt: row.created_at,
      stockName: row.stock_name,
      industry: row.industry,
      latestPrice: row.latest_price,
      priceCurrency: row.price_currency,
      epsCurrent: snap?.value ?? null,
      epsCurrency: snap?.currency ?? null,
      epsFiscalYear: snap?.fiscal_year ?? null,
      forwardPe,
      targetPriceMean: targetMean != null ? Number(targetMean.toFixed(2)) : null,
      upsidePct,
      analystCount: snap?.analyst_count ?? null,
      deltaPct1d: delta1d,
      deltaPct7d: delta7d,
      deltaPct30d: delta30d,
    };
  });
}

// --- Radar Queries ---

export interface RadarQueryOptions {
  market?: Market | 'ALL';
  windowDays: 1 | 7 | 30;
  fiscalYear?: number;
  scope: 'all' | 'watchlist';
  direction?: 'all' | 'up' | 'down';
  minAnalysts?: number;
  minDeltaPct?: number;
  search?: string;
  limit?: number;
}

export function queryRadarChanges(db: DatabaseSync, opts: RadarQueryOptions): {
  mode: 'changes' | 'baseline';
  latestDate: string | null;
  availableYears: number[];
  rows: RadarRow[];
} {
  const fxRates = getFxRates(db);
  const watchSet = getWatchlistSet(db);
  const currentYear = new Date().getFullYear();
  const targetYear = opts.fiscalYear || currentYear;
  const limit = opts.limit ?? 200;

  const yearRows = db
    .prepare(
      `SELECT DISTINCT fiscal_year FROM forecast_snapshot WHERE is_actual = 0 AND fiscal_year >= ? ORDER BY fiscal_year ASC LIMIT 5`
    )
    .all(currentYear) as Array<{ fiscal_year: number }>;
  const availableYears = yearRows.length > 0 ? yearRows.map((y) => y.fiscal_year) : [currentYear, currentYear + 1];

  const latestChangeRow = db
    .prepare(
      `SELECT MAX(change_date) AS dt FROM forecast_change WHERE metric = 'eps' AND window_days = ?`
    )
    .get(opts.windowDays) as { dt: string | null };

  // Build target price lookup map for latest date
  const targetMap = new Map<string, { mean: number; currency: string }>();
  const targetRows = db
    .prepare(`
      SELECT fs.market, fs.symbol,
             COALESCE(MAX(CASE WHEN fs.metric = 'target_price_mean' THEN fs.value END), AVG(fs.value)) AS mean_val,
             MAX(fs.currency) AS ccy
      FROM forecast_snapshot fs
      INNER JOIN (
        SELECT market, symbol, MAX(snapshot_date) AS max_dt
        FROM forecast_snapshot
        WHERE metric IN ('target_price_mean', 'target_price_high', 'target_price_low')
        GROUP BY market, symbol
      ) latest ON latest.market = fs.market AND latest.symbol = fs.symbol AND latest.max_dt = fs.snapshot_date
      WHERE fs.metric IN ('target_price_mean', 'target_price_high', 'target_price_low')
      GROUP BY fs.market, fs.symbol
    `)
    .all() as Array<{ market: string; symbol: string; mean_val: number; ccy: string }>;
  for (const t of targetRows) {
    targetMap.set(`${t.market}:${t.symbol}`, { mean: t.mean_val, currency: t.ccy });
  }

  // Native net_profit lookup for fiscal year
  const npMap = new Map<string, number>();
  const npRows = db
    .prepare(`
      SELECT fs.market, fs.symbol, fs.value
      FROM forecast_snapshot fs
      INNER JOIN (
        SELECT market, symbol, MAX(snapshot_date) AS max_dt
        FROM forecast_snapshot
        WHERE metric = 'net_profit' AND fiscal_year = ?
        GROUP BY market, symbol
      ) latest ON latest.market = fs.market AND latest.symbol = fs.symbol AND latest.max_dt = fs.snapshot_date
      WHERE fs.metric = 'net_profit' AND fs.fiscal_year = ?
    `)
    .all(targetYear, targetYear) as Array<{ market: string; symbol: string; value: number }>;
  for (const np of npRows) {
    npMap.set(`${np.market}:${np.symbol}`, np.value);
  }

  // If we have change records for this window, query changes; otherwise show Day-1 baseline consensus overview
  if (latestChangeRow.dt) {
    const conds: string[] = [`fc.metric = 'eps'`, `fc.window_days = ?`, `fc.fiscal_year = ?`, `fc.change_date = ?`];
    const params: Array<string | number> = [opts.windowDays, targetYear, latestChangeRow.dt];
    if (opts.market && opts.market !== 'ALL') {
      conds.push(`fc.market = ?`);
      params.push(opts.market);
    }
    if (opts.direction === 'up') conds.push(`fc.delta_pct > 0`);
    if (opts.direction === 'down') conds.push(`fc.delta_pct < 0`);
    if (opts.search && opts.search.trim()) {
      conds.push(`(fc.symbol LIKE ? OR s.name LIKE ? OR s.industry LIKE ?)`);
      const q = `%${opts.search.trim()}%`;
      params.push(q, q, q);
    }

    const sql = `
      SELECT fc.market, fc.symbol, fc.fiscal_year, fc.metric, fc.window_days,
             fc.old_value, fc.new_value, fc.delta_abs, fc.delta_pct, fc.analyst_count, fc.change_date, fc.source,
             s.name, s.industry, s.latest_price, s.price_currency, s.total_shares, s.market_cap,
             fs.currency AS eps_currency, fs.rating_buy, fs.rating_add, fs.rating_neutral, fs.rating_reduce, fs.rating_sell
      FROM forecast_change fc
      LEFT JOIN stocks s ON s.market = fc.market AND s.symbol = fc.symbol
      LEFT JOIN forecast_snapshot fs ON fs.market = fc.market AND fs.symbol = fc.symbol
        AND fs.fiscal_year = fc.fiscal_year AND fs.metric = fc.metric
        AND fs.source = fc.source AND fs.snapshot_date = fc.change_date
      WHERE ${conds.join(' AND ')}
      ORDER BY ABS(fc.delta_pct) DESC
      LIMIT 1500
    `;
    const raw = db.prepare(sql).all(...params) as Array<{
      market: Market;
      symbol: string;
      fiscal_year: number;
      metric: MetricType;
      window_days: 1 | 7 | 30;
      old_value: number;
      new_value: number;
      delta_abs: number;
      delta_pct: number;
      analyst_count: number | null;
      change_date: string;
      source: DataSource;
      name: string | null;
      industry: string | null;
      latest_price: number | null;
      price_currency: string | null;
      total_shares: number | null;
      market_cap: number | null;
      eps_currency: string | null;
      rating_buy: number | null;
      rating_add: number | null;
      rating_neutral: number | null;
      rating_reduce: number | null;
      rating_sell: number | null;
    }>;

    const minAnalysts = opts.minAnalysts ?? 0;
    const minDelta = opts.minDeltaPct ?? 0;

    const rows: RadarRow[] = [];
    for (const r of raw) {
      const key = `${r.market}:${r.symbol}`;
      const inWatchlist = watchSet.has(key);
      if (opts.scope === 'watchlist' && !inWatchlist) continue;
      // Watchlist items bypass noise filters; full market applies minAnalysts & minDelta
      if (!inWatchlist) {
        if ((r.analyst_count ?? 0) < minAnalysts) continue;
        if (Math.abs(r.delta_pct) < minDelta) continue;
      }
      const ccy = r.eps_currency || (r.market === 'CN' ? 'CNY' : r.market === 'HK' ? 'HKD' : 'USD');
      const target = targetMap.get(key);
      const nativeNp = npMap.get(key);
      const impliedNp = nativeNp ?? computeImpliedNetProfit(r.new_value, r.total_shares);

      rows.push({
        market: r.market,
        symbol: r.symbol,
        name: r.name || r.symbol,
        industry: r.industry,
        inWatchlist,
        fiscalYear: r.fiscal_year,
        metric: r.metric,
        windowDays: r.window_days,
        oldValue: r.old_value,
        newValue: r.new_value,
        deltaAbs: r.delta_abs,
        deltaPct: r.delta_pct,
        currency: ccy,
        analystCount: r.analyst_count,
        latestPrice: r.latest_price,
        priceCurrency: r.price_currency,
        priceCny:
          r.latest_price != null ? convertCurrency(r.latest_price, r.price_currency, 'CNY', fxRates) : null,
        marketCap: r.market_cap,
        marketCapCny:
          r.market_cap != null ? convertCurrency(r.market_cap, r.price_currency, 'CNY', fxRates) : null,
        forwardPe: computeForwardPe(r.latest_price, r.price_currency, r.new_value, ccy, fxRates),
        targetPriceMean: target ? Number(target.mean.toFixed(2)) : null,
        upsidePct: computeUpsidePct(r.latest_price, r.price_currency, target?.mean, target?.currency, fxRates),
        impliedNetProfit: impliedNp,
        impliedNetProfitCurrency: ccy,
        impliedNetProfitEstimated: nativeNp == null && impliedNp != null,
        ratingBuy: r.rating_buy,
        ratingAdd: r.rating_add,
        ratingNeutral: r.rating_neutral,
        ratingReduce: r.rating_reduce,
        ratingSell: r.rating_sell,
        changeDate: r.change_date,
        source: r.source,
      });
      if (rows.length >= limit) break;
    }

    return {
      mode: 'changes',
      latestDate: latestChangeRow.dt,
      availableYears,
      rows,
    };
  }

  // Day-1 Baseline mode: show latest consensus snapshots sorted by analyst coverage
  const latestSnapDateRow = db
    .prepare(`SELECT MAX(snapshot_date) AS dt FROM forecast_snapshot WHERE metric = 'eps'`)
    .get() as { dt: string | null };

  if (!latestSnapDateRow.dt) {
    return { mode: 'baseline', latestDate: null, availableYears, rows: [] };
  }

  const conds: string[] = [
    `fs.metric = 'eps'`,
    `fs.is_actual = 0`,
    `fs.fiscal_year = ?`,
    `fs.snapshot_date = latest.max_dt`,
  ];
  const params: Array<string | number> = [targetYear];
  if (opts.market && opts.market !== 'ALL') {
    conds.push(`fs.market = ?`);
    params.push(opts.market);
  }
  if (opts.search && opts.search.trim()) {
    conds.push(`(fs.symbol LIKE ? OR s.name LIKE ? OR s.industry LIKE ?)`);
    const q = `%${opts.search.trim()}%`;
    params.push(q, q, q);
  }

  const sql = `
    SELECT fs.market, fs.symbol, fs.fiscal_year, fs.metric, fs.value, fs.currency,
           fs.analyst_count, fs.rating_buy, fs.rating_add, fs.rating_neutral, fs.rating_reduce, fs.rating_sell,
           fs.snapshot_date, fs.source,
           s.name, s.industry, s.latest_price, s.price_currency, s.total_shares, s.market_cap
    FROM forecast_snapshot fs
    INNER JOIN (
      SELECT market, symbol, MAX(snapshot_date) AS max_dt
      FROM forecast_snapshot
      WHERE metric = 'eps' AND is_actual = 0 AND fiscal_year = ?
      GROUP BY market, symbol
    ) latest ON latest.market = fs.market AND latest.symbol = fs.symbol AND latest.max_dt = fs.snapshot_date
    LEFT JOIN stocks s ON s.market = fs.market AND s.symbol = fs.symbol
    WHERE ${conds.join(' AND ')}
    ORDER BY COALESCE(fs.analyst_count, 0) DESC, fs.symbol ASC
    LIMIT 1000
  `;
  const raw = db.prepare(sql).all(targetYear, ...params) as Array<{
    market: Market;
    symbol: string;
    fiscal_year: number;
    metric: MetricType;
    value: number;
    currency: string;
    analyst_count: number | null;
    rating_buy: number | null;
    rating_add: number | null;
    rating_neutral: number | null;
    rating_reduce: number | null;
    rating_sell: number | null;
    snapshot_date: string;
    source: DataSource;
    name: string | null;
    industry: string | null;
    latest_price: number | null;
    price_currency: string | null;
    total_shares: number | null;
    market_cap: number | null;
  }>;

  const minAnalysts = opts.minAnalysts ?? 0;
  const rows: RadarRow[] = [];
  for (const r of raw) {
    const key = `${r.market}:${r.symbol}`;
    const inWatchlist = watchSet.has(key);
    if (opts.scope === 'watchlist' && !inWatchlist) continue;
    if (!inWatchlist && (r.analyst_count ?? 0) < minAnalysts && r.market === 'CN') continue;

    const target = targetMap.get(key);
    const nativeNp = npMap.get(key);
    const impliedNp = nativeNp ?? computeImpliedNetProfit(r.value, r.total_shares);

    rows.push({
      market: r.market,
      symbol: r.symbol,
      name: r.name || r.symbol,
      industry: r.industry,
      inWatchlist,
      fiscalYear: r.fiscal_year,
      metric: r.metric,
      windowDays: opts.windowDays,
      oldValue: null,
      newValue: r.value,
      deltaAbs: null,
      deltaPct: null,
      currency: r.currency,
      analystCount: r.analyst_count,
      latestPrice: r.latest_price,
      priceCurrency: r.price_currency,
      priceCny:
        r.latest_price != null ? convertCurrency(r.latest_price, r.price_currency, 'CNY', fxRates) : null,
      marketCap: r.market_cap,
      marketCapCny:
        r.market_cap != null ? convertCurrency(r.market_cap, r.price_currency, 'CNY', fxRates) : null,
      forwardPe: computeForwardPe(r.latest_price, r.price_currency, r.value, r.currency, fxRates),
      targetPriceMean: target ? Number(target.mean.toFixed(2)) : null,
      upsidePct: computeUpsidePct(r.latest_price, r.price_currency, target?.mean, target?.currency, fxRates),
      impliedNetProfit: impliedNp,
      impliedNetProfitCurrency: r.currency,
      impliedNetProfitEstimated: nativeNp == null && impliedNp != null,
      ratingBuy: r.rating_buy,
      ratingAdd: r.rating_add,
      ratingNeutral: r.rating_neutral,
      ratingReduce: r.rating_reduce,
      ratingSell: r.rating_sell,
      changeDate: r.snapshot_date,
      source: r.source,
    });
    if (rows.length >= limit) break;
  }

  return {
    mode: 'baseline',
    latestDate: latestSnapDateRow.dt,
    availableYears,
    rows,
  };
}

export function queryBrokerEvents(
  db: DatabaseSync,
  opts: { market?: Market | 'ALL'; scope?: 'all' | 'watchlist'; ratingChange?: string; search?: string; limit?: number }
): BrokerEventRecord[] {
  const watchSet = getWatchlistSet(db);
  const conds: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (opts.market && opts.market !== 'ALL') {
    conds.push('be.market = ?');
    params.push(opts.market);
  }
  if (opts.ratingChange && opts.ratingChange !== 'all') {
    conds.push('be.rating_change = ?');
    params.push(opts.ratingChange);
  }
  if (opts.search && opts.search.trim()) {
    conds.push('(be.symbol LIKE ? OR be.stock_name LIKE ? OR be.broker_name LIKE ? OR be.title LIKE ?)');
    const q = `%${opts.search.trim()}%`;
    params.push(q, q, q, q);
  }

  const sql = `
    SELECT be.*, COALESCE(be.stock_name, s.name) AS resolved_name
    FROM broker_event be
    LEFT JOIN stocks s ON s.market = be.market AND s.symbol = be.symbol
    WHERE ${conds.join(' AND ')}
    ORDER BY be.publish_date DESC, be.id DESC
    LIMIT 600
  `;
  const raw = db.prepare(sql).all(...params) as Array<{
    id: number;
    event_uid: string;
    market: Market;
    symbol: string;
    resolved_name: string | null;
    broker_name: string;
    publish_date: string;
    title: string | null;
    rating: string | null;
    rating_change: RatingChangeType;
    fiscal_year: number | null;
    eps_forecast: number | null;
    net_profit: number | null;
    target_price: number | null;
    currency: string | null;
    report_url: string | null;
    pdf_url: string | null;
    eps_fy1: number | null;
    eps_fy2: number | null;
    eps_fy3: number | null;
    attach_pages: number | null;
    researchers: string | null;
    source: DataSource;
    created_at: string;
  }>;

  const limit = opts.limit ?? 150;
  const result: BrokerEventRecord[] = [];
  for (const r of raw) {
    if (opts.scope === 'watchlist' && !watchSet.has(`${r.market}:${r.symbol}`)) continue;
    const derivedPdf =
      r.pdf_url ||
      (r.event_uid.startsWith('em:')
        ? `https://pdf.dfcfw.com/pdf/H3_${encodeURIComponent(r.event_uid.slice(3))}_1.pdf`
        : null);
    result.push({
      id: r.id,
      eventUid: r.event_uid,
      market: r.market,
      symbol: r.symbol,
      stockName: r.resolved_name || r.symbol,
      brokerName: r.broker_name,
      researchers: parseResearchersJson(r.researchers),
      publishDate: r.publish_date,
      title: r.title,
      rating: r.rating,
      ratingChange: r.rating_change,
      fiscalYear: r.fiscal_year,
      epsForecast: r.eps_forecast,
      epsFy1: r.eps_fy1,
      epsFy2: r.eps_fy2,
      epsFy3: r.eps_fy3,
      netProfit: r.net_profit,
      targetPrice: r.target_price,
      currency: r.currency,
      reportUrl: r.report_url,
      pdfUrl: derivedPdf,
      attachPages: r.attach_pages,
      source: r.source,
      createdAt: r.created_at,
    });
    if (result.length >= limit) break;
  }
  return result;
}

// --- Stock Detail ---

export function getStockDetail(db: DatabaseSync, market: Market, symbol: string): StockDetailResponse | null {
  const fxRates = getFxRates(db);
  const stockRow = db
    .prepare('SELECT * FROM stocks WHERE market = ? AND symbol = ?')
    .get(market, symbol) as
    | {
        market: Market;
        symbol: string;
        secucode: string | null;
        name: string;
        industry: string | null;
        price_currency: string | null;
        latest_price: number | null;
        prev_close: number | null;
        total_shares: number | null;
        market_cap: number | null;
        float_market_cap: number | null;
        pe_ttm: number | null;
        price_date: string | null;
        updated_at: string;
      }
    | undefined;

  if (!stockRow) return null;

  const stock: StockRecord = {
    market: stockRow.market,
    symbol: stockRow.symbol,
    secucode: stockRow.secucode,
    name: stockRow.name,
    industry: stockRow.industry,
    priceCurrency: stockRow.price_currency,
    latestPrice: stockRow.latest_price,
    prevClose: stockRow.prev_close,
    totalShares: stockRow.total_shares,
    marketCap: stockRow.market_cap,
    floatMarketCap: stockRow.float_market_cap,
    peTtm: stockRow.pe_ttm,
    priceDate: stockRow.price_date,
    updatedAt: stockRow.updated_at,
  };

  const watchGroups = (
    db
      .prepare('SELECT group_id FROM watchlist_items WHERE market = ? AND symbol = ?')
      .all(market, symbol) as Array<{ group_id: number }>
  ).map((r) => r.group_id);

  // Latest snapshots per fiscal year & metric
  const snapRows = db
    .prepare(`
      SELECT fs.*
      FROM forecast_snapshot fs
      INNER JOIN (
        SELECT fiscal_year, metric, MAX(snapshot_date) AS max_dt
        FROM forecast_snapshot
        WHERE market = ? AND symbol = ?
        GROUP BY fiscal_year, metric
      ) latest ON latest.fiscal_year = fs.fiscal_year
        AND latest.metric = fs.metric
        AND latest.max_dt = fs.snapshot_date
      WHERE fs.market = ? AND fs.symbol = ?
      ORDER BY fs.fiscal_year ASC
    `)
    .all(market, symbol, market, symbol) as Array<{
    fiscal_year: number;
    period_end: string | null;
    is_actual: number;
    metric: MetricType;
    value: number;
    currency: string;
    analyst_count: number | null;
    rating_buy: number | null;
    rating_add: number | null;
    rating_neutral: number | null;
    rating_reduce: number | null;
    rating_sell: number | null;
    snapshot_date: string;
    source: DataSource;
  }>;

  // Group by fiscal year
  const fyMap = new Map<number, StockDetailResponse['fiscalYears'][number]>();
  let globalTargetHigh: number | null = null;
  let globalTargetLow: number | null = null;
  let globalTargetMean: number | null = null;
  let globalTargetCcy: string | null = null;

  for (const s of snapRows) {
    if (s.metric === 'target_price_high') {
      globalTargetHigh = s.value;
      globalTargetCcy = s.currency;
    }
    if (s.metric === 'target_price_low') {
      globalTargetLow = s.value;
      globalTargetCcy = s.currency;
    }
    if (s.metric === 'target_price_mean') {
      globalTargetMean = s.value;
      globalTargetCcy = s.currency;
    }
  }
  if (globalTargetMean == null && globalTargetHigh != null && globalTargetLow != null) {
    globalTargetMean = Number(((globalTargetHigh + globalTargetLow) / 2).toFixed(2));
  }

  for (const s of snapRows) {
    if (s.fiscal_year <= 0) continue;
    if (!fyMap.has(s.fiscal_year)) {
      fyMap.set(s.fiscal_year, {
        fiscalYear: s.fiscal_year,
        isActual: Boolean(s.is_actual),
        periodEnd: s.period_end,
        eps: null,
        epsCurrency: null,
        netProfit: null,
        netProfitEstimated: false,
        netProfitCurrency: null,
        dps: null,
        targetPriceHigh: globalTargetHigh,
        targetPriceLow: globalTargetLow,
        targetPriceMean: globalTargetMean,
        forwardPe: null,
        upsidePct: computeUpsidePct(
          stock.latestPrice,
          stock.priceCurrency,
          globalTargetMean,
          globalTargetCcy || stock.priceCurrency,
          fxRates
        ),
        analystCount: s.analyst_count,
        ratingBuy: s.rating_buy,
        ratingAdd: s.rating_add,
        ratingNeutral: s.rating_neutral,
        ratingReduce: s.rating_reduce,
        ratingSell: s.rating_sell,
        snapshotDate: s.snapshot_date,
        source: s.source,
      });
    }
    const entry = fyMap.get(s.fiscal_year)!;
    if (s.metric === 'eps') {
      entry.eps = s.value;
      entry.epsCurrency = s.currency;
      entry.isActual = Boolean(s.is_actual);
      entry.periodEnd = s.period_end || entry.periodEnd;
      entry.analystCount = s.analyst_count ?? entry.analystCount;
      entry.ratingBuy = s.rating_buy ?? entry.ratingBuy;
      entry.ratingAdd = s.rating_add ?? entry.ratingAdd;
      entry.ratingNeutral = s.rating_neutral ?? entry.ratingNeutral;
      entry.ratingReduce = s.rating_reduce ?? entry.ratingReduce;
      entry.ratingSell = s.rating_sell ?? entry.ratingSell;
      entry.forwardPe = computeForwardPe(stock.latestPrice, stock.priceCurrency, s.value, s.currency, fxRates);
    } else if (s.metric === 'net_profit') {
      entry.netProfit = s.value;
      entry.netProfitCurrency = s.currency;
      entry.netProfitEstimated = false;
    } else if (s.metric === 'dps') {
      entry.dps = s.value;
    }
  }

  // Fill estimated net profit for years missing native net profit (e.g. A-share)
  for (const entry of fyMap.values()) {
    if (entry.netProfit == null && entry.eps != null && stock.totalShares != null) {
      entry.netProfit = computeImpliedNetProfit(entry.eps, stock.totalShares);
      entry.netProfitCurrency = entry.epsCurrency || stock.priceCurrency || null;
      entry.netProfitEstimated = true;
    }
  }

  // Historical series (EPS + net_profit + price_history)
  const histSnaps = db
    .prepare(`
      SELECT snapshot_date, fiscal_year, metric, value, currency, analyst_count
      FROM forecast_snapshot
      WHERE market = ? AND symbol = ? AND metric IN ('eps', 'net_profit') AND is_actual = 0
      ORDER BY snapshot_date ASC, fiscal_year ASC
    `)
    .all(market, symbol) as Array<{
    snapshot_date: string;
    fiscal_year: number;
    metric: string;
    value: number;
    currency: string;
    analyst_count: number | null;
  }>;

  const priceRows = db
    .prepare(`SELECT price_date, close_price FROM price_history WHERE market = ? AND symbol = ? ORDER BY price_date ASC`)
    .all(market, symbol) as Array<{ price_date: string; close_price: number }>;
  const priceByDate = new Map(priceRows.map((p) => [p.price_date, p.close_price]));

  const histMap = new Map<
    string,
    {
      date: string;
      fiscalYear: number;
      eps: number | null;
      netProfit: number | null;
      netProfitCurrency: string | null;
      price: number | null;
      analystCount: number | null;
    }
  >();

  // Pre-seed official 2026 fixed-FY daily series (FY2026/FY2027/FY2028) from bundled history_2026.json.gz
  for (const seedPt of getFixedFyHistoryForStock(market, symbol)) {
    const key = `${seedPt.date}#${seedPt.fiscalYear}`;
    histMap.set(key, {
      date: seedPt.date,
      fiscalYear: seedPt.fiscalYear,
      eps: null,
      netProfit: seedPt.netProfit,
      netProfitCurrency: seedPt.netProfitCurrency,
      price: seedPt.price,
      analystCount: null,
    });
  }

  for (const h of histSnaps) {
    const key = `${h.snapshot_date}#${h.fiscal_year}`;
    if (!histMap.has(key)) {
      histMap.set(key, {
        date: h.snapshot_date,
        fiscalYear: h.fiscal_year,
        eps: null,
        netProfit: null,
        netProfitCurrency: h.currency || null,
        price: priceByDate.get(h.snapshot_date) ?? stock.latestPrice ?? null,
        analystCount: h.analyst_count,
      });
    }
    const item = histMap.get(key)!;
    if (h.metric === 'eps') {
      item.eps = h.value;
      item.analystCount = h.analyst_count ?? item.analystCount;
      if (!item.netProfitCurrency) item.netProfitCurrency = h.currency;
    } else if (h.metric === 'net_profit') {
      item.netProfit = h.value;
      item.netProfitCurrency = h.currency;
    }
  }
  for (const item of histMap.values()) {
    if (item.netProfit == null && item.eps != null && stock.totalShares != null) {
      item.netProfit = computeImpliedNetProfit(item.eps, stock.totalShares);
    }
  }

  // Rolling 12M history from lightweight bundled 2026 dataset + live tail merge
  const rollingHistory = getRollingHistoryForStock(market, symbol);
  if (market === 'CN' && rollingHistory.length > 0 && stock.priceDate) {
    const lastSeedDate = rollingHistory[rollingHistory.length - 1].date;
    if (stock.priceDate > lastSeedDate) {
      const yr = Number(stock.priceDate.slice(0, 4));
      const fyCurr = fyMap.get(yr);
      const fyNext = fyMap.get(yr + 1);
      const dtObj = new Date(`${stock.priceDate}T00:00:00`);
      const yearEnd = new Date(`${yr}-12-31T00:00:00`);
      const remainDays = Math.max(0, Math.round((yearEnd.getTime() - dtObj.getTime()) / 86400000));
      const wCurr = remainDays / 365;
      let rollingNp: number | null = null;
      if (fyCurr?.netProfit != null && fyNext?.netProfit != null) {
        rollingNp = fyCurr.netProfit * wCurr + fyNext.netProfit * (1 - wCurr);
      } else {
        rollingNp = fyCurr?.netProfit ?? fyNext?.netProfit ?? null;
      }
      if (rollingNp != null || stock.latestPrice != null) {
        rollingHistory.push({
          date: stock.priceDate,
          netProfit: rollingNp,
          price: stock.latestPrice ?? null,
          currency: 'CNY',
        });
      }
    }
  }

  const changesRaw = db
    .prepare(`
      SELECT * FROM forecast_change
      WHERE market = ? AND symbol = ?
      ORDER BY change_date DESC, window_days ASC
      LIMIT 100
    `)
    .all(market, symbol) as Array<{
    id: number;
    market: Market;
    symbol: string;
    fiscal_year: number;
    metric: MetricType;
    window_days: 1 | 7 | 30;
    base_date: string;
    change_date: string;
    old_value: number;
    new_value: number;
    delta_abs: number;
    delta_pct: number;
    analyst_count: number | null;
    source: DataSource;
  }>;

  const brokerEvents = db
    .prepare(`
      SELECT * FROM broker_event
      WHERE market = ? AND symbol = ?
      ORDER BY publish_date DESC, id DESC
      LIMIT 500
    `)
    .all(market, symbol) as Array<{
    id: number;
    event_uid: string;
    market: Market;
    symbol: string;
    stock_name: string | null;
    broker_name: string;
    publish_date: string;
    title: string | null;
    rating: string | null;
    rating_change: RatingChangeType;
    fiscal_year: number | null;
    eps_forecast: number | null;
    net_profit: number | null;
    target_price: number | null;
    currency: string | null;
    report_url: string | null;
    pdf_url: string | null;
    eps_fy1: number | null;
    eps_fy2: number | null;
    eps_fy3: number | null;
    np_fy1: number | null;
    np_fy2: number | null;
    np_fy3: number | null;
    attach_pages: number | null;
    researchers: string | null;
    source: DataSource;
    created_at: string;
  }>;

  const sortedFiscalYears = Array.from(fyMap.values()).sort((a, b) => a.fiscalYear - b.fiscalYear);
  const dynamicFy1 =
    sortedFiscalYears.find((f) => !f.isActual)?.fiscalYear ??
    sortedFiscalYears[0]?.fiscalYear ??
    new Date().getFullYear();

  // For HK stocks: assemble 2026 daily close price curve + merged broker target price / rating events
  let hkPriceHistory: StockDetailResponse['hkPriceHistory'];
  let hkTargetEvents: StockDetailResponse['hkTargetEvents'];
  if (market === 'HK') {
    const pxMap = new Map<string, { date: string; price: number; currency: string }>();
    for (const pt of getHkPriceHistoryForStock(symbol)) {
      pxMap.set(pt.date, pt);
    }
    for (const pr of priceRows) {
      if (pr.price_date >= '2026-01-01' && pr.close_price > 0) {
        pxMap.set(pr.price_date, {
          date: pr.price_date,
          price: pr.close_price,
          currency: stock.priceCurrency || 'HKD',
        });
      }
    }
    if (stock.priceDate && stock.priceDate >= '2026-01-01' && stock.latestPrice != null && stock.latestPrice > 0) {
      pxMap.set(stock.priceDate, {
        date: stock.priceDate,
        price: stock.latestPrice,
        currency: stock.priceCurrency || 'HKD',
      });
    }
    hkPriceHistory = Array.from(pxMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    const normOrg = (s: string) =>
      s.replace(/股份|有限|责任|公司|证券|\(香港\)/g, '').replace(/\s+/g, '').trim();
    const evMap = new Map<
      string,
      {
        date: string;
        brokerName: string;
        rating: string | null;
        targetPrice: number | null;
        currency: string;
        source: string;
      }
    >();

    // Live DB broker events (etnet + eastmoney_hk_rating) take precedence
    for (const b of brokerEvents) {
      if (!b.publish_date || b.publish_date < '2026-01-01') continue;
      const key = `${b.publish_date}#${normOrg(b.broker_name) || b.broker_name}`;
      const existing = evMap.get(key);
      const tp = b.target_price != null && b.target_price > 0 ? b.target_price : null;
      if (!existing || (existing.targetPrice == null && tp != null)) {
        evMap.set(key, {
          date: b.publish_date,
          brokerName: b.broker_name,
          rating: b.rating,
          targetPrice: tp,
          currency: stock.priceCurrency || 'HKD',
          source: b.source,
        });
      }
    }
    // Complement with bundled 2026 HK ratings/target prices
    for (const sr of getHkSeedRatingsForStock(symbol)) {
      const key = `${sr.date}#${normOrg(sr.brokerName) || sr.brokerName}`;
      const existing = evMap.get(key);
      if (!existing) {
        evMap.set(key, sr);
      } else if (existing.targetPrice == null && sr.targetPrice != null) {
        existing.targetPrice = sr.targetPrice;
      }
    }
    hkTargetEvents = Array.from(evMap.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  return {
    stock,
    indexBadges: getStockIndexBadges(market, symbol),
    inWatchlist: watchGroups.length > 0,
    watchlistGroups: watchGroups,
    fxRates,
    fiscalYears: sortedFiscalYears,
    history: Array.from(histMap.values()),
    rollingHistory,
    hkPriceHistory,
    hkTargetEvents,
    changes: changesRaw.map((c) => ({
      id: c.id,
      market: c.market,
      symbol: c.symbol,
      fiscalYear: c.fiscal_year,
      metric: c.metric,
      windowDays: c.window_days,
      baseDate: c.base_date,
      changeDate: c.change_date,
      oldValue: c.old_value,
      newValue: c.new_value,
      deltaAbs: c.delta_abs,
      deltaPct: c.delta_pct,
      analystCount: c.analyst_count,
      source: c.source,
    })),
    brokerEvents: brokerEvents.map((b) => {
      const derivedPdf =
        b.pdf_url ||
        (b.event_uid.startsWith('em:')
          ? `https://pdf.dfcfw.com/pdf/H3_${encodeURIComponent(b.event_uid.slice(3))}_1.pdf`
          : null);

      let resolvedFy = b.fiscal_year;
      let resolvedEps = b.eps_forecast;
      let resolvedExactNp: number | null = b.net_profit;

      if (b.source === 'eastmoney_report') {
        const pubYear = Number((b.publish_date || '').slice(0, 4));
        if (Number.isFinite(pubYear) && pubYear > 2000) {
          if (dynamicFy1 === pubYear) {
            if (b.eps_fy1 != null) {
              resolvedFy = dynamicFy1;
              resolvedEps = b.eps_fy1;
            }
            if (b.np_fy1 != null) resolvedExactNp = b.np_fy1;
          } else if (dynamicFy1 === pubYear + 1) {
            if (b.eps_fy2 != null) {
              resolvedFy = dynamicFy1;
              resolvedEps = b.eps_fy2;
            }
            if (b.np_fy2 != null) resolvedExactNp = b.np_fy2;
          } else if (dynamicFy1 === pubYear + 2) {
            if (b.eps_fy3 != null) {
              resolvedFy = dynamicFy1;
              resolvedEps = b.eps_fy3;
            }
            if (b.np_fy3 != null) resolvedExactNp = b.np_fy3;
          }
        }
      }

      const resolvedNetProfit =
        resolvedExactNp != null
          ? resolvedExactNp
          : resolvedEps != null && stock.totalShares != null
          ? computeImpliedNetProfit(resolvedEps, stock.totalShares)
          : null;

      return {
        id: b.id,
        eventUid: b.event_uid,
        market: b.market,
        symbol: b.symbol,
        stockName: b.stock_name,
        brokerName: b.broker_name,
        researchers: parseResearchersJson(b.researchers),
        publishDate: b.publish_date,
        title: b.title,
        rating: b.rating,
        ratingChange: b.rating_change,
        fiscalYear: resolvedFy,
        epsForecast: resolvedEps,
        epsFy1: b.eps_fy1,
        epsFy2: b.eps_fy2,
        epsFy3: b.eps_fy3,
        npFy1: b.np_fy1,
        npFy2: b.np_fy2,
        npFy3: b.np_fy3,
        netProfit: resolvedNetProfit,
        targetPrice: b.target_price,
        currency: b.currency,
        reportUrl: b.report_url,
        pdfUrl: derivedPdf,
        attachPages: b.attach_pages,
        source: b.source,
        createdAt: b.created_at,
      };
    }),
  };
}

export function needsStockReportRefresh(
  db: DatabaseSync,
  market: Market,
  symbol: string,
  today: string
): boolean {
  const row = db
    .prepare('SELECT synced_date FROM stock_report_sync_log WHERE market = ? AND symbol = ?')
    .get(market, symbol) as { synced_date?: string } | undefined;
  return row?.synced_date !== today;
}

export function markStockReportRefreshed(
  db: DatabaseSync,
  market: Market,
  symbol: string,
  today: string
): void {
  db.prepare(`
    INSERT INTO stock_report_sync_log (market, symbol, synced_date) VALUES (?, ?, ?)
    ON CONFLICT(market, symbol) DO UPDATE SET synced_date = excluded.synced_date
  `).run(market, symbol, today);
}

export function getBrokerEventsByAnalyst(
  db: DatabaseSync,
  analystCode: string,
  analystName?: string | null,
  limit = 40
): BrokerEventRecord[] {
  const conds: string[] = [];
  const params: Array<string | number> = [];
  if (analystCode.trim()) {
    conds.push(`be.researchers LIKE ?`);
    params.push(`%"id":"${analystCode.trim()}"%`);
  }
  if (analystName && analystName.trim()) {
    conds.push(`be.researchers LIKE ?`);
    params.push(`%"name":"${analystName.trim()}"%`);
  }
  if (conds.length === 0) return [];

  const rows = db
    .prepare(`
      SELECT be.*, COALESCE(be.stock_name, s.name) AS resolved_name
      FROM broker_event be
      LEFT JOIN stocks s ON s.market = be.market AND s.symbol = be.symbol
      WHERE be.researchers IS NOT NULL AND (${conds.join(' OR ')})
      ORDER BY be.publish_date DESC, be.id DESC
      LIMIT ?
    `)
    .all(...params, limit) as Array<{
    id: number;
    event_uid: string;
    market: Market;
    symbol: string;
    resolved_name: string | null;
    broker_name: string;
    researchers: string | null;
    publish_date: string;
    title: string | null;
    rating: string | null;
    rating_change: RatingChangeType;
    fiscal_year: number | null;
    eps_forecast: number | null;
    net_profit: number | null;
    target_price: number | null;
    currency: string | null;
    report_url: string | null;
    pdf_url: string | null;
    attach_pages: number | null;
    source: DataSource;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    eventUid: r.event_uid,
    market: r.market,
    symbol: r.symbol,
    stockName: r.resolved_name || r.symbol,
    brokerName: r.broker_name,
    researchers: parseResearchersJson(r.researchers),
    publishDate: r.publish_date,
    title: r.title,
    rating: r.rating,
    ratingChange: r.rating_change,
    fiscalYear: r.fiscal_year,
    epsForecast: r.eps_forecast,
    netProfit: r.net_profit,
    targetPrice: r.target_price,
    currency: r.currency,
    reportUrl: r.report_url,
    pdfUrl:
      r.pdf_url ||
      (r.event_uid.startsWith('em:')
        ? `https://pdf.dfcfw.com/pdf/H3_${encodeURIComponent(r.event_uid.slice(3))}_1.pdf`
        : null),
    attachPages: r.attach_pages,
    source: r.source,
    createdAt: r.created_at,
  }));
}

export function countStocksByMarket(db: DatabaseSync, market: Market): number {
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM stocks WHERE market = ?')
    .get(market) as { cnt: number };
  return row.cnt;
}

export function hasStockConsensus(db: DatabaseSync, market: Market, symbol: string): boolean {
  const row = db
    .prepare(`SELECT 1 AS ok FROM forecast_snapshot WHERE market = ? AND symbol = ? AND metric = 'eps' LIMIT 1`)
    .get(market, symbol) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

export function searchStocks(db: DatabaseSync, q: string, market?: Market): StockRecord[] {
  const trimmed = q.trim();
  const like = `%${trimmed}%`;
  const whereMarket = market ? 's.market = ? AND ' : '';
  const sql = `
    SELECT s.*,
           EXISTS(
             SELECT 1 FROM forecast_snapshot fs
             WHERE fs.market = s.market AND fs.symbol = s.symbol AND fs.metric = 'eps'
           ) AS has_consensus
    FROM stocks s
    WHERE ${whereMarket}(s.symbol LIKE ? OR s.name LIKE ? OR s.industry LIKE ?)
    ORDER BY
      CASE WHEN s.symbol = ? THEN 0 WHEN s.symbol LIKE ? THEN 1 ELSE 2 END ASC,
      has_consensus DESC,
      COALESCE(s.market_cap, 0) DESC
    LIMIT 30
  `;
  const prefixLike = `${trimmed}%`;
  const params = market
    ? [market, like, like, like, trimmed, prefixLike]
    : [like, like, like, trimmed, prefixLike];

  const rows = db.prepare(sql).all(...params) as Array<{
    market: Market;
    symbol: string;
    secucode: string | null;
    name: string;
    industry: string | null;
    price_currency: string | null;
    latest_price: number | null;
    prev_close: number | null;
    total_shares: number | null;
    market_cap: number | null;
    float_market_cap: number | null;
    pe_ttm: number | null;
    price_date: string | null;
    updated_at: string;
    has_consensus: number;
  }>;
  return rows.map((r) => ({
    market: r.market,
    symbol: r.symbol,
    secucode: r.secucode,
    name: r.name,
    industry: r.industry,
    priceCurrency: r.price_currency,
    latestPrice: r.latest_price,
    prevClose: r.prev_close,
    totalShares: r.total_shares,
    marketCap: r.market_cap,
    floatMarketCap: r.float_market_cap,
    peTtm: r.pe_ttm,
    priceDate: r.price_date,
    updatedAt: r.updated_at,
    hasConsensus: Boolean(r.has_consensus),
  }));
}

// --- Sync Runs ---

export function createSyncRun(db: DatabaseSync, triggerType: TriggerType, markets: Market[]): number {
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO sync_runs (trigger_type, markets, status, started_at) VALUES (?, ?, 'running', ?)`
    )
    .run(triggerType, JSON.stringify(markets), now);
  return Number(res.lastInsertRowid);
}

export function finishSyncRun(
  db: DatabaseSync,
  id: number,
  data: {
    status: 'success' | 'partial' | 'failed';
    recordsSaved: number;
    eventsSaved: number;
    changesFound: number;
    errorMessage?: string | null;
  }
): void {
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE sync_runs
    SET status = ?, records_saved = ?, events_saved = ?, changes_found = ?, error_message = ?, finished_at = ?
    WHERE id = ?
  `).run(
    data.status,
    data.recordsSaved,
    data.eventsSaved,
    data.changesFound,
    data.errorMessage ?? null,
    now,
    id
  );
}

export function listSyncRuns(db: DatabaseSync, limit = 30): SyncRunRecord[] {
  const rows = db
    .prepare('SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?')
    .all(limit) as Array<{
    id: number;
    trigger_type: TriggerType;
    markets: string;
    status: 'running' | 'success' | 'partial' | 'failed';
    records_saved: number;
    events_saved: number;
    changes_found: number;
    error_message: string | null;
    started_at: string;
    finished_at: string | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    triggerType: r.trigger_type,
    markets: JSON.parse(r.markets) as Market[],
    status: r.status,
    recordsSaved: r.records_saved,
    eventsSaved: r.events_saved,
    changesFound: r.changes_found,
    errorMessage: r.error_message,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  }));
}

export function getDashboardSummary(db: DatabaseSync): {
  totalStocks: { CN: number; HK: number; US: number };
  watchlistCount: number;
  todayUpCount: number;
  todayDownCount: number;
  watchlistChangedCount: number;
  recentBrokerEventCount: number;
  lastSync: SyncRunRecord | null;
} {
  const counts = db
    .prepare(`SELECT market, COUNT(DISTINCT symbol) AS cnt FROM forecast_snapshot WHERE metric = 'eps' GROUP BY market`)
    .all() as Array<{ market: Market; cnt: number }>;
  const totalStocks = { CN: 0, HK: 0, US: 0 };
  for (const c of counts) totalStocks[c.market] = c.cnt;

  const watchlistCount = (
    db.prepare(`SELECT COUNT(DISTINCT market || ':' || symbol) AS cnt FROM watchlist_items`).get() as { cnt: number }
  ).cnt;

  const latestChgDate = (
    db.prepare(`SELECT MAX(change_date) AS dt FROM forecast_change WHERE window_days = 1 AND metric = 'eps'`).get() as {
      dt: string | null;
    }
  ).dt;

  let todayUpCount = 0;
  let todayDownCount = 0;
  let watchlistChangedCount = 0;
  if (latestChgDate) {
    todayUpCount = (
      db
        .prepare(
          `SELECT COUNT(DISTINCT market || ':' || symbol) AS cnt FROM forecast_change WHERE change_date = ? AND window_days = 1 AND metric = 'eps' AND delta_pct > 0`
        )
        .get(latestChgDate) as { cnt: number }
    ).cnt;
    todayDownCount = (
      db
        .prepare(
          `SELECT COUNT(DISTINCT market || ':' || symbol) AS cnt FROM forecast_change WHERE change_date = ? AND window_days = 1 AND metric = 'eps' AND delta_pct < 0`
        )
        .get(latestChgDate) as { cnt: number }
    ).cnt;
    watchlistChangedCount = (
      db
        .prepare(`
          SELECT COUNT(DISTINCT fc.market || ':' || fc.symbol) AS cnt
          FROM forecast_change fc
          INNER JOIN watchlist_items wi ON wi.market = fc.market AND wi.symbol = fc.symbol
          WHERE fc.change_date = ? AND fc.window_days = 1 AND fc.metric = 'eps'
        `)
        .get(latestChgDate) as { cnt: number }
    ).cnt;
  }

  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const recentBrokerEventCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM broker_event WHERE publish_date >= ?').get(weekAgo) as { cnt: number }
  ).cnt;

  const lastRuns = listSyncRuns(db, 1);
  return {
    totalStocks,
    watchlistCount,
    todayUpCount,
    todayDownCount,
    watchlistChangedCount,
    recentBrokerEventCount,
    lastSync: lastRuns[0] ?? null,
  };
}

// --- Financial statements cache ---

export interface StoredFinancialReport {
  market: Market;
  symbol: string;
  fiscalYear: number;
  periodEnd: string;
  periodType: string;
  periodLabel: string;
  currency: string | null;
  unitLabel: string | null;
  unitScale: number;
  currentLabel: string | null;
  priorLabel: string | null;
  announcementTitle: string | null;
  announcementUrl: string | null;
  pdfUrl: string | null;
  publishedAt: string | null;
  source: string;
  /** parser/mapping version used to build this cache entry (0 = legacy) */
  parserVersion?: number;
  fetchedAt: string;
}

export interface StoredFinancialRow {
  statement: string;
  rowOrder: number;
  rowKind: string;
  indent: number;
  label: string;
  noteRef: string | null;
  current: number | null;
  prior: number | null;
  rawCurrent?: string | null;
  rawPrior?: string | null;
}

export interface StoredFinancialReportWithRows extends StoredFinancialReport {
  id: number;
  rows: StoredFinancialRow[];
}

export function getCachedFinancialReport(
  db: DatabaseSync,
  market: Market,
  symbol: string,
  periodEnd: string,
  periodType: string
): StoredFinancialReportWithRows | null {
  const row = db
    .prepare(
      `SELECT * FROM financial_report WHERE market = ? AND symbol = ? AND period_end = ? AND period_type = ?`
    )
    .get(market, symbol, periodEnd, periodType) as
    | {
        id: number;
        market: Market;
        symbol: string;
        fiscal_year: number;
        period_end: string;
        period_type: string;
        period_label: string;
        currency: string | null;
        unit_label: string | null;
        unit_scale: number;
        current_label: string | null;
        prior_label: string | null;
        announcement_title: string | null;
        announcement_url: string | null;
        pdf_url: string | null;
        published_at: string | null;
        source: string;
        parser_version: number;
        fetched_at: string;
      }
    | undefined;
  if (!row) return null;
  const rows = db
    .prepare(
      `SELECT statement, row_order, row_kind, indent, label, note_ref, value_current, value_prior, raw_current, raw_prior
       FROM financial_statement_row WHERE report_id = ? ORDER BY statement, row_order`
    )
    .all(row.id) as Array<{
    statement: string;
    row_order: number;
    row_kind: string;
    indent: number;
    label: string;
    note_ref: string | null;
    value_current: number | null;
    value_prior: number | null;
    raw_current: string | null;
    raw_prior: string | null;
  }>;
  return {
    id: row.id,
    market: row.market,
    symbol: row.symbol,
    fiscalYear: row.fiscal_year,
    periodEnd: row.period_end,
    periodType: row.period_type,
    periodLabel: row.period_label,
    currency: row.currency,
    unitLabel: row.unit_label,
    unitScale: row.unit_scale,
    currentLabel: row.current_label,
    priorLabel: row.prior_label,
    announcementTitle: row.announcement_title,
    announcementUrl: row.announcement_url,
    pdfUrl: row.pdf_url,
    publishedAt: row.published_at,
    source: row.source,
    parserVersion: row.parser_version,
    fetchedAt: row.fetched_at,
    rows: rows.map((r) => ({
      statement: r.statement,
      rowOrder: r.row_order,
      rowKind: r.row_kind,
      indent: r.indent,
      label: r.label,
      noteRef: r.note_ref,
      current: r.value_current,
      prior: r.value_prior,
      rawCurrent: r.raw_current,
      rawPrior: r.raw_prior,
    })),
  };
}

export function listCachedFinancialReports(
  db: DatabaseSync,
  market: Market,
  symbol: string
): Array<{
  periodEnd: string;
  periodType: string;
  periodLabel: string;
  currency: string | null;
  unitLabel: string | null;
  announcementTitle: string | null;
  announcementUrl: string | null;
  pdfUrl: string | null;
  source: string;
  fetchedAt: string;
}> {
  const rows = db
    .prepare(
      `SELECT period_end, period_type, period_label, currency, unit_label, announcement_title,
              announcement_url, pdf_url, source, fetched_at
       FROM financial_report WHERE market = ? AND symbol = ? ORDER BY period_end DESC`
    )
    .all(market, symbol) as Array<{
    period_end: string;
    period_type: string;
    period_label: string;
    currency: string | null;
    unit_label: string | null;
    announcement_title: string | null;
    announcement_url: string | null;
    pdf_url: string | null;
    source: string;
    fetched_at: string;
  }>;
  return rows.map((r) => ({
    periodEnd: r.period_end,
    periodType: r.period_type,
    periodLabel: r.period_label,
    currency: r.currency,
    unitLabel: r.unit_label,
    announcementTitle: r.announcement_title,
    announcementUrl: r.announcement_url,
    pdfUrl: r.pdf_url,
    source: r.source,
    fetchedAt: r.fetched_at,
  }));
}

export function saveFinancialReport(
  db: DatabaseSync,
  report: StoredFinancialReport,
  rows: StoredFinancialRow[]
): number {
  db.exec('BEGIN');
  try {
    const existing = db
      .prepare(
        `SELECT id FROM financial_report WHERE market = ? AND symbol = ? AND period_end = ? AND period_type = ?`
      )
      .get(report.market, report.symbol, report.periodEnd, report.periodType) as { id: number } | undefined;
    let reportId: number;
    if (existing) {
      reportId = existing.id;
      db.prepare(
        `UPDATE financial_report SET fiscal_year = ?, period_label = ?, currency = ?, unit_label = ?, unit_scale = ?,
           current_label = ?, prior_label = ?, announcement_title = ?, announcement_url = ?, pdf_url = ?,
           published_at = ?, source = ?, parser_version = ?, fetched_at = ? WHERE id = ?`
      ).run(
        report.fiscalYear,
        report.periodLabel,
        report.currency,
        report.unitLabel,
        report.unitScale,
        report.currentLabel,
        report.priorLabel,
        report.announcementTitle,
        report.announcementUrl,
        report.pdfUrl,
        report.publishedAt,
        report.source,
        report.parserVersion ?? 0,
        report.fetchedAt,
        reportId
      );
      db.prepare('DELETE FROM financial_statement_row WHERE report_id = ?').run(reportId);
    } else {
      const res = db
        .prepare(
          `INSERT INTO financial_report (market, symbol, fiscal_year, period_end, period_type, period_label,
             currency, unit_label, unit_scale, current_label, prior_label, announcement_title, announcement_url,
             pdf_url, published_at, source, parser_version, fetched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          report.market,
          report.symbol,
          report.fiscalYear,
          report.periodEnd,
          report.periodType,
          report.periodLabel,
          report.currency,
          report.unitLabel,
          report.unitScale,
          report.currentLabel,
          report.priorLabel,
          report.announcementTitle,
          report.announcementUrl,
          report.pdfUrl,
          report.publishedAt,
          report.source,
          report.parserVersion ?? 0,
          report.fetchedAt
        );
      reportId = Number(res.lastInsertRowid);
    }
    const ins = db.prepare(
      `INSERT INTO financial_statement_row (report_id, statement, row_order, row_kind, indent, label, note_ref,
         value_current, value_prior, raw_current, raw_prior)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of rows) {
      ins.run(
        reportId,
        r.statement,
        r.rowOrder,
        r.rowKind,
        r.indent,
        r.label,
        r.noteRef,
        r.current,
        r.prior,
        r.rawCurrent ?? null,
        r.rawPrior ?? null
      );
    }
    db.exec('COMMIT');
    return reportId;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
