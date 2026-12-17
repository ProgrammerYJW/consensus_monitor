import type { DatabaseSync } from 'node:sqlite';
import type { Market, RadarRow } from '../../shared/types.js';
import {
  formatEpsByCurrency,
  formatNetProfitByCurrency,
  formatSourceLabel,
  getMarketFlagEmoji,
} from '../../shared/valuation.js';
import { queryBrokerEvents, queryRadarChanges } from '../db/repositories.js';

function csvEscape(val: unknown): string {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportRadarAsCsv(rows: RadarRow[]): string {
  const headers = [
    '市场',
    '代码',
    '名称',
    '行业',
    '自选',
    '财年',
    '窗口(天)',
    '原EPS',
    '最新EPS',
    '变动幅度(%)',
    '记账本位币',
    '覆盖机构数',
    '收盘价',
    'PE一致预期',
    '一致预期目标价',
    '目标价空间(%)',
    '一致预期净利润',
    '日期',
    '来源',
  ];

  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        getMarketFlagEmoji(r.market),
        r.symbol,
        r.name,
        r.industry ?? '',
        r.inWatchlist ? '是' : '否',
        r.fiscalYear,
        r.windowDays,
        r.oldValue != null ? r.oldValue.toFixed(2) : '',
        r.newValue.toFixed(2),
        r.deltaPct != null ? (r.deltaPct * 100).toFixed(2) : '',
        r.currency,
        r.analystCount ?? '',
        r.latestPrice != null ? r.latestPrice.toFixed(2) : '',
        r.forwardPe ?? '',
        r.targetPriceMean != null ? r.targetPriceMean.toFixed(2) : '',
        r.upsidePct != null ? (r.upsidePct * 100).toFixed(2) : '',
        formatNetProfitByCurrency(r.impliedNetProfit, r.impliedNetProfitCurrency || r.currency),
        r.changeDate,
        formatSourceLabel(r.source),
      ]
        .map(csvEscape)
        .join(',')
    );
  }
  return '\uFEFF' + lines.join('\n');
}

export function exportRadarAsMarkdown(
  rows: RadarRow[],
  meta: { mode: 'changes' | 'baseline'; date: string | null; windowDays: number }
): string {
  const lines: string[] = [];
  const title =
    meta.mode === 'changes'
      ? `# 一致预期异动报告（${meta.date || '最新'} · ${meta.windowDays}日窗口）`
      : `# 一致预期基准总览（${meta.date || '最新'}）`;
  lines.push(title);
  lines.push('');
  lines.push(
    `> 导出时间：${new Date().toISOString()} · 注：一致预期 EPS 与一致预期净利润货币单位与公司财报记账本位币保持一致；来源：东方财富 / 经济通 / 雅虎财经（仅供个人研究参考）`
  );
  lines.push('');
  lines.push('| 市场 | 代码 | 名称 | 财年 | 最新 EPS | 变动幅度 | 覆盖机构数 | 收盘价 | PE一致预期 | 一致预期目标价 / 空间 | 一致预期净利润 | 来源 |');
  lines.push('|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|');

  for (const r of rows.slice(0, 150)) {
    const pct = r.deltaPct != null ? `${r.deltaPct > 0 ? '+' : ''}${(r.deltaPct * 100).toFixed(2)}%` : '基线';
    const upside = r.upsidePct != null ? `${r.upsidePct > 0 ? '+' : ''}${(r.upsidePct * 100).toFixed(1)}%` : '—';
    const tpStr = r.targetPriceMean != null ? `${r.targetPriceMean.toFixed(2)} (${upside})` : '—';
    const npStr = formatNetProfitByCurrency(r.impliedNetProfit, r.impliedNetProfitCurrency || r.currency);
    lines.push(
      `| ${getMarketFlagEmoji(r.market)} | ${r.symbol} | ${r.inWatchlist ? '★ ' : ''}${r.name} | FY${r.fiscalYear} | ${formatEpsByCurrency(r.newValue, r.currency)} | ${pct} | ${r.analystCount ?? '—'} | ${r.latestPrice?.toFixed(2) ?? '—'} | ${r.forwardPe != null ? `${r.forwardPe.toFixed(1)}x` : '—'} | ${tpStr} | ${npStr} | ${formatSourceLabel(r.source)} |`
    );
  }
  return lines.join('\n');
}

export function generateExportPayload(
  db: DatabaseSync,
  opts: {
    format: 'csv' | 'json' | 'md';
    market?: Market | 'ALL';
    windowDays?: 1 | 7 | 30;
    fiscalYear?: number;
    scope?: 'all' | 'watchlist';
  }
): { contentType: string; filename: string; body: string } {
  const windowDays = opts.windowDays || 1;
  const result = queryRadarChanges(db, {
    market: opts.market || 'ALL',
    windowDays,
    fiscalYear: opts.fiscalYear,
    scope: opts.scope || 'all',
    limit: 500,
  });
  const dateTag = result.latestDate || new Date().toISOString().slice(0, 10);

  if (opts.format === 'json') {
    const events = queryBrokerEvents(db, { market: opts.market || 'ALL', scope: opts.scope || 'all', limit: 100 });
    return {
      contentType: 'application/json; charset=utf-8',
      filename: `consensus_${dateTag}_${windowDays}d.json`,
      body: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          currencyNote: '一致预期 EPS 与一致预期净利润货币单位与公司财报记账本位币保持一致。',
          mode: result.mode,
          date: result.latestDate,
          windowDays,
          rows: result.rows,
          recentBrokerEvents: events,
        },
        null,
        2
      ),
    };
  }

  if (opts.format === 'md') {
    return {
      contentType: 'text/markdown; charset=utf-8',
      filename: `consensus_${dateTag}_${windowDays}d.md`,
      body: exportRadarAsMarkdown(result.rows, {
        mode: result.mode,
        date: result.latestDate,
        windowDays,
      }),
    };
  }

  return {
    contentType: 'text/csv; charset=utf-8',
    filename: `consensus_${dateTag}_${windowDays}d.csv`,
    body: exportRadarAsCsv(result.rows),
  };
}
