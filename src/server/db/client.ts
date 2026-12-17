import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, ensureDataDir } from '../config.js';
import { FALLBACK_FX_RATES } from '../../shared/valuation.js';

let singletonDb: DatabaseSync | null = null;

export const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS stocks (
    market         TEXT NOT NULL,
    symbol         TEXT NOT NULL,
    secucode       TEXT,
    name           TEXT NOT NULL,
    industry       TEXT,
    price_currency TEXT,
    latest_price   REAL,
    prev_close     REAL,
    total_shares   REAL,
    market_cap     REAL,
    float_market_cap REAL,
    pe_ttm         REAL,
    price_date     TEXT,
    updated_at     TEXT NOT NULL,
    PRIMARY KEY (market, symbol)
);

CREATE TABLE IF NOT EXISTS forecast_snapshot (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    market         TEXT    NOT NULL,
    symbol         TEXT    NOT NULL,
    fiscal_year    INTEGER NOT NULL,
    period_end     TEXT,
    is_actual      INTEGER NOT NULL DEFAULT 0,
    metric         TEXT    NOT NULL,
    value          REAL    NOT NULL,
    currency       TEXT    NOT NULL,
    analyst_count  INTEGER,
    rating_buy     INTEGER,
    rating_add     INTEGER,
    rating_neutral INTEGER,
    rating_reduce  INTEGER,
    rating_sell    INTEGER,
    source         TEXT    NOT NULL,
    snapshot_date  TEXT    NOT NULL,
    updated_at     TEXT    NOT NULL,
    UNIQUE (market, symbol, fiscal_year, metric, source, snapshot_date)
);
CREATE INDEX IF NOT EXISTS idx_snap_lookup ON forecast_snapshot (market, symbol, metric, fiscal_year, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_snap_date   ON forecast_snapshot (snapshot_date, market, metric);

CREATE TABLE IF NOT EXISTS price_history (
    market       TEXT NOT NULL,
    symbol       TEXT NOT NULL,
    price_date   TEXT NOT NULL,
    close_price  REAL NOT NULL,
    currency     TEXT NOT NULL,
    total_shares REAL,
    PRIMARY KEY (market, symbol, price_date)
);

CREATE TABLE IF NOT EXISTS forecast_change (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    market         TEXT    NOT NULL,
    symbol         TEXT    NOT NULL,
    fiscal_year    INTEGER NOT NULL,
    metric         TEXT    NOT NULL,
    window_days    INTEGER NOT NULL,
    base_date      TEXT    NOT NULL,
    change_date    TEXT    NOT NULL,
    old_value      REAL    NOT NULL,
    new_value      REAL    NOT NULL,
    delta_abs      REAL    NOT NULL,
    delta_pct      REAL    NOT NULL,
    analyst_count  INTEGER,
    source         TEXT    NOT NULL,
    UNIQUE (market, symbol, fiscal_year, metric, window_days, change_date, source)
);
CREATE INDEX IF NOT EXISTS idx_chg_radar ON forecast_change (change_date, window_days, market, delta_pct);

CREATE TABLE IF NOT EXISTS broker_event (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    event_uid      TEXT    NOT NULL UNIQUE,
    market         TEXT    NOT NULL,
    symbol         TEXT    NOT NULL,
    stock_name     TEXT,
    broker_name    TEXT    NOT NULL,
    publish_date   TEXT    NOT NULL,
    title          TEXT,
    rating         TEXT,
    rating_change  TEXT    NOT NULL DEFAULT 'unknown',
    fiscal_year    INTEGER,
    eps_forecast   REAL,
    net_profit     REAL,
    target_price   REAL,
    currency       TEXT,
    report_url     TEXT,
    pdf_url        TEXT,
    eps_fy1        REAL,
    eps_fy2        REAL,
    eps_fy3        REAL,
    np_fy1         REAL,
    np_fy2         REAL,
    np_fy3         REAL,
    attach_pages   INTEGER,
    researchers    TEXT,
    source         TEXT    NOT NULL,
    created_at     TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_broker_date   ON broker_event (publish_date DESC, market);
CREATE INDEX IF NOT EXISTS idx_broker_symbol ON broker_event (market, symbol, publish_date DESC);

CREATE TABLE IF NOT EXISTS stock_report_sync_log (
    market      TEXT NOT NULL,
    symbol      TEXT NOT NULL,
    synced_date TEXT NOT NULL,
    PRIMARY KEY (market, symbol)
);

CREATE TABLE IF NOT EXISTS watchlist_groups (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlist_items (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id   INTEGER NOT NULL REFERENCES watchlist_groups(id) ON DELETE CASCADE,
    market     TEXT    NOT NULL,
    symbol     TEXT    NOT NULL,
    note       TEXT    DEFAULT '',
    created_at TEXT    NOT NULL,
    UNIQUE (group_id, market, symbol)
);

CREATE TABLE IF NOT EXISTS sync_runs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger_type  TEXT NOT NULL,
    markets       TEXT NOT NULL,
    status        TEXT NOT NULL,
    records_saved INTEGER DEFAULT 0,
    events_saved  INTEGER DEFAULT 0,
    changes_found INTEGER DEFAULT 0,
    error_message TEXT,
    started_at    TEXT NOT NULL,
    finished_at   TEXT
);

CREATE TABLE IF NOT EXISTS fx_rates (
    pair       TEXT PRIMARY KEY,
    rate       REAL NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS financial_report (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    market             TEXT    NOT NULL,
    symbol             TEXT    NOT NULL,
    fiscal_year        INTEGER NOT NULL,
    period_end         TEXT    NOT NULL,
    period_type        TEXT    NOT NULL,
    period_label       TEXT    NOT NULL,
    currency           TEXT,
    unit_label         TEXT,
    unit_scale         REAL    NOT NULL DEFAULT 1,
    current_label      TEXT,
    prior_label        TEXT,
    announcement_title TEXT,
    announcement_url   TEXT,
    pdf_url            TEXT,
    published_at       TEXT,
    source             TEXT    NOT NULL,
    parser_version     INTEGER NOT NULL DEFAULT 0,
    fetched_at         TEXT    NOT NULL,
    UNIQUE (market, symbol, period_end, period_type)
);

CREATE TABLE IF NOT EXISTS financial_statement_row (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id     INTEGER NOT NULL REFERENCES financial_report(id) ON DELETE CASCADE,
    statement     TEXT    NOT NULL,
    row_order     INTEGER NOT NULL,
    row_kind      TEXT    NOT NULL DEFAULT 'item',
    indent        INTEGER NOT NULL DEFAULT 0,
    label         TEXT    NOT NULL,
    note_ref      TEXT,
    value_current REAL,
    value_prior   REAL,
    raw_current   TEXT,
    raw_prior     TEXT,
    UNIQUE (report_id, statement, row_order)
);
CREATE INDEX IF NOT EXISTS idx_fin_report ON financial_report (market, symbol, period_end DESC);
CREATE INDEX IF NOT EXISTS idx_fin_rows   ON financial_statement_row (report_id, statement, row_order);
`;

export function createDatabase(dbPath: string = DB_PATH, seedDefaults = true): DatabaseSync {
  if (dbPath !== ':memory:') {
    ensureDataDir();
  }
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA_SQL);
  runMigrations(db);
  if (seedDefaults) {
    seedInitialData(db);
  }
  return db;
}

function runMigrations(db: DatabaseSync): void {
  const cols = db.prepare('PRAGMA table_info(broker_event)').all() as Array<{ name: string }>;
  const existing = new Set(cols.map((c) => c.name));
  const additions: Array<[string, string]> = [
    ['pdf_url', 'TEXT'],
    ['eps_fy1', 'REAL'],
    ['eps_fy2', 'REAL'],
    ['eps_fy3', 'REAL'],
    ['np_fy1', 'REAL'],
    ['np_fy2', 'REAL'],
    ['np_fy3', 'REAL'],
    ['attach_pages', 'INTEGER'],
    ['researchers', 'TEXT'],
  ];
  for (const [col, def] of additions) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE broker_event ADD COLUMN ${col} ${def}`);
    }
  }

  // financial_report gained a parser_version column (cache invalidation)
  const finCols = db.prepare('PRAGMA table_info(financial_report)').all() as Array<{ name: string }>;
  if (finCols.length > 0 && !finCols.some((c) => c.name === 'parser_version')) {
    db.exec('ALTER TABLE financial_report ADD COLUMN parser_version INTEGER NOT NULL DEFAULT 0');
  }

  // stocks gained a float_market_cap column (流通市值)
  const stockCols = db.prepare('PRAGMA table_info(stocks)').all() as Array<{ name: string }>;
  if (stockCols.length > 0 && !stockCols.some((c) => c.name === 'float_market_cap')) {
    db.exec('ALTER TABLE stocks ADD COLUMN float_market_cap REAL');
  }
}

export function getDb(): DatabaseSync {
  if (!singletonDb) {
    singletonDb = createDatabase(DB_PATH, true);
  }
  return singletonDb;
}

export function closeDb(): void {
  if (singletonDb) {
    singletonDb.close();
    singletonDb = null;
  }
}

export function seedInitialData(db: DatabaseSync): void {
  const now = new Date().toISOString();

  // Seed fallback FX rates if empty
  const fxCount = (db.prepare('SELECT COUNT(*) AS cnt FROM fx_rates').get() as { cnt: number }).cnt;
  if (fxCount === 0) {
    const insertFx = db.prepare('INSERT OR IGNORE INTO fx_rates (pair, rate, updated_at) VALUES (?, ?, ?)');
    for (const [pair, rate] of Object.entries(FALLBACK_FX_RATES)) {
      insertFx.run(pair, rate, now);
    }
  }

  // Seed empty default watchlist groups only on fresh DB (no pre-populated stocks)
  const groupCount = (db.prepare('SELECT COUNT(*) AS cnt FROM watchlist_groups').get() as { cnt: number }).cnt;
  if (groupCount === 0) {
    db.exec('BEGIN');
    try {
      const insGroup = db.prepare('INSERT INTO watchlist_groups (name, sort_order, created_at) VALUES (?, ?, ?)');
      insGroup.run('核心持仓', 1, now);
      insGroup.run('重点跟踪', 2, now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
