import type { Market } from './types.js';

export type StatementType = 'income' | 'balance' | 'cashflow';
export type StatementView = 'cumulative' | 'single';
export type FinancialPeriodType = 'q1' | 'interim' | 'q3' | 'annual' | 'other';

export const STATEMENT_LABELS: Record<StatementType, string> = {
  income: '利润表',
  balance: '资产负债表',
  cashflow: '现金流量表',
};

export const PERIOD_TYPE_LABELS: Record<FinancialPeriodType, string> = {
  q1: '一季报',
  interim: '中报',
  q3: '三季报',
  annual: '年报',
  other: '报告',
};

export interface FinancialPeriod {
  periodEnd: string;
  periodType: FinancialPeriodType;
  /** e.g. 2025年报 / 2026中报 */
  periodLabel: string;
  fiscalYear: number;
  currency: string | null;
  unitLabel: string | null;
  announcementTitle: string | null;
  announcementUrl: string | null;
  pdfUrl: string | null;
  cached: boolean;
  source: string;
}

export interface FinancialStatementRow {
  label: string;
  noteRef: string | null;
  current: number | null;
  prior: number | null;
  indent: number;
  kind: 'heading' | 'item' | 'subtotal' | 'total';
  /** per-share line item (e.g. 每股基本盈利): keep per-share value, no 亿/万 scaling */
  isPerShare?: boolean;
  /** share-count line item (e.g. 股份數目): plain number, no currency scaling */
  isCount?: boolean;
}

export interface AdjustedNetProfitBlock {
  /** reconciliation rows (reported profit → adjusted net profit) */
  rows: FinancialStatementRow[];
  /** whether an adjusted net profit total line was found in the announcement */
  found: boolean;
  note?: string;
}

export interface FinancialStatementPayload {
  market: Market;
  symbol: string;
  stockName?: string | null;
  statement: StatementType;
  view: StatementView;
  period: FinancialPeriod;
  currency: string | null;
  unitLabel: string | null;
  currentLabel: string;
  priorLabel: string;
  rows: FinancialStatementRow[];
  announcementTitle: string | null;
  announcementUrl: string | null;
  pdfUrl: string | null;
  source: string;
  /** Notes about derivation / parsing caveats. */
  note?: string;
  /** only present for the income statement */
  adjusted?: AdjustedNetProfitBlock;
}

export function statementLabel(t: StatementType): string {
  return STATEMENT_LABELS[t];
}
