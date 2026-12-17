import type { DatabaseSync } from 'node:sqlite';
import type { DataSource, ForecastChangeRecord, Market, MetricType } from '../../shared/types.js';
import { saveForecastChanges } from '../db/repositories.js';
import { daysAgoDateString } from '../adapters/types.js';

interface SnapRow {
  market: Market;
  symbol: string;
  fiscal_year: number;
  metric: MetricType;
  value: number;
  analyst_count: number | null;
  source: DataSource;
  snapshot_date: string;
}

/**
 * Recompute 1D, 7D, and 30D consensus changes for `changeDate`.
 * - For window 1 (1D): compares `changeDate` snapshot against the most recent earlier snapshot (< changeDate).
 * - For window 7 / 30: compares `changeDate` snapshot against the closest snapshot on or before (changeDate - N days),
 *   falling back to the earliest available snapshot earlier than changeDate if at least 2 days exist.
 */
export function computeForecastChangesForDate(
  db: DatabaseSync,
  changeDate: string,
  markets?: Market[]
): ForecastChangeRecord[] {
  const marketFilter = markets && markets.length > 0 ? markets : (['CN', 'HK', 'US'] as Market[]);
  const placeholders = marketFilter.map(() => '?').join(',');

  const currentSnaps = db
    .prepare(
      `
      SELECT market, symbol, fiscal_year, metric, value, analyst_count, source, snapshot_date
      FROM forecast_snapshot
      WHERE snapshot_date = ?
        AND is_actual = 0
        AND metric IN ('eps', 'net_profit')
        AND market IN (${placeholders})
      `
    )
    .all(changeDate, ...marketFilter) as unknown as SnapRow[];

  if (currentSnaps.length === 0) return [];

  const prevLatestStmt = db.prepare(`
    SELECT value, snapshot_date
    FROM forecast_snapshot
    WHERE market = ? AND symbol = ? AND fiscal_year = ? AND metric = ? AND source = ?
      AND snapshot_date < ?
    ORDER BY snapshot_date DESC
    LIMIT 1
  `);

  const onOrBeforeStmt = db.prepare(`
    SELECT value, snapshot_date
    FROM forecast_snapshot
    WHERE market = ? AND symbol = ? AND fiscal_year = ? AND metric = ? AND source = ?
      AND snapshot_date <= ?
    ORDER BY snapshot_date DESC
    LIMIT 1
  `);

  const earliestAfterStmt = db.prepare(`
    SELECT value, snapshot_date
    FROM forecast_snapshot
    WHERE market = ? AND symbol = ? AND fiscal_year = ? AND metric = ? AND source = ?
      AND snapshot_date > ? AND snapshot_date < ?
    ORDER BY snapshot_date ASC
    LIMIT 1
  `);

  const baseDateObj = new Date(`${changeDate}T12:00:00`);
  const cutoff7 = daysAgoDateString(7, baseDateObj);
  const cutoff30 = daysAgoDateString(30, baseDateObj);

  const changes: ForecastChangeRecord[] = [];

  for (const snap of currentSnaps) {
    // 1D change (vs immediately previous snapshot date)
    const prev1 = prevLatestStmt.get(
      snap.market,
      snap.symbol,
      snap.fiscal_year,
      snap.metric,
      snap.source,
      changeDate
    ) as { value: number; snapshot_date: string } | undefined;

    if (prev1 && Math.abs(prev1.value) > 1e-9) {
      const deltaAbs = snap.value - prev1.value;
      if (Math.abs(deltaAbs) > 1e-6) {
        changes.push({
          market: snap.market,
          symbol: snap.symbol,
          fiscalYear: snap.fiscal_year,
          metric: snap.metric,
          windowDays: 1,
          baseDate: prev1.snapshot_date,
          changeDate,
          oldValue: prev1.value,
          newValue: snap.value,
          deltaAbs: Number(deltaAbs.toFixed(4)),
          deltaPct: Number((deltaAbs / Math.abs(prev1.value)).toFixed(6)),
          analystCount: snap.analyst_count,
          source: snap.source,
        });
      }
    }

    // 7D and 30D rolling changes
    for (const [windowDays, cutoff] of [
      [7, cutoff7],
      [30, cutoff30],
    ] as const) {
      let base = onOrBeforeStmt.get(
        snap.market,
        snap.symbol,
        snap.fiscal_year,
        snap.metric,
        snap.source,
        cutoff
      ) as { value: number; snapshot_date: string } | undefined;

      if (!base) {
        // Use earliest snapshot inside the window if DB has < N days of history
        base = earliestAfterStmt.get(
          snap.market,
          snap.symbol,
          snap.fiscal_year,
          snap.metric,
          snap.source,
          cutoff,
          changeDate
        ) as { value: number; snapshot_date: string } | undefined;
      }

      if (base && Math.abs(base.value) > 1e-9) {
        const deltaAbs = snap.value - base.value;
        if (Math.abs(deltaAbs) > 1e-6) {
          changes.push({
            market: snap.market,
            symbol: snap.symbol,
            fiscalYear: snap.fiscal_year,
            metric: snap.metric,
            windowDays,
            baseDate: base.snapshot_date,
            changeDate,
            oldValue: base.value,
            newValue: snap.value,
            deltaAbs: Number(deltaAbs.toFixed(4)),
            deltaPct: Number((deltaAbs / Math.abs(base.value)).toFixed(6)),
            analystCount: snap.analyst_count,
            source: snap.source,
          });
        }
      }
    }
  }

  saveForecastChanges(db, changes);
  return changes;
}
