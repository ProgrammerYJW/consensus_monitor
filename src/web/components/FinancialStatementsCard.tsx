import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, FileText, Info } from 'lucide-react';
import type { Market } from '../../shared/types.js';
import {
  STATEMENT_LABELS,
  type FinancialPeriod,
  type FinancialStatementPayload,
  type FinancialStatementRow,
  type StatementType,
  type StatementView,
} from '../../shared/financials.js';
import { formatEpsByCurrency, formatNetProfitByCurrency } from '../../shared/valuation.js';
import { api } from '../api/client.js';

interface Props {
  market: Market;
  symbol: string;
}

const PAGE_SIZE = 25;

function formatValue(v: number | null, row: FinancialStatementRow, currency: string | null): string {
  if (v == null || !Number.isFinite(v)) return '—';
  if (row.isCount) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (row.isPerShare) return formatEpsByCurrency(v, currency);
  return formatNetProfitByCurrency(v, currency);
}

const RowsTable: React.FC<{
  rows: FinancialStatementRow[];
  payload: FinancialStatementPayload;
  rowKeyPrefix: string;
}> = ({ rows, payload, rowKeyPrefix }) => (
  <div className="mt-3 overflow-x-auto">
    <table className="w-full text-xs">
      <thead>
        <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <th className="px-2 py-2 text-left font-medium">科目</th>
          <th className="px-2 py-2 text-center font-medium">附注</th>
          <th className="px-2 py-2 text-right font-medium">{payload.currentLabel}</th>
          <th className="px-2 py-2 text-right font-medium">{payload.priorLabel}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
        {rows.map((r, idx) => (
          <tr
            key={`${rowKeyPrefix}${idx}`}
            className={
              r.kind === 'heading'
                ? 'bg-slate-50/70 dark:bg-slate-800/40'
                : r.kind === 'subtotal'
                ? 'font-semibold text-slate-900 dark:text-slate-100'
                : 'text-slate-700 dark:text-slate-300'
            }
          >
            <td className="px-2 py-1.5" style={{ paddingLeft: `${8 + Math.max(0, r.indent) * 14}px` }}>
              {r.label || ''}
            </td>
            <td className="px-2 py-1.5 text-center text-slate-400">{r.noteRef || ''}</td>
            <td className="px-2 py-1.5 text-right font-mono tabular-nums">
              {r.kind === 'heading' ? '' : formatValue(r.current, r, payload.currency)}
            </td>
            <td className="px-2 py-1.5 text-right font-mono tabular-nums">
              {r.kind === 'heading' ? '' : formatValue(r.prior, r, payload.currency)}
            </td>
          </tr>
        ))}
        {rows.length === 0 && (
          <tr>
            <td colSpan={4} className="px-2 py-6 text-center text-slate-400">
              该期公告未解析出该报表
            </td>
          </tr>
        )}
      </tbody>
    </table>
  </div>
);

export const FinancialStatementsCard: React.FC<Props> = ({ market, symbol }) => {
  const supported = market === 'CN' || market === 'HK';
  const [periods, setPeriods] = useState<FinancialPeriod[]>([]);
  const [statement, setStatement] = useState<StatementType>('income');
  const [periodEnd, setPeriodEnd] = useState<string>('');
  const [view, setView] = useState<StatementView>('cumulative');
  const [payload, setPayload] = useState<FinancialStatementPayload | null>(null);
  const [loadingPeriods, setLoadingPeriods] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; url?: string | null; title?: string | null } | null>(null);
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPeriods([]);
    setPayload(null);
    setError(null);
    setPeriodEnd('');
    setPage(0);
    if (!supported) return;
    let cancelled = false;
    setLoadingPeriods(true);
    api
      .getFinancialPeriods(market, symbol)
      .then((res) => {
        if (cancelled) return;
        setPeriods(res.periods);
        setPeriodEnd(res.periods[0]?.periodEnd || '');
      })
      .catch((err) => {
        if (cancelled) return;
        setError({ message: err instanceof Error ? err.message : '加载报告期失败' });
      })
      .finally(() => {
        if (!cancelled) setLoadingPeriods(false);
      });
    return () => {
      cancelled = true;
    };
  }, [market, symbol, supported]);

  useEffect(() => {
    if (!supported || !periodEnd) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPage(0);
    api
      .getFinancialStatement(market, symbol, statement, periodEnd, view)
      .then((res) => {
        if (!cancelled) setPayload(res);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const e = err as Error & { announcementUrl?: string | null; announcementTitle?: string | null };
        setPayload(null);
        setError({ message: e.message || '加载失败', url: e.announcementUrl, title: e.announcementTitle });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [market, symbol, statement, periodEnd, view, supported]);

  const paginated = statement !== 'income';
  const rows = payload?.rows || [];
  const pageCount = paginated ? Math.max(1, Math.ceil(rows.length / PAGE_SIZE)) : 1;
  const visibleRows: FinancialStatementRow[] = useMemo(() => {
    if (!paginated) return rows;
    return rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  }, [rows, page, paginated]);

  if (!supported) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">财务报表</h2>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          目前仅支持 A 股（东方财富 F10）与港股（港交所披露易公告解析）的财务报表。
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">财务报表</h2>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            先选报表，再选报告期；利润表 / 现金流量表可选「本财年截止这一期（累计）」或「单独看这一期」。
          </p>
        </div>
        {payload?.announcementUrl && (
          <a
            href={payload.announcementUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 transition hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-300"
          >
            <FileText className="h-3 w-3" />
            公司公告原文
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>

      {/* Step 1: statement */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {(['income', 'balance', 'cashflow'] as StatementType[]).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setStatement(s)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              statement === s
                ? 'bg-blue-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            {STATEMENT_LABELS[s]}
          </button>
        ))}
      </div>

      {/* Step 2: period + Step 3: view */}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          报告期
          <select
            value={periodEnd}
            onChange={(e) => setPeriodEnd(e.target.value)}
            disabled={loadingPeriods || periods.length === 0}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            {periods.map((p) => (
              <option key={`${p.periodEnd}-${p.periodType}`} value={p.periodEnd}>
                {p.periodLabel}（{p.periodEnd}）{p.cached ? ' · 已缓存' : ''}
              </option>
            ))}
          </select>
        </label>

        {statement !== 'balance' && (
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
            {(
              [
                ['cumulative', '本财年截止这一期（累计）'],
                ['single', '单独看这一期'],
              ] as Array<[StatementView, string]>
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
                  view === v
                    ? 'bg-white text-blue-700 shadow-2xs dark:bg-slate-900 dark:text-blue-300'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {loadingPeriods && (
        <p className="mt-4 text-xs text-slate-400">正在获取可用报告期…</p>
      )}
      {loading && (
        <p className="mt-4 text-xs text-slate-400">
          正在获取报表数据{market === 'HK' ? '（首次查看会下载并解析港交所公告 PDF，请稍候数秒）' : ''}…
        </p>
      )}

      {error && (
        <div className="mt-4 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
          <p>{error.message}</p>
          {error.url && (
            <a
              href={error.url}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-flex items-center gap-1 font-medium underline"
            >
              {error.title || '查看公司公告原文'}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}

      {payload && !loading && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-1 text-[11px] text-slate-500 sm:grid-cols-3 dark:text-slate-400">
            <span>报告期：{payload.period.periodEnd}（{payload.period.periodLabel}）</span>
            <span>
              币种 / 单位：{payload.currency || '—'}
              {payload.unitLabel ? ` · ${payload.unitLabel}` : ''}
            </span>
            <span>
              口径：
              {payload.statement === 'balance'
                ? '时点数据'
                : payload.view === 'single'
                ? '单独看这一期'
                : '本财年截止这一期（累计）'}
            </span>
            <span>本期列：{payload.currentLabel}</span>
            <span>上期列：{payload.priorLabel}</span>
          </div>

          {payload.note && (
            <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{payload.note}</span>
            </p>
          )}

          <RowsTable rows={visibleRows} payload={payload} rowKeyPrefix={`${page}-`} />

          {paginated && pageCount > 1 && (
            <div className="mt-3 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                第 {page + 1}/{pageCount} 页 · 共 {rows.length} 行
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="rounded-md border border-slate-200 px-2 py-1 disabled:opacity-40 dark:border-slate-700"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={page >= pageCount - 1}
                  onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                  className="rounded-md border border-slate-200 px-2 py-1 disabled:opacity-40 dark:border-slate-700"
                >
                  下一页
                </button>
              </div>
            </div>
          )}

          <p className="mt-3 text-[11px] text-slate-400">
            数值口径与一致预期一致：绝对值 ≥ 1 亿显示为「亿」，不足 1 亿显示为「万」，保留两位小数；每股类科目按每股原值保留两位小数。公告原始单位：
            {payload.unitLabel || '元'}。
          </p>

          {payload.statement === 'income' && (
            <div className="mt-5 border-t border-slate-100 pt-4 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-white">经调整净利润及计算过程</h3>
              {!payload.adjusted || payload.adjusted.rows.length === 0 ? (
                <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                  {payload.adjusted?.note || '该期公告未披露经调整净利润（或未识别到调节表），请查看公告原文。'}
                </p>
              ) : (
                <>
                  {payload.adjusted.note && (
                    <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                      {payload.adjusted.note}
                    </p>
                  )}
                  <RowsTable rows={payload.adjusted.rows} payload={payload} rowKeyPrefix="adj-" />
                  <p className="mt-2 text-[11px] text-slate-400">
                    经调整净利润为公司披露的非准则口径；上表为其调节计算过程（自公告原文提取），并非准则报表科目。
                  </p>
                  {!payload.adjusted.found && (
                    <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                      未在调节表中识别到「经调整净利润」合计行，请以公告原文为准。
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
