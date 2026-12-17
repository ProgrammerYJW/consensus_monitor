import type { BrokerEventRecord, ForecastRecord, StockRecord } from '../../shared/types.js';

export interface AdapterSyncResult {
  stocks: StockRecord[];
  forecasts: ForecastRecord[];
  brokerEvents: BrokerEventRecord[];
  warnings: string[];
}

export function todayDateString(date = new Date()): string {
  // Local calendar YYYY-MM-DD (Asia/Shanghai or host local timezone)
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function daysAgoDateString(days: number, base = new Date()): string {
  const dt = new Date(base.getTime() - days * 86400000);
  return todayDateString(dt);
}
