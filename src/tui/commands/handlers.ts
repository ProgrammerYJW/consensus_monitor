/**
 * Command handlers for the TUI. They call the existing server repositories /
 * services directly (same local SQLite database as the web dashboard) and
 * return structured output blocks — no I/O to the terminal happens here, which
 * makes every command testable against an in-memory database.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AnalystHistoryRow,
  AnalystSummary,
  BrokerEventRecord,
  Market,
  RadarRow,
  RatingChangeType,
  StockDetailResponse,
  SyncProgressEvent,
  WatchlistItem,
} from '../../shared/types.js';
import {
  applyLiveQuoteToDetail,
  formatEpsByCurrency,
  formatNetProfitByCurrency,
  formatPriceByCurrency,
  formatSourceLabel,
  type LiveQuoteSnapshot,
} from '../../shared/valuation.js';
import { inferMarketFromInput, normalizeSymbol } from '../../shared/presets.js';
import { CONFIG_PATH, DB_PATH, loadConfig } from '../../server/config.js';
import {
  addWatchlistItems,
  filterNewBrokerEventsByDateBroker,
  getBrokerEventsByAnalyst,
  getStockDetail,
  hasStockConsensus,
  listWatchlistGroups,
  listWatchlistItems,
  markStockReportRefreshed,
  needsStockReportRefresh,
  queryBrokerEvents,
  queryRadarChanges,
  removeWatchlistItem,
  searchStocks,
  upsertBrokerEvents,
  upsertForecastSnapshots,
  upsertStocks,
} from '../../server/db/repositories.js';
import {
  fetchEastMoneyAnalystProfile,
  fetchEastMoneyHkOrgRatings,
  fetchEastMoneyListingDate,
  fetchEastMoneyStockReportsEnriched,
  searchEastMoneyAnalysts,
  searchEastMoneySuggest,
} from '../../server/adapters/eastmoney.js';
import { fetchEtnetSingleStock } from '../../server/adapters/etnet.js';
import { fetchTencentQuotesBatch } from '../../server/adapters/quote.js';
import { fetchThsCnRatings, fetchThsHkRatings } from '../../server/adapters/ths.js';
import { todayDateString } from '../../server/adapters/types.js';
import { runDoctorChecks } from '../../server/services/health.js';
import { generateExportPayload } from '../../server/services/exporter.js';
import { getIndexDetail, getIndicesBundleUpdatedAt, listIndices } from '../../server/services/indexMembership.js';
import {
  FinancialsError,
  filterPeriodsByListingDate,
  getFinancialStatement,
  listFinancialPeriods,
} from '../../server/services/financials.js';
import {
  STATEMENT_LABELS,
  type FinancialPeriod,
  type FinancialPeriodType,
  type FinancialStatementPayload,
  type FinancialStatementRow,
  type StatementType,
  type StatementView,
} from '../../shared/financials.js';
import { runSync, syncEvents } from '../../server/services/sync.js';
import { COMMANDS, formatFlagValues, getCommand } from './registry.js';
import type { ParsedCommand } from './parse.js';
import { kv, text, type Cell, type CellInput, type OutputBlock, type TableBlock } from '../render/blocks.js';
import { deltaTone, type ColorScheme, type Tone } from '../render/theme.js';
import { buildStockChartBlock } from '../stockCharts.js';

export interface CommandContext {
  db: DatabaseSync;
  colorScheme: ColorScheme;
  projectRoot: string;
  /** tests set true to avoid live network calls in /search */
  offline?: boolean;
  /** live progress updates (used by /sync and long async commands) */
  progress?: (label: string, percent: number | null) => void;
}

export interface ChooserItem {
  label: string;
  description: string;
  value: string;
}

/** Step-by-step picker for /financial: statement → period → (cumulative/single). */
export interface FinancialChooser {
  title: string;
  /** raw positional to reuse when re-running the command */
  positional: string;
  statements: ChooserItem[];
  periods: ChooserItem[];
  views: ChooserItem[];
}

export interface CommandOutcome {
  blocks: OutputBlock[];
  clear?: boolean;
  quit?: boolean;
  pager?: { title: string; blocks: OutputBlock[] };
  chooser?: FinancialChooser;
}

/** Shared page size for all inline-paged tables (same as the /index constituent table). */
const TABLE_PAGE_SIZE = 10;

/**
 * Every inline table defaults to the same pagination behavior as the index
 * constituents table: 10 rows per page, ←/→ paging, wrap around at both ends.
 * Tables that already configure pagination are left untouched; the income
 * statement opts out via noAutoPagination. Pager blocks are not touched here,
 * so the optional full-screen pager (--page) keeps its existing behaviour.
 */
function applyDefaultTablePagination(blocks: OutputBlock[]): void {
  for (const block of blocks) {
    if (block.type !== 'table' || block.pagination || block.noAutoPagination) continue;
    if (block.rows.length > TABLE_PAGE_SIZE) {
      block.pagination = { pageSize: TABLE_PAGE_SIZE };
      block.page = 0;
    }
  }
  // A multi-mode /stock chart owns the plain ←/→ keys, so paged tables in the
  // same output advertise the Shift modifier (the chart-pager convention).
  if (blocks.some((b) => b.type === 'chart' && b.modes.length > 1)) {
    for (const block of blocks) {
      if (block.type === 'table' && block.pagination && !block.pageHint) {
        block.pageHint = '输入框为空时按 Shift+←/→ 翻页';
      }
    }
  }
}

export async function executeCommand(ctx: CommandContext, parsed: ParsedCommand): Promise<CommandOutcome> {
  const outcome = await dispatchCommand(ctx, parsed);
  applyDefaultTablePagination(outcome.blocks);
  return outcome;
}

async function dispatchCommand(ctx: CommandContext, parsed: ParsedCommand): Promise<CommandOutcome> {
  const { def, flags, positionals } = parsed;
  switch (def.name) {
    case 'help':
      return cmdHelp(positionals);
    case 'search':
      return cmdSearch(ctx, flags, positionals);
    case 'stock':
      return cmdStock(ctx, flags, positionals);
    case 'radar':
      return cmdRadar(ctx, flags);
    case 'events':
      return cmdEvents(ctx, flags);
    case 'watch':
      return cmdWatch(ctx, flags, positionals);
    case 'sync':
      return cmdSync(ctx, flags);
    case 'export':
      return cmdExport(ctx, flags);
    case 'doctor':
      return cmdDoctor(ctx);
    case 'index':
      return cmdIndex(flags, positionals);
    case 'financial':
      return cmdFinancial(ctx, flags, positionals);
    case 'analyst':
      return cmdAnalyst(ctx, positionals);
    case 'config':
      return cmdConfig();
    case 'clear':
      return { blocks: [], clear: true };
    case 'quit':
      return { blocks: [], quit: true };
    default:
      return fail(`未实现的命令：/${def.name}`);
  }
}

function fail(message: string): CommandOutcome {
  return { blocks: [text(message, 'error')] };
}

function ok(blocks: OutputBlock[], extra: Partial<CommandOutcome> = {}): CommandOutcome {
  return { blocks, ...extra };
}

function strFlag(flags: Record<string, string | boolean>, name: string, def = ''): string {
  const v = flags[name];
  return typeof v === 'string' ? v : def;
}

function numFlag(flags: Record<string, string | boolean>, name: string, def: number): number {
  const v = flags[name];
  if (typeof v !== 'string') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function boolFlag(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true;
}

function marketShortLabel(market: Market | string): string {
  if (market === 'CN') return 'A股';
  if (market === 'HK') return '港股';
  if (market === 'US') return '美股';
  return String(market);
}

function signedPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${(v * 100).toFixed(digits)}%`;
}

function signedNumPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

const RATING_CHANGE_LABEL: Record<RatingChangeType, string> = {
  upgrade: '上调',
  downgrade: '下调',
  initiate: '首次',
  maintain: '维持',
  unknown: '更新',
};

function ratingChangeTone(rc: RatingChangeType): 'up' | 'down' | 'accent' | 'dim' | 'muted' {
  if (rc === 'upgrade') return 'up';
  if (rc === 'downgrade') return 'down';
  if (rc === 'initiate') return 'accent';
  if (rc === 'maintain') return 'dim';
  return 'muted';
}

// ---------------------------------------------------------------- /help

function cmdHelp(positionals: string[]): CommandOutcome {
  const target = positionals[0];
  if (!target) {
    const blocks: OutputBlock[] = [
      text('consensus_monitor TUI · 命令速查（输入 / 可唤起补全；/help <命令> 查看详细选项）', 'title'),
      {
        type: 'table',
        columns: [
          { header: '命令', maxWidth: 12 },
          { header: '中文注释' },
          { header: '分组', maxWidth: 8 },
        ],
        rows: COMMANDS.map((c) => [`/${c.name}`, c.summary, c.group]),
        footnote: '所有命令都有默认值，最简可只敲命令名；选项统一使用 --选项 值 的形式，Tab 可补全命令、选项与可选值。',
      },
      text('示例：/radar --window 7 --market CN · /stock 600519 · /watch add 600519 00700 · /export --format csv', 'dim'),
    ];
    return ok(blocks);
  }
  const def = getCommand(target);
  if (!def) {
    return fail(`未找到命令「${target.replace(/^\//, '')}」，输入 /help 查看全部命令`);
  }
  const blocks: OutputBlock[] = [text(`/${def.name} — ${def.summary}`, 'title')];
  blocks.push(kv([['用法', def.usage], ['分组', def.group]]));

  if (def.positionals && def.positionals.length > 0) {
    blocks.push({
      type: 'table',
      columns: [{ header: '参数', maxWidth: 18 }, { header: '中文说明', maxWidth: 60 }],
      rows: def.positionals.map((p) => [p.name, p.description]),
    });
  }
  if (def.flags.length > 0) {
    blocks.push({
      type: 'table',
      columns: [
        { header: '选项', maxWidth: 16 },
        { header: '中文说明', maxWidth: 44 },
        { header: '可选值 / 默认', maxWidth: 44 },
      ],
      rows: def.flags.map((f) => {
        const values = f.values
          ? f.values.map((v) => (f.valueDescriptions?.[v] ? `${v}(${f.valueDescriptions[v]})` : v)).join(' | ')
          : f.type === 'boolean'
          ? '开关型（写上即开启）'
          : f.placeholder ?? (f.type === 'number' ? '<数字>' : '<文本>');
        const dflt = f.defaultValue ? ` · 默认 ${f.defaultValue}` : '';
        return [`--${f.name}`, f.description, values + dflt];
      }),
    });
  } else if (!def.positionals || def.positionals.length === 0) {
    blocks.push(text('该命令没有选项。', 'dim'));
  }
  blocks.push(text(`示例：${def.examples.join('   ·   ')}`, 'dim'));
  return ok(blocks);
}

// ---------------------------------------------------------------- /search

async function cmdSearch(
  ctx: CommandContext,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<CommandOutcome> {
  const q = positionals.join(' ').trim();
  if (!q) return fail('用法：/search <关键词> [--market ALL|CN|HK|US]');
  const marketRaw = strFlag(flags, 'market', 'ALL');
  const market: Market | undefined = marketRaw === 'ALL' ? undefined : (marketRaw as Market);

  let local: ReturnType<typeof searchStocks> = [];
  try {
    local = searchStocks(ctx.db, q, market);
  } catch (err) {
    return fail(`本地检索失败：${err instanceof Error ? err.message : String(err)}`);
  }
  const merged = [...local];
  const seen = new Set(local.map((it) => `${it.market}:${it.symbol}`));
  let remoteCount = 0;
  if (!ctx.offline) {
    try {
      const remote = await searchEastMoneySuggest(q, market);
      for (const r of remote) {
        const key = `${r.market}:${r.symbol}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({ ...r, hasConsensus: hasStockConsensus(ctx.db, r.market, r.symbol) });
        remoteCount++;
      }
    } catch {
      // online suggest is best-effort; local results still shown
    }
  }

  const blocks: OutputBlock[] = [];
  blocks.push(text(`搜索「${q}」：本地 ${local.length} 条${ctx.offline ? '' : ` · 在线补充 ${remoteCount} 条`}`, 'title'));
  blocks.push({
    type: 'table',
    columns: [
      { header: '市场', maxWidth: 6 },
      { header: '代码', maxWidth: 10 },
      { header: '名称', maxWidth: 18 },
      { header: '行业', maxWidth: 14 },
      { header: '收盘价', align: 'right', maxWidth: 10 },
      { header: '一致预期', maxWidth: 8 },
    ],
    rows: merged.slice(0, 30).map((s) => [
      marketShortLabel(s.market),
      s.symbol,
      s.name,
      s.industry ?? '—',
      s.latestPrice != null ? s.latestPrice.toFixed(2) : '—',
      s.hasConsensus === false ? { text: '暂无覆盖', tone: 'muted' as const } : { text: '有覆盖', tone: 'success' as const },
    ]),
    emptyText: '未找到匹配的股票，请尝试其他关键词或代码。',
    footnote: '本地库检索 + 东方财富在线搜索建议合并；「暂无覆盖」表示公开数据源暂无机构一致预期。点击/输入 /stock <代码> 查看详情。',
  });
  return ok(blocks);
}

// ---------------------------------------------------------------- /stock

export function resolveStockRef(raw: string): { market: Market; symbol: string } | null {
  const s = raw.trim();
  if (!s) return null;
  const colon = s.indexOf(':');
  if (colon > 0) {
    const prefix = s.slice(0, colon).toUpperCase();
    const rest = s.slice(colon + 1).trim();
    const map: Record<string, Market> = {
      CN: 'CN',
      A: 'CN',
      SH: 'CN',
      SZ: 'CN',
      BJ: 'CN',
      HK: 'HK',
      US: 'US',
    };
    const market = map[prefix];
    if (!market || !rest) return null;
    const symbol = normalizeSymbol(market, rest);
    if (market === 'US' ? !/^[A-Z0-9.-]+$/.test(symbol) : !/^\d+$/.test(symbol)) return null;
    return { market, symbol };
  }
  const upper = s.toUpperCase();
  if (/^(SH|SZ|BJ)\d{6}$/.test(upper)) return { market: 'CN', symbol: upper.slice(2) };
  if (/^HK\d{1,5}$/.test(upper)) return { market: 'HK', symbol: normalizeSymbol('HK', upper.slice(2)) };
  if (/^US[A-Z][A-Z0-9.-]{0,6}$/.test(upper)) return { market: 'US', symbol: normalizeSymbol('US', upper.slice(2)) };
  const inferred = inferMarketFromInput(s);
  if (!inferred) return null;
  return inferred;
}

function ambiguousStockNameError(
  raw: string,
  matches: Array<{ market: Market; symbol: string; name: string }>
): { error: string } {
  return {
    error: `证券简称「${raw}」匹配到多只标的：${matches
      .slice(0, 6)
      .map((c) => `${c.market}:${c.symbol} ${c.name}`)
      .join('、')}，请改用股票代码查询`,
  };
}

/**
 * Resolve a stock by its complete security short name. Only an exact name match
 * (case-insensitive, surrounding whitespace trimmed) is accepted: partial
 * names such as "贵州" or "MiniMax" are rejected instead of fuzzy-matched.
 * Local DB is checked first, then EastMoney suggest (online only).
 */
async function resolveStockByName(
  ctx: CommandContext,
  raw: string
): Promise<{ market: Market; symbol: string; name: string } | { error: string }> {
  const q = raw.trim();
  if (!q) {
    return { error: '无法识别股票代码或证券简称：请输入股票代码或完整的证券简称。' };
  }
  const qUpper = q.toUpperCase();
  // Direct exact query: avoids the 30-row fuzzy search cap hiding an exact match.
  const localExact = ctx.db
    .prepare("SELECT market, symbol, name FROM stocks WHERE TRIM(name) = ? COLLATE NOCASE ORDER BY market, symbol")
    .all(q) as Array<{ market: Market; symbol: string; name: string }>;
  if (localExact.length === 1) return localExact[0];
  if (localExact.length > 1) return ambiguousStockNameError(q, localExact);

  if (!ctx.offline) {
    try {
      const remote = await searchEastMoneySuggest(q, undefined);
      const seen = new Set<string>();
      const exact: Array<{ market: Market; symbol: string; name: string }> = [];
      for (const r of remote) {
        if (r.name.trim().toUpperCase() !== qUpper) continue;
        const key = `${r.market}:${r.symbol}`;
        if (seen.has(key)) continue;
        seen.add(key);
        exact.push({ market: r.market, symbol: r.symbol, name: r.name });
      }
      if (exact.length === 1) return exact[0];
      if (exact.length > 1) return ambiguousStockNameError(q, exact);
    } catch {
      // fall through to the strict-name error
    }
  }
  return {
    error: `无法识别股票代码或证券简称「${q}」。证券简称必须输入完整名称（例如 贵州茅台、腾讯控股、MINIMAX-W），或直接输入股票代码（例如 600519、00700）。`,
  };
}

/**
 * Fetch on-demand quote + consensus/ratings for stocks not yet in the local DB
 * (mirrors the Web detail route without touching Web code). Offline/test mode
 * skips all network calls and keeps the local-only behaviour.
 */
async function resolveStockDetailOnDemand(
  ctx: CommandContext,
  market: Market,
  symbol: string
): Promise<StockDetailResponse | null> {
  let detail = getStockDetail(ctx.db, market, symbol);
  if (ctx.offline) return detail;

  // Fetch one live quote per /stock call (no polling, no DB write unless the stock
  // is new or lacks quote data). Applied to price, market cap and valuation metrics.
  let liveQuoteSnapshot: LiveQuoteSnapshot | null = null;
  try {
    const quotes = await fetchTencentQuotesBatch([
      { market, symbol, secucode: detail?.stock.secucode },
    ]);
    const q = quotes[0];
    if (q) {
      liveQuoteSnapshot = q;
      if (!detail || detail.stock.latestPrice == null || detail.stock.floatMarketCap == null) {
        upsertStocks(ctx.db, quotes);
        detail = getStockDetail(ctx.db, market, symbol);
      }
    }
  } catch {
    // quote fallback is best-effort
  }

  if (market === 'HK') {
    const needEtnet = !detail || detail.fiscalYears.length === 0;
    const needMainlandHk = needsStockReportRefresh(ctx.db, 'HK', symbol, todayDateString());
    if (needEtnet) {
      try {
        const et = await fetchEtnetSingleStock(symbol);
        if (et.stockName) {
          upsertStocks(ctx.db, [
            {
              market: 'HK',
              symbol,
              secucode: `${symbol}.HK`,
              name: et.stockName,
              priceCurrency: 'HKD',
              updatedAt: new Date().toISOString(),
            },
          ]);
        }
        if (et.forecasts.length > 0) upsertForecastSnapshots(ctx.db, et.forecasts);
        if (et.brokerEvents.length > 0) upsertBrokerEvents(ctx.db, et.brokerEvents);
      } catch {
        // uncovered HK stock or transient error
      }
    }
    if (needEtnet || needMainlandHk) {
      const tasks: Array<Promise<void>> = [];
      tasks.push(
        fetchEastMoneyHkOrgRatings(symbol, 200)
          .then((hkRatings) => {
            if (hkRatings.length > 0) upsertBrokerEvents(ctx.db, hkRatings);
            markStockReportRefreshed(ctx.db, 'HK', symbol, todayDateString());
          })
          .catch(() => {
            // non-blocking
          })
      );
      tasks.push(
        fetchThsHkRatings(symbol)
          .then((thsRatings) => {
            const fresh = filterNewBrokerEventsByDateBroker(ctx.db, thsRatings);
            if (fresh.length > 0) upsertBrokerEvents(ctx.db, fresh);
          })
          .catch(() => {
            // non-blocking
          })
      );
      await Promise.all(tasks);
      detail = getStockDetail(ctx.db, market, symbol);
    }
  } else if (market === 'CN' && detail) {
    const missingExactNp = Boolean(
      detail.fiscalYears.length > 0 && detail.fiscalYears.every((f) => f.netProfitEstimated)
    );
    const missingResearchers = Boolean(
      detail.brokerEvents.some((b) => b.source === 'eastmoney_report') &&
        detail.brokerEvents
          .filter((b) => b.source === 'eastmoney_report')
          .every((b) => !b.researchers || b.researchers.length === 0)
    );
    if (
      needsStockReportRefresh(ctx.db, 'CN', symbol, todayDateString()) ||
      missingExactNp ||
      missingResearchers
    ) {
      const [emOutcome, thsOutcome] = await Promise.allSettled([
        fetchEastMoneyStockReportsEnriched(symbol, detail.stock.secucode, 365, 50),
        fetchThsCnRatings(symbol),
      ]);
      if (emOutcome.status === 'fulfilled') {
        const { reports, consensusNetProfits } = emOutcome.value;
        if (consensusNetProfits.length > 0) upsertForecastSnapshots(ctx.db, consensusNetProfits);
        if (reports.length > 0) upsertBrokerEvents(ctx.db, reports);
      }
      if (thsOutcome.status === 'fulfilled') {
        const fresh = filterNewBrokerEventsByDateBroker(ctx.db, thsOutcome.value);
        if (fresh.length > 0) upsertBrokerEvents(ctx.db, fresh);
      }
      if (emOutcome.status === 'fulfilled' || thsOutcome.status === 'fulfilled') {
        markStockReportRefreshed(ctx.db, 'CN', symbol, todayDateString());
        detail = getStockDetail(ctx.db, market, symbol);
      }
    }
  }

  if (!detail) {
    try {
      const hits = await searchEastMoneySuggest(symbol, market);
      const exact = hits.find((h) => h.symbol === symbol);
      if (exact) {
        upsertStocks(ctx.db, [exact]);
        detail = getStockDetail(ctx.db, market, symbol);
      }
    } catch {
      // ignore
    }
  }
  if (detail && liveQuoteSnapshot) {
    detail = applyLiveQuoteToDetail(detail, liveQuoteSnapshot);
  }
  return detail;
}

async function cmdStock(
  ctx: CommandContext,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<CommandOutcome> {
  const raw = positionals[0];
  let ref = resolveStockRef(raw);
  if (!ref) {
    const byName = await resolveStockByName(ctx, raw);
    if ('error' in byName) return fail(byName.error);
    ref = { market: byName.market, symbol: byName.symbol };
  }
  let { market, symbol } = ref;
  let detail = await resolveStockDetailOnDemand(ctx, market, symbol);
  // Letters such as "MiniMax" are parsed as a US ticker by resolveStockRef; if
  // no such US stock exists, retry as a strict full-name lookup (e.g. HK
  // 00100 MINIMAX-W). Partial names are rejected instead of fuzzy-matched.
  if (!detail && !/^[\d.]+$/.test(raw.trim()) && !/^(SH|SZ|BJ|HK|CN|US)/i.test(raw.trim())) {
    const byName = await resolveStockByName(ctx, raw);
    if ('error' in byName) return fail(byName.error);
    market = byName.market;
    symbol = byName.symbol;
    const alt = await resolveStockDetailOnDemand(ctx, market, symbol);
    if (alt) detail = alt;
  }
  if (!detail) {
    return fail(
      `本地库未找到 ${market}:${symbol}。请确认代码正确，或先执行 /sync 同步 A 股全市场数据（港股需先在关注池中）。`
    );
  }
  const maxChanges = Math.max(0, Math.round(numFlag(flags, 'changes', 5)));
  // --events 0 (default) means all broker events, shown page by page; negative hides the section.
  const rawEvents = Math.round(numFlag(flags, 'events', 0));
  const maxEvents = rawEvents < 0 ? -1 : rawEvents;
  const blocks = buildStockBlocks(detail, maxChanges, maxEvents, ctx.colorScheme);
  return ok(blocks);
}

export function buildStockBlocks(
  detail: StockDetailResponse,
  maxChanges: number,
  maxEvents: number,
  colorScheme: ColorScheme
): OutputBlock[] {
  const s = detail.stock;
  const blocks: OutputBlock[] = [];
  const chartBlock = buildStockChartBlock(detail);

  const headerParts = [`${s.name} ${s.symbol}`, marketShortLabel(s.market)];
  if (s.industry) headerParts.push(s.industry);
  blocks.push(text(headerParts.join(' · '), 'title'));
  if (detail.indexBadges.length > 0) {
    blocks.push(text(`核心指数成分：${detail.indexBadges.join(' / ')}`, 'accent'));
  }

  const primaryFy = detail.fiscalYears.find((f) => !f.isActual) ?? detail.fiscalYears[0];
  const liveQuote = detail.liveQuote;
  const latestPrice = liveQuote?.latestPrice ?? s.latestPrice;
  const prevClose = liveQuote?.prevClose ?? s.prevClose;
  const priceDate = liveQuote?.priceDate ?? s.priceDate;
  const quoteItems: Array<[string, string, ('normal' | 'up' | 'down' | 'muted')?]> = [
    [
      '最新价',
      latestPrice != null
        ? `${formatPriceByCurrency(latestPrice, s.priceCurrency)}${priceDate ? `（${priceDate}）` : ''}`
        : '—',
    ],
    ['昨收价', prevClose != null ? formatPriceByCurrency(prevClose, s.priceCurrency) : '—'],
    ['总市值', s.marketCap != null ? formatNetProfitByCurrency(s.marketCap, s.priceCurrency || 'CNY') : '—'],
    [
      '流通市值',
      s.floatMarketCap != null ? formatNetProfitByCurrency(s.floatMarketCap, s.priceCurrency || 'CNY') : '—',
    ],
  ];
  if (primaryFy) {
    quoteItems.push([
      `FY${primaryFy.fiscalYear} PE一致预期`,
      primaryFy.forwardPe != null ? `${primaryFy.forwardPe.toFixed(1)}x` : '—',
    ]);
    quoteItems.push([
      '一致预期目标价',
      primaryFy.targetPriceMean != null
        ? `${formatPriceByCurrency(primaryFy.targetPriceMean, s.priceCurrency)}${
            primaryFy.upsidePct != null ? `（空间 ${signedPct(primaryFy.upsidePct, 1)}）` : ''
          }`
        : '—',
      primaryFy.upsidePct != null ? (primaryFy.upsidePct >= 0 ? 'up' : 'down') : 'muted',
    ]);
  }
  blocks.push(kv(quoteItems));

  if (detail.fiscalYears.length === 0) {
    blocks.push(text('当前暂无卖方机构覆盖：公开数据源未收录该标的的一致预期与目标价。', 'warning'));
  } else {
    const reportingCcy = primaryFy?.epsCurrency || s.priceCurrency || 'CNY';
    blocks.push(text('多财年一致预期与估值', 'title'));
    blocks.push({
      type: 'table',
      columns: [
        { header: '财年', align: 'center', maxWidth: 14 },
        { header: '一致预期EPS', align: 'center', maxWidth: 11 },
        { header: '一致预期净利润', align: 'center', maxWidth: 14 },
        { header: '每股派息', align: 'center', maxWidth: 8 },
        { header: 'PE一致预期', align: 'center', maxWidth: 10 },
        { header: '覆盖机构数', align: 'center', maxWidth: 10 },
        { header: '来源', align: 'center', maxWidth: 10 },
      ],
      rows: detail.fiscalYears.map((fy) => [
        `FY${fy.fiscalYear} ${fy.isActual ? '实际 A' : '预期 E'}`,
        formatEpsByCurrency(fy.eps, fy.epsCurrency),
        `${formatNetProfitByCurrency(fy.netProfit, fy.netProfitCurrency || fy.epsCurrency || 'CNY')}${
          fy.netProfitEstimated ? ' *' : ''
        }`,
        fy.dps != null ? formatEpsByCurrency(fy.dps, fy.epsCurrency) : '—',
        fy.forwardPe != null ? `${fy.forwardPe.toFixed(1)}x` : '—',
        fy.analystCount != null ? String(fy.analystCount) : '—',
        formatSourceLabel(fy.source),
      ]),
      footnote: `一致预期 EPS / 净利润的货币单位与公司财报记账本位币一致（${reportingCcy}）；PE一致预期已按汇率对齐计算；带 * 的净利润为「EPS × 总股本」估算值。`,
    });

    if (primaryFy) {
      const ratingParts: string[] = [];
      if (primaryFy.ratingBuy != null) ratingParts.push(`买入 ${primaryFy.ratingBuy}`);
      if (primaryFy.ratingAdd != null) ratingParts.push(`增持 ${primaryFy.ratingAdd}`);
      if (primaryFy.ratingNeutral != null) ratingParts.push(`中性 ${primaryFy.ratingNeutral}`);
      if (primaryFy.ratingReduce != null) ratingParts.push(`减持 ${primaryFy.ratingReduce}`);
      if (primaryFy.ratingSell != null) ratingParts.push(`卖出 ${primaryFy.ratingSell}`);
      if (ratingParts.length > 0) {
        blocks.push(kv([['机构评级分布', ratingParts.join(' · ')]]));
      }
    }
  }

  // Trend chart (same modes/default as the Web detail page). Left/right keys
  // switch chart modes while the input is empty.
  if (chartBlock) blocks.push(chartBlock);

  // Recent forecast changes
  if (maxChanges > 0) {
    const changes = detail.changes.slice(0, maxChanges);
    if (changes.length > 0) {
      blocks.push(text(`近期一致预期变动（最近 ${changes.length} 条）`, 'title'));
      blocks.push({
        type: 'table',
        columns: [
          { header: '变动日', maxWidth: 10 },
          { header: '窗口', align: 'right', maxWidth: 5 },
          { header: '财年', maxWidth: 6 },
          { header: '指标', maxWidth: 8 },
          { header: '原值', align: 'right', maxWidth: 10 },
          { header: '新值', align: 'right', maxWidth: 10 },
          { header: '变动%', align: 'right', maxWidth: 8 },
          { header: '来源', maxWidth: 10 },
        ],
        rows: changes.map((c) => {
          const metricLabel = c.metric === 'eps' ? 'EPS' : c.metric === 'net_profit' ? '归母净利' : c.metric;
          const fmtVal = (v: number) =>
            c.metric === 'net_profit' ? formatNetProfitByCurrency(v, 'CNY') : v.toFixed(2);
          return [
            c.changeDate,
            `${c.windowDays}日`,
            `FY${c.fiscalYear}`,
            metricLabel,
            fmtVal(c.oldValue),
            fmtVal(c.newValue),
            { text: signedPct(c.deltaPct), tone: deltaTone(c.deltaPct) },
            formatSourceLabel(c.source),
          ];
        }),
        footnote: '变动幅度 =（新值 − 原值）/ |原值|，1 日对比上一快照日，7/30 日对比窗口基期。',
      });
    }
  }

  // Recent broker reports / rating events
  if (maxEvents !== -1) {
    const totalEvents = detail.brokerEvents.length;
    const limited = maxEvents > 0 && totalEvents > maxEvents;
    const events = maxEvents > 0 ? detail.brokerEvents.slice(0, maxEvents) : detail.brokerEvents;
    if (events.length > 0) {
      const countLabel = limited
        ? `最近 ${events.length} 条 / 共 ${totalEvents} 条`
        : `共 ${events.length} 条`;
      blocks.push(text(`机构盈利预测与研报动态（${countLabel}）`, 'title'));
      const table = brokerEventsTable(events, s.priceCurrency || 'CNY');
      if (events.length > TABLE_PAGE_SIZE) {
        table.pagination = { pageSize: TABLE_PAGE_SIZE };
        table.page = 0;
        if (chartBlock && chartBlock.modes.length > 1) {
          table.pageHint = '输入框为空时按 Shift+←/→ 翻页';
        }
      }
      blocks.push(table);
      blocks.push(
        text('来源：A股为东财研报流 / 同花顺A股机构评级（同花顺补充华创、中信建投、浙商、国泰海通等，仅评级、评级变化与目标价，无原文标题与PDF）；港股为 etnet / 东财港股 F10 / 同花顺港股评级（同花顺仅评级与目标价，无原文标题与PDF）。鼠标点击标题可在默认浏览器打开原文或摘要页面。', 'dim')
      );
    }
  }

  if (detail.changes.length === 0 && detail.brokerEvents.length === 0) {
    blocks.push(text('近期暂无一致预期变动或券商研报记录。', 'dim'));
  }
  return blocks;
}

function brokerEventsTable(events: BrokerEventRecord[], priceCurrency: string): TableBlock {
  return {
    type: 'table',
    columns: [
      { header: '日期', align: 'center', maxWidth: 10 },
      { header: '机构名', maxWidth: 12 },
      { header: '评级变动', align: 'center', maxWidth: 10 },
      { header: '预测EPS', align: 'right', maxWidth: 9 },
      { header: '预测净利润', align: 'right', maxWidth: 11 },
      { header: '目标价', align: 'right', maxWidth: 8 },
      { header: '研报标题', wrap: true, maxWidth: 46, minWidth: 22 },
    ],
    rows: events.map((ev) => {
      const ccy = ev.currency || priceCurrency;
      const changeCell: Cell = {
        text: `${ev.rating ?? '—'}·${RATING_CHANGE_LABEL[ev.ratingChange]}`,
        tone: ratingChangeTone(ev.ratingChange),
      };
      const url = ev.pdfUrl || ev.reportUrl || undefined;
      const titleCell: Cell = { text: ev.title || '—', link: ev.title ? url : undefined };
      return [
        ev.publishDate,
        ev.brokerName,
        changeCell,
        ev.epsForecast != null ? ev.epsForecast.toFixed(2) : '—',
        ev.netProfit != null ? formatNetProfitByCurrency(ev.netProfit, ccy) : '—',
        ev.targetPrice != null ? ev.targetPrice.toFixed(2) : '—',
        titleCell,
      ];
    }),
  };
}

// ---------------------------------------------------------------- /radar

type RadarSort = 'delta' | 'analysts' | 'pe' | 'upside' | 'code' | 'mcap';

function sortRadarRows(rows: RadarRow[], sort: RadarSort, mode: 'changes' | 'baseline'): RadarRow[] {
  const sorted = rows.slice();
  sorted.sort((a, b) => {
    switch (sort) {
      case 'code':
        return a.symbol.localeCompare(b.symbol, 'en', { numeric: true });
      case 'mcap':
        return (b.marketCapCny ?? b.marketCap ?? -1) - (a.marketCapCny ?? a.marketCap ?? -1);
      case 'pe':
        return (a.forwardPe ?? 99999) - (b.forwardPe ?? 99999);
      case 'upside':
        return (b.upsidePct ?? -999) - (a.upsidePct ?? -999);
      case 'analysts':
        return (b.analystCount ?? 0) - (a.analystCount ?? 0) || a.symbol.localeCompare(b.symbol);
      case 'delta':
      default:
        if (mode === 'changes') {
          return (
            Math.abs(b.deltaPct ?? 0) - Math.abs(a.deltaPct ?? 0) ||
            (b.analystCount ?? 0) - (a.analystCount ?? 0)
          );
        }
        return (b.analystCount ?? 0) - (a.analystCount ?? 0) || a.symbol.localeCompare(b.symbol);
    }
  });
  return sorted;
}

function buildRadarBlocks(
  result: ReturnType<typeof queryRadarChanges>,
  opts: {
    windowDays: 1 | 7 | 30;
    market: Market | 'ALL';
    scope: 'all' | 'watchlist';
    direction: 'all' | 'up' | 'down';
    minAnalysts: number;
    minDeltaPct: number;
    sort: RadarSort;
    limit: number;
  }
): OutputBlock[] {
  const blocks: OutputBlock[] = [];
  if (result.mode === 'baseline') {
    blocks.push(
      text(
        `首日基线模式（${result.latestDate ?? '—'}）：暂无历史变动记录，以下按覆盖机构数展示一致预期总览。下次同步后将自动生成 1/7/30 日变动。`,
        'warning'
      )
    );
  } else {
    blocks.push(text(`一致预期异动榜 · ${opts.windowDays} 日窗口 · 数据日 ${result.latestDate ?? '—'}`, 'title'));
  }
  blocks.push(
    text(
      `筛选：市场 ${opts.market === 'ALL' ? '全部' : marketShortLabel(opts.market)} · 范围 ${
        opts.scope === 'watchlist' ? '仅关注池' : '全市场'
      } · 方向 ${opts.direction === 'all' ? '全部' : opts.direction === 'up' ? '仅上调' : '仅下调'} · 覆盖 ≥ ${
        opts.minAnalysts
      } 家 · 幅度 ≥ ${(opts.minDeltaPct * 100).toFixed(1)}%（关注池标的无门槛）· 共 ${result.rows.length} 条`,
      'dim'
    )
  );

  const sorted = sortRadarRows(result.rows, opts.sort, result.mode).slice(0, opts.limit);
  blocks.push({
    type: 'table',
    columns: [
      { header: '市场', maxWidth: 5 },
      { header: '代码', maxWidth: 8 },
      { header: '名称', maxWidth: 10 },
      { header: '财年', maxWidth: 6 },
      { header: '一致预期EPS', align: 'right', maxWidth: 11 },
      { header: '变动', align: 'right', maxWidth: 9 },
      { header: '覆盖', align: 'right', maxWidth: 4 },
      { header: '收盘价', align: 'right', maxWidth: 8 },
      { header: 'PE一致', align: 'right', maxWidth: 7 },
      { header: '目标价(空间)', align: 'right', maxWidth: 16 },
      { header: '一致预期净利润', align: 'right', maxWidth: 14 },
    ],
    rows: sorted.map((r) => {
      const deltaCell: CellInput =
        r.deltaPct == null
          ? { text: '基线', tone: 'muted' }
          : { text: signedPct(r.deltaPct), tone: deltaTone(r.deltaPct) };
      const targetCell: CellInput =
        r.targetPriceMean != null
          ? {
              text: `${r.targetPriceMean.toFixed(2)}${
                r.upsidePct != null ? ` (${signedPct(r.upsidePct, 1)})` : ''
              }`,
              tone: r.upsidePct != null ? deltaTone(r.upsidePct) : undefined,
            }
          : '—';
      const npText = formatNetProfitByCurrency(r.impliedNetProfit, r.impliedNetProfitCurrency || r.currency);
      return [
        marketShortLabel(r.market),
        r.symbol,
        r.name,
        `FY${r.fiscalYear}`,
        formatEpsByCurrency(r.newValue, r.currency),
        deltaCell,
        r.analystCount != null ? String(r.analystCount) : '—',
        r.latestPrice != null ? r.latestPrice.toFixed(2) : '—',
        r.forwardPe != null ? `${r.forwardPe.toFixed(1)}x` : '—',
        targetCell,
        `${npText}${r.impliedNetProfitEstimated ? ' *' : ''}`,
      ];
    }),
    emptyText:
      '当前筛选条件下暂无记录。可尝试切换 --window 7 / --window 30，或放宽 --min-analysts、--min-delta 门槛。',
    footnote:
      '一致预期 EPS 与净利润的货币单位为公司财报记账本位币；收盘价为交易货币；PE一致预期与目标价空间已按汇率对齐；带 * 的净利润为 EPS×总股本估算值。',
  });

  if (result.rows.length > sorted.length) {
    blocks.push(
      text(`仅展示前 ${sorted.length} 条（符合条件共 ${result.rows.length} 条）；可用 --limit 调整；表格已自动分页，--page 可打开全屏分页器。`, 'dim')
    );
  }
  return blocks;
}

function cmdRadar(ctx: CommandContext, flags: Record<string, string | boolean>): CommandOutcome {
  const cfg = loadConfig();
  const windowRaw = strFlag(flags, 'window', '1');
  const windowDays = (windowRaw === '7' ? 7 : windowRaw === '30' ? 30 : 1) as 1 | 7 | 30;
  const marketRaw = strFlag(flags, 'market', 'ALL');
  const market = (['ALL', 'CN', 'HK', 'US'].includes(marketRaw) ? marketRaw : 'ALL') as Market | 'ALL';
  const scope = (strFlag(flags, 'scope', 'all') === 'watchlist' ? 'watchlist' : 'all') as 'all' | 'watchlist';
  const dirRaw = strFlag(flags, 'dir', 'all');
  const direction = (dirRaw === 'up' || dirRaw === 'down' ? dirRaw : 'all') as 'all' | 'up' | 'down';
  const minAnalysts = Math.max(0, numFlag(flags, 'min-analysts', cfg.filters.minAnalystCount));
  const minDeltaPct = Math.max(0, numFlag(flags, 'min-delta', cfg.filters.minDeltaPct * 100) / 100);
  const fyRaw = flags['fy'];
  const fiscalYear = typeof fyRaw === 'string' && Number.isFinite(Number(fyRaw)) ? Number(fyRaw) : undefined;
  const search = strFlag(flags, 'search', '');
  const sortRaw = strFlag(flags, 'sort', 'delta');
  const sort: RadarSort = (['delta', 'analysts', 'pe', 'upside', 'code', 'mcap'].includes(sortRaw)
    ? sortRaw
    : 'delta') as RadarSort;
  const limit = Math.max(1, Math.round(numFlag(flags, 'limit', 50)));

  let result: ReturnType<typeof queryRadarChanges>;
  try {
    result = queryRadarChanges(ctx.db, {
      market,
      windowDays,
      fiscalYear,
      scope,
      direction,
      minAnalysts,
      minDeltaPct,
      search,
      limit: 1500,
    });
  } catch (err) {
    return fail(`查询一致预期异动榜失败：${err instanceof Error ? err.message : String(err)}`);
  }

  const blocks = buildRadarBlocks(result, {
    windowDays,
    market,
    scope,
    direction,
    minAnalysts,
    minDeltaPct,
    sort,
    limit,
  });
  if (boolFlag(flags, 'page')) {
    return ok([], { pager: { title: `一致预期异动榜 · ${windowDays}日窗口`, blocks } });
  }
  return ok(blocks);
}

// ---------------------------------------------------------------- /events

function buildEventsBlocks(
  events: BrokerEventRecord[],
  opts: { market: Market | 'ALL'; scope: 'all' | 'watchlist'; rating: string; search: string; limit: number }
): OutputBlock[] {
  const blocks: OutputBlock[] = [];
  blocks.push(
    text(
      `券商最新动态流 · 市场 ${opts.market === 'ALL' ? '全部' : marketShortLabel(opts.market)} · 范围 ${
        opts.scope === 'watchlist' ? '仅关注池' : '全市场'
      } · 评级变动 ${opts.rating === 'all' ? '全部' : RATING_CHANGE_LABEL[opts.rating as RatingChangeType] ?? opts.rating} · 共 ${
        events.length
      } 条`,
      'title'
    )
  );
  blocks.push({
    type: 'table',
    columns: [
      { header: '日期', align: 'center', maxWidth: 10 },
      { header: '标的', maxWidth: 18 },
      { header: '机构名', maxWidth: 12 },
      { header: '评级变动', align: 'center', maxWidth: 10 },
      { header: '预测EPS', align: 'right', maxWidth: 9 },
      { header: '目标价', align: 'right', maxWidth: 8 },
      { header: '研报标题', wrap: true, maxWidth: 46, minWidth: 22 },
    ],
    rows: events.map((ev) => {
      const changeCell: Cell = {
        text: `${ev.rating ?? '—'}·${RATING_CHANGE_LABEL[ev.ratingChange]}`,
        tone: ratingChangeTone(ev.ratingChange),
      };
      const url = ev.pdfUrl || ev.reportUrl || undefined;
      const titleCell: Cell = { text: ev.title || '—', link: ev.title ? url : undefined };
      return [
        ev.publishDate,
        `${marketShortLabel(ev.market)} ${ev.stockName || ev.symbol} ${ev.symbol}`,
        ev.brokerName,
        changeCell,
        ev.epsForecast != null ? ev.epsForecast.toFixed(2) : '—',
        ev.targetPrice != null ? ev.targetPrice.toFixed(2) : '—',
        titleCell,
      ];
    }),
    emptyText: '暂无机构动态记录。可执行 /sync 拉取 A 股研报流与港股机构预测。',
    footnote:
      '来源：A股为东财研报流与同花顺A股机构评级，港股 etnet / 东财港股 F10 / 同花顺港股评级（同花顺仅评级与目标价，不含原文标题与PDF）；鼠标点击研报标题可在默认浏览器打开 PDF 原文（无 PDF 时打开研报/摘要页面）。',
  });
  return blocks;
}

function cmdEvents(ctx: CommandContext, flags: Record<string, string | boolean>): CommandOutcome {
  const marketRaw = strFlag(flags, 'market', 'ALL');
  const market = (['ALL', 'CN', 'HK', 'US'].includes(marketRaw) ? marketRaw : 'ALL') as Market | 'ALL';
  const scope = (strFlag(flags, 'scope', 'all') === 'watchlist' ? 'watchlist' : 'all') as 'all' | 'watchlist';
  const ratingRaw = strFlag(flags, 'rating', 'all');
  const rating = ['all', 'upgrade', 'downgrade', 'initiate', 'maintain'].includes(ratingRaw) ? ratingRaw : 'all';
  const search = strFlag(flags, 'search', '');
  const limit = Math.min(300, Math.max(1, Math.round(numFlag(flags, 'limit', 30))));

  let events: BrokerEventRecord[];
  try {
    events = queryBrokerEvents(ctx.db, {
      market,
      scope,
      ratingChange: rating,
      search,
      limit,
    });
  } catch (err) {
    return fail(`查询券商动态失败：${err instanceof Error ? err.message : String(err)}`);
  }
  const blocks = buildEventsBlocks(events, { market, scope, rating, search, limit });
  if (boolFlag(flags, 'page')) {
    return ok([], { pager: { title: '券商最新动态流', blocks } });
  }
  return ok(blocks);
}

// ---------------------------------------------------------------- /financial

/**
 * Same numeric convention as consensus data: |value| >= 1 亿 → 亿, otherwise 万,
 * two decimals; per-share lines keep per-share values, share counts stay plain.
 */
function formatStatementCell(
  v: number | null,
  row: FinancialStatementRow,
  currency: string | null
): string {
  if (v == null || !Number.isFinite(v)) return '—';
  if (row.isCount) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (row.isPerShare) return formatEpsByCurrency(v, currency);
  return formatNetProfitByCurrency(v, currency);
}

function announcementLinkBlock(title: string | null, url: string | null): OutputBlock {
  if (!url) return text('未找到该报告期的公司公告原文链接。', 'warning');
  return {
    type: 'table',
    columns: [{ header: '公司公告原文（点击打开）', wrap: true, minWidth: 20 }],
    rows: [[{ text: title || url, link: url }]],
    footnote: '鼠标点击可在默认浏览器打开公司公告 PDF 原文。',
  };
}

function buildFinancialBlocks(
  payload: FinancialStatementPayload,
  symbol: string,
  stockName: string | null
): OutputBlock[] {
  const blocks: OutputBlock[] = [];
  const namePart = stockName ? `${stockName} ` : '';
  blocks.push(
    text(
      `${marketShortLabel(payload.market)} ${namePart}${symbol} · ${STATEMENT_LABELS[payload.statement]} · ${payload.period.periodLabel}`,
      'title'
    )
  );
  blocks.push(announcementLinkBlock(payload.announcementTitle, payload.announcementUrl));
  const viewText =
    payload.statement === 'balance'
      ? '时点数据'
      : payload.view === 'single'
      ? '单独看这一期'
      : '本财年截止这一期（累计）';
  blocks.push(
    kv([
      ['证券简称', stockName ? `${stockName}（${payload.market}:${symbol}）` : '—'],
      ['报告期', `${payload.period.periodEnd}（${payload.period.periodLabel}）`],
      ['币种 / 单位', `${payload.currency || '—'}${payload.unitLabel ? ` · ${payload.unitLabel}` : ''}`],
      ['口径', viewText],
      ['本期列', payload.currentLabel],
      ['上期列', payload.priorLabel],
    ])
  );
  if (payload.note) blocks.push(text(`口径说明：${payload.note}`, 'warning'));

  const columns: TableBlock['columns'] = [
    { header: '科目', wrap: true, minWidth: 24, maxWidth: 64 },
    { header: '附注', align: 'center', maxWidth: 8 },
    { header: payload.currentLabel, align: 'right', maxWidth: 18 },
    { header: payload.priorLabel, align: 'right', maxWidth: 18 },
  ];
  const toTableRows = (rows: FinancialStatementPayload['rows']) =>
    rows.map((r) => {
      const label = `${'  '.repeat(Math.max(0, r.indent))}${r.label}`;
      if (r.kind === 'heading') {
        return [{ text: label, tone: 'muted' as const }, '', '', ''];
      }
      return [
        { text: label, tone: r.kind === 'subtotal' ? ('title' as const) : undefined },
        r.noteRef || '',
        formatStatementCell(r.current, r, payload.currency),
        formatStatementCell(r.prior, r, payload.currency),
      ];
    });

  const table: TableBlock = {
    type: 'table',
    columns,
    rows: toTableRows(payload.rows),
    footnote:
      `数值口径与一致预期一致：绝对值 ≥ 1 亿显示为「亿」，不足 1 亿显示为「万」，保留两位小数；` +
      `每股类科目按每股原值保留两位小数。公告原始单位：${payload.unitLabel || '元'}。`,
  };
  // 利润表保持整表不翻页（既有口径）；资产负债表 / 现金流量表与其它表格一致，每页 10 行。
  if (payload.statement === 'income') {
    table.noAutoPagination = true;
  } else {
    table.pagination = { pageSize: TABLE_PAGE_SIZE };
    table.page = 0;
  }
  blocks.push(table);

  // 经调整净利润及其计算过程（仅利润表）
  if (payload.statement === 'income') {
    blocks.push(text('经调整净利润及计算过程', 'title'));
    const adj = payload.adjusted;
    if (!adj || adj.rows.length === 0) {
      blocks.push(
        text(adj?.note || '该期公告未披露经调整净利润（或未识别到调节表），请查看公告原文。', 'muted')
      );
    } else {
      if (adj.note) blocks.push(text(`口径说明：${adj.note}`, 'warning'));
      blocks.push({
        type: 'table',
        columns,
        rows: toTableRows(adj.rows),
        footnote:
          '经调整净利润为公司披露的非准则口径；上表为其调节计算过程（自公告原文提取），并非准则报表科目。',
      });
      if (!adj.found) {
        blocks.push(text('未在调节表中识别到「经调整净利润」合计行，请以公告原文为准。', 'warning'));
      }
    }
  }
  return blocks;
}

/** Resolve the security short name (证券简称) for the statement header. */
export async function resolveStockName(
  ctx: CommandContext,
  market: Market,
  symbol: string
): Promise<string | null> {
  try {
    const row = ctx.db
      .prepare('SELECT name FROM stocks WHERE market = ? AND symbol = ?')
      .get(market, symbol) as { name?: string } | undefined;
    if (row?.name && row.name !== symbol) return row.name;
  } catch {
    // ignore lookup failure
  }
  if (ctx.offline) return null;
  try {
    const hits = await searchEastMoneySuggest(symbol, market);
    const exact = hits.find((h) => h.symbol === symbol) || hits[0];
    if (exact?.name && exact.name !== symbol) return exact.name;
  } catch {
    // ignore
  }
  return null;
}

async function cmdFinancial(
  ctx: CommandContext,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<CommandOutcome> {
  const raw = positionals[0];
  if (!raw) {
    return fail(
      '用法：/financial <股票代码或证券简称> [--statement income|balance|cashflow] [--period YYYY-MM-DD] [--view cumulative|single]'
    );
  }
  let ref = resolveStockRef(raw);
  if (ref && ref.market === 'US') {
    // An English/full short name can look like a US ticker; retry it as an
    // exact CN/HK security short name before rejecting the market.
    const byName = await resolveStockByName(ctx, raw);
    if ('error' in byName) {
      return fail(`无法识别 A 股/港股代码或完整证券简称「${raw}」。目前仅支持 A 股与港股。`);
    }
    ref = { market: byName.market, symbol: byName.symbol };
  } else if (!ref) {
    const byName = await resolveStockByName(ctx, raw);
    if ('error' in byName) return fail(byName.error);
    ref = { market: byName.market, symbol: byName.symbol };
  }
  if (ctx.offline) {
    return fail('财务报表需要联网获取（当前处于离线模式）；请在联网环境下使用 /financial。');
  }
  const { market, symbol } = ref;
  if (market !== 'CN' && market !== 'HK') {
    return fail('目前仅支持 A 股与港股的财务报表');
  }
  const stockName = await resolveStockName(ctx, market, symbol);
  const namePart = stockName ? `${stockName} ` : '';

  const statement = strFlag(flags, 'statement', '').toLowerCase() as StatementType | '';
  const periodFlag = strFlag(flags, 'period', '');
  const viewFlag = strFlag(flags, 'view', '').toLowerCase();

  if (!statement || !periodFlag) {
    let periods: FinancialPeriod[] = [];
    try {
      periods = await listFinancialPeriods(ctx.db, market, symbol);
    } catch (err) {
      return fail(`获取报告期失败：${err instanceof Error ? err.message : String(err)}`);
    }
    if (periods.length === 0) {
      return fail(`未获取到 ${market}:${symbol} 的可用报告期`);
    }
    // Hide report periods that ended before the company's listing date.
    const stockSecucode =
      (
        ctx.db
          .prepare('SELECT secucode FROM stocks WHERE market = ? AND symbol = ?')
          .get(market, symbol) as { secucode?: string | null } | undefined
      )?.secucode ?? null;
    const listingDate = await fetchEastMoneyListingDate(market, symbol, stockSecucode);
    const selectablePeriods = filterPeriodsByListingDate(periods, listingDate);
    if (selectablePeriods.length === 0) {
      return fail(
        listingDate
          ? `${market}:${symbol} 上市日期为 ${listingDate}，上市后暂无可用报告期`
          : `未获取到 ${market}:${symbol} 的可用报告期`
      );
    }
    const statements: ChooserItem[] = [
      { label: '利润表', description: '损益类报表 · 可选累计 / 单期', value: 'income' },
      { label: '资产负债表', description: '时点数据，不分累计 / 单期', value: 'balance' },
      { label: '现金流量表', description: '现金流 · 可选累计 / 单期', value: 'cashflow' },
    ];
    const periodItems: ChooserItem[] = selectablePeriods.slice(0, 24).map((p) => ({
      label: `${p.periodLabel}（${p.periodEnd}）`,
      description: [p.currency, p.unitLabel, p.cached ? '已缓存' : ''].filter(Boolean).join(' · '),
      value: p.periodEnd,
    }));
    const views: ChooserItem[] = [
      { label: '本财年截止这一期（累计）', description: '年初至今累计数', value: 'cumulative' },
      { label: '单独看这一期', description: '本期单期数（按披露频率自动推算）', value: 'single' },
    ];
    return ok(
      [text(`${marketShortLabel(market)} ${namePart}${symbol} 财报：请先选择要查看的报表，再选择报告期（Esc 取消）。`, 'muted')],
      { chooser: { title: '财务报表', positional: raw, statements, periods: periodItems, views } }
    );
  }

  if (!['income', 'balance', 'cashflow'].includes(statement)) {
    return fail(`未知报表类型「${statement}」，可用：income / balance / cashflow`);
  }
  let periodType: FinancialPeriodType | null = null;
  try {
    const periods = await listFinancialPeriods(ctx.db, market, symbol);
    periodType = periods.find((p) => p.periodEnd === periodFlag)?.periodType ?? null;
  } catch (err) {
    return fail(`获取报告期失败：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!periodType) {
    return fail(`未找到报告期 ${periodFlag}，请先运行 /financial ${raw} 查看可选报告期。`);
  }
  const view: StatementView = viewFlag === 'single' ? 'single' : 'cumulative';

  try {
    const payload = await getFinancialStatement(
      ctx.db,
      market,
      symbol,
      statement,
      periodFlag,
      periodType,
      view
    );
    return ok(buildFinancialBlocks(payload, payload.symbol, stockName));
  } catch (err) {
    const headerBlock = text(
      `${marketShortLabel(market)} ${namePart}${symbol} · ${STATEMENT_LABELS[statement]} · ${periodFlag}`,
      'title'
    );
    if (err instanceof FinancialsError) {
      const blocks: OutputBlock[] = [headerBlock, text(err.message, 'error')];
      if (err.announcementUrl) blocks.push(announcementLinkBlock(err.announcementTitle || null, err.announcementUrl));
      return ok(blocks);
    }
    return ok([
      headerBlock,
      text(`获取财务报表失败：${err instanceof Error ? err.message : String(err)}`, 'error'),
    ]);
  }
}

// ---------------------------------------------------------------- /watch

function cmdWatch(
  ctx: CommandContext,
  flags: Record<string, string | boolean>,
  positionals: string[]
): CommandOutcome {
  const sub = (positionals[0] ?? 'list').toLowerCase();
  const groups = listWatchlistGroups(ctx.db);

  if (sub === 'list') {
    const items = listWatchlistItems(ctx.db);
    const blocks: OutputBlock[] = [];
    const groupSummary = groups.map((g) => `${g.name}(${g.itemCount ?? 0})`).join(' · ') || '（暂无分组）';
    blocks.push(text(`关注池 · ${items.length} 条记录 · 分组：${groupSummary}`, 'title'));
    blocks.push({
      type: 'table',
      columns: [
        { header: 'ID', align: 'right', maxWidth: 5 },
        { header: '分组', maxWidth: 8 },
        { header: '市场', maxWidth: 5 },
        { header: '代码', maxWidth: 8 },
        { header: '名称', maxWidth: 10 },
        { header: '收盘价', align: 'right', maxWidth: 8 },
        { header: '一致EPS', align: 'right', maxWidth: 10 },
        { header: 'PE一致', align: 'right', maxWidth: 6 },
        { header: '目标价(空间)', align: 'right', maxWidth: 15 },
        { header: '1日', align: 'right', maxWidth: 7 },
        { header: '7日', align: 'right', maxWidth: 7 },
        { header: '30日', align: 'right', maxWidth: 7 },
      ],
      rows: items.map((it) => watchItemRow(it)),
      emptyText: '关注池为空。使用 /watch add 600519 00700 添加标的（可先 /search 确认代码）。',
      footnote:
        '关注池标的在 /radar 中绕过覆盖机构数与变动幅度门槛；1/7/30 日变动为该标的当前预测财年一致预期 EPS 的变动幅度。',
    });
    return ok(blocks);
  }

  if (sub === 'add') {
    const codes = positionals.slice(1);
    if (codes.length === 0) {
      return fail('用法：/watch add <代码...> [--group 名称]，例如 /watch add 600519 00700');
    }
    const groupName = strFlag(flags, 'group', '');
    const target = groupName ? groups.find((g) => g.name === groupName) : groups[0];
    if (!target) {
      return fail(
        `未找到分组「${groupName}」。可用分组：${groups.map((g) => g.name).join('、') || '（暂无）'}`
      );
    }
    const valid: Array<{ market: Market; symbol: string; name?: string }> = [];
    const invalid: string[] = [];
    for (const raw of codes) {
      const ref = resolveStockRef(raw) ?? inferMarketFromInput(raw);
      if (!ref) {
        invalid.push(raw);
        continue;
      }
      valid.push({ market: ref.market, symbol: ref.symbol });
    }
    if (valid.length === 0) {
      return fail(`未解析到有效股票代码（${invalid.join(' ')}）。支持 600519、00700、AAPL 等写法。`);
    }
    const added = addWatchlistItems(ctx.db, target.id, valid);
    const freshItems = listWatchlistItems(ctx.db, target.id);
    const nameOf = (market: Market, symbol: string): string => {
      const hit = freshItems.find((it) => it.market === market && it.symbol === symbol);
      return hit?.stockName && hit.stockName !== symbol ? hit.stockName : symbol;
    };
    const blocks: OutputBlock[] = [
      text(`已向分组「${target.name}」写入 ${added} 条关注记录（解析 ${valid.length} 条）`, 'success'),
      {
        type: 'table',
        columns: [
          { header: '市场', maxWidth: 6 },
          { header: '代码', maxWidth: 10 },
          { header: '名称', maxWidth: 18 },
        ],
        rows: valid.map((v) => [marketShortLabel(v.market), v.symbol, nameOf(v.market, v.symbol)]),
      },
    ];
    if (invalid.length > 0) {
      blocks.push(text(`以下代码无法识别，已跳过：${invalid.join(' ')}`, 'warning'));
    }
    blocks.push(text('提示：运行 /sync 后可为新增标的拉取一致预期（港股 etnet 仅同步关注池内标的）。', 'dim'));
    return ok(blocks);
  }

  if (sub === 'rm') {
    const idRaw = positionals[1];
    if (!idRaw) return fail('用法：/watch rm <ID>，ID 可在 /watch 列表中查看');
    const id = Number(idRaw);
    if (!Number.isInteger(id) || id <= 0) return fail(`关注记录 ID 需为正整数，收到「${idRaw}」`);
    const items = listWatchlistItems(ctx.db);
    const target = items.find((it) => it.id === id);
    if (!target) return fail(`未找到关注记录 #${id}，请运行 /watch 查看当前清单`);
    removeWatchlistItem(ctx.db, id);
    return ok([
      text(
        `已移除关注记录 #${id}（${target.groupName ?? ''} · ${marketShortLabel(target.market)}:${target.symbol} ${
          target.stockName ?? ''
        }）`,
        'success'
      ),
    ]);
  }

  return fail(`未知子命令 "${sub}"，可用：list / add / rm（输入 /help watch 查看用法）`);
}

function watchItemRow(it: WatchlistItem): CellInput[] {
  const targetCell: CellInput =
    it.targetPriceMean != null
      ? {
          text: `${it.targetPriceMean.toFixed(2)}${
            it.upsidePct != null ? ` (${signedPct(it.upsidePct, 1)})` : ''
          }`,
          tone: it.upsidePct != null ? deltaTone(it.upsidePct) : undefined,
        }
      : '—';
  const deltaCell = (v: number | null | undefined): CellInput =>
    v == null ? { text: '—', tone: 'muted' } : { text: signedPct(v), tone: deltaTone(v) };
  return [
    String(it.id),
    it.groupName ?? '—',
    marketShortLabel(it.market),
    it.symbol,
    it.stockName ?? '—',
    it.latestPrice != null ? it.latestPrice.toFixed(2) : '—',
    it.epsCurrent != null ? formatEpsByCurrency(it.epsCurrent, it.epsCurrency) : '—',
    it.forwardPe != null ? `${it.forwardPe.toFixed(1)}x` : '—',
    targetCell,
    deltaCell(it.deltaPct1d),
    deltaCell(it.deltaPct7d),
    deltaCell(it.deltaPct30d),
  ];
}

// ---------------------------------------------------------------- /sync

function cmdSync(ctx: CommandContext, flags: Record<string, string | boolean>): Promise<CommandOutcome> | CommandOutcome {
  const raw = strFlag(flags, 'market', 'all').trim();
  let markets: Market[] | undefined;
  if (raw.toLowerCase() !== 'all') {
    const parts = raw
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const bad = parts.filter((p) => p !== 'CN' && p !== 'HK' && p !== 'US');
    if (bad.length > 0 || parts.length === 0) {
      return fail(`--market 取值无效：${raw}。请使用 all 或逗号分隔的 cn,hk,us（如 --market cn,hk）`);
    }
    markets = parts as Market[];
  }

  const listener = (ev: SyncProgressEvent) => {
    ctx.progress?.(ev.message, ev.percent);
  };

  return (async () => {
    ctx.progress?.('正在同步一致预期数据...', 0);
    syncEvents.on('progress', listener);
    try {
      const summary = await runSync(ctx.db, { markets, triggerType: 'manual' });
      const statusLabel =
        summary.status === 'success' ? '成功' : summary.status === 'partial' ? '部分成功' : '失败';
      const statusTone = summary.status === 'success' ? 'success' : summary.status === 'partial' ? 'warning' : 'error';
      const blocks: OutputBlock[] = [
        text(`同步结束 · 状态：${statusLabel}`, statusTone),
        kv([
          ['同步市场', summary.markets.map(marketShortLabel).join(' / ') || '（无启用市场）'],
          ['快照记录', `${summary.recordsSaved} 条`],
          ['研报动态', `${summary.eventsSaved} 条`],
          ['变动记录', `${summary.changesFound} 条`],
          ['耗时', `${(summary.durationMs / 1000).toFixed(1)} 秒`],
          ['运行编号', `#${summary.runId}`],
        ]),
      ];
      if (summary.warnings.length > 0) {
        blocks.push(text(`告警（${summary.warnings.length} 条）：`, 'warning'));
        for (const w of summary.warnings.slice(0, 12)) {
          blocks.push(text(`  · ${w}`, 'warning'));
        }
        if (summary.warnings.length > 12) {
          blocks.push(text(`  · …其余 ${summary.warnings.length - 12} 条请查看 Web 设置页同步日志`, 'dim'));
        }
      }
      blocks.push(text('同步结果已写入 data/consensus.db；Web 看板刷新即可看到最新数据，顶栏状态已同步更新。', 'dim'));
      return ok(blocks);
    } catch (err) {
      return fail(`同步异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      syncEvents.off('progress', listener);
    }
  })();
}

// ---------------------------------------------------------------- /export

function cmdExport(ctx: CommandContext, flags: Record<string, string | boolean>): CommandOutcome {
  const formatRaw = strFlag(flags, 'format', 'md').toLowerCase();
  const format = (formatRaw === 'csv' || formatRaw === 'json' ? formatRaw : 'md') as 'csv' | 'json' | 'md';
  const windowRaw = strFlag(flags, 'window', '1');
  const windowDays = (windowRaw === '7' ? 7 : windowRaw === '30' ? 30 : 1) as 1 | 7 | 30;
  const marketRaw = strFlag(flags, 'market', 'ALL');
  const market = (['ALL', 'CN', 'HK', 'US'].includes(marketRaw) ? marketRaw : 'ALL') as Market | 'ALL';
  const scope = (strFlag(flags, 'scope', 'all') === 'watchlist' ? 'watchlist' : 'all') as 'all' | 'watchlist';
  const fyRaw = flags['fy'];
  const fiscalYear = typeof fyRaw === 'string' && Number.isFinite(Number(fyRaw)) ? Number(fyRaw) : undefined;
  const outRaw = strFlag(flags, 'out', '');

  try {
    const payload = generateExportPayload(ctx.db, {
      format,
      market,
      windowDays,
      fiscalYear,
      scope,
    });
    let outPath: string;
    if (outRaw) {
      outPath = path.isAbsolute(outRaw) ? outRaw : path.resolve(ctx.projectRoot, outRaw);
    } else {
      outPath = path.join(ctx.projectRoot, 'exports', payload.filename);
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, payload.body, 'utf8');
    const bytes = Buffer.byteLength(payload.body, 'utf8');
    const lineCount = payload.body.split('\n').length;
    const rel = path.relative(ctx.projectRoot, outPath) || outPath;
    return ok([
      text(`导出成功 · ${format.toUpperCase()}`, 'success'),
      kv([
        ['文件路径', outPath],
        ['相对路径', rel],
        ['文件大小', `${bytes.toLocaleString('en-US')} 字节`],
        ['行数', `${lineCount} 行`],
      ]),
      text('导出内容与 Web 端 /api/export 使用同一生成器与筛选口径。', 'dim'),
    ]);
  } catch (err) {
    return fail(`导出失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------------------------------------------------------------- /index

function indexCoverageLabel(coverage: string): string {
  switch (coverage) {
    case 'full':
      return '全覆盖';
    case 'top50':
      return '官方前50权重';
    case 'top10':
      return '官方前10权重';
    case 'partial':
      return '部分覆盖';
    case 'none':
      return '无公开权重';
    default:
      return coverage || '—';
  }
}

function cmdIndex(flags: Record<string, string | boolean>, positionals: string[]): CommandOutcome {
  const marketRaw = strFlag(flags, 'market', '').toUpperCase();
  const market = marketRaw === 'CN' || marketRaw === 'HK' || marketRaw === 'US' ? (marketRaw as Market) : undefined;
  const updatedAt = getIndicesBundleUpdatedAt() ?? '—';

  if (positionals.length === 0) {
    const items = listIndices(market);
    if (items.length === 0) return fail('指数成分数据包未加载（assets/indices_constituents.json.gz 缺失）');
    const blocks: OutputBlock[] = [text('核心指数 · 当前成分股与权重', 'title')];
    blocks.push({
      type: 'table',
      columns: [
        { header: '市场', maxWidth: 5 },
        { header: '指数名称', maxWidth: 16 },
        { header: '成分股数', align: 'right', maxWidth: 8 },
        { header: '权重覆盖', maxWidth: 12 },
        { header: '权重合计', align: 'right', maxWidth: 9 },
        { header: '数据日期', maxWidth: 10 },
      ],
      rows: items.map((it) => [
        marketShortLabel(it.market),
        it.name,
        String(it.count),
        { text: indexCoverageLabel(it.weightCoverage), tone: it.weightCoverage === 'full' ? 'success' : it.weightCoverage === 'none' ? 'muted' : 'warning' },
        it.weightTotal != null ? `${it.weightTotal.toFixed(2)}%` : '—',
        it.asOf || '—',
      ]),
      footnote: `数据来自内置资产包 assets/indices_constituents.json.gz（更新日期 ${updatedAt}）。权重覆盖：全覆盖 / 官方前N权重（官方仅披露前N大）/ 部分覆盖（调样差异）/ 无公开权重。输入 /index <指数名> 查看成分股与权重（默认分页）。`,
    });
    blocks.push(text('示例：/index 沪深300 · /index 中证500 · /index 标普500 --limit 30', 'dim'));
    return ok(blocks);
  }

  const query = positionals.join(' ').trim();
  const detail = getIndexDetail(query, market);
  if (!detail) {
    const all = listIndices(market);
    const suggestions = all.filter((i) => i.name.includes(query) || query.includes(i.name)).map((i) => i.name);
    return fail(
      `未找到指数「${query}」${suggestions.length ? `，你是想查：${suggestions.join('、')}？` : `。可用指数：${all.map((i) => i.name).join('、')}`}`
    );
  }

  const sortRaw = strFlag(flags, 'sort', 'weight');
  const rows = detail.constituents.slice();
  if (sortRaw === 'code') rows.sort((a, b) => a.symbol.localeCompare(b.symbol, 'en', { numeric: true }));
  else if (sortRaw === 'name') rows.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  // 'weight' uses the service's default ordering (weight desc, null last)
  const limitRaw = strFlag(flags, 'limit', '');
  const limit = limitRaw === '' ? rows.length : Math.max(1, Math.round(numFlag(flags, 'limit', rows.length)));
  const shown = rows.slice(0, limit);

  const blocks: OutputBlock[] = [text(`${marketShortLabel(detail.market)} · ${detail.name} · 当前成分股与权重`, 'title')];
  const coverageText = `${indexCoverageLabel(detail.weightCoverage)} · ${detail.weightedCount}/${detail.count} 只有权重${
    detail.weightTotal != null ? ` · 合计 ${detail.weightTotal.toFixed(2)}%` : ''
  }`;
  blocks.push(
    kv([
      ['成分股数', `${detail.count} 只`],
      ['数据日期', detail.asOf || '—'],
      ['权重来源', detail.weightSource],
      ['权重覆盖', coverageText],
    ])
  );
  if (detail.weightNote && detail.weightCoverage !== 'full') {
    blocks.push(text(`权重口径：${detail.weightNote}`, 'warning'));
  }
  const table: TableBlock = {
    type: 'table',
    columns: [
      { header: '序号', align: 'right', maxWidth: 5 },
      { header: '代码', maxWidth: 8 },
      { header: '名称', maxWidth: 18 },
      { header: '权重(%)', align: 'right', maxWidth: 9 },
    ],
    rows: shown.map((c, idx) => [
      String(idx + 1),
      c.symbol,
      c.name,
      c.weight != null ? { text: c.weight.toFixed(2), tone: 'accent' } : { text: '—', tone: 'muted' },
    ]),
    emptyText: '该指数暂无成分股数据',
    footnote: '权重单位为 %；按 --sort 排序（默认权重从高到低，无公开权重的成分排在最后并显示 —）。',
  };
  if (shown.length > TABLE_PAGE_SIZE) {
    table.pagination = { pageSize: TABLE_PAGE_SIZE };
    table.page = 0;
  }
  blocks.push(table);
  if (detail.count > shown.length) {
    blocks.push(text(`仅展示前 ${shown.length} 只（共 ${detail.count} 只）；移除 --limit 可查看全部（自动分页）。`, 'dim'));
  }
  return ok(blocks);
}

// ---------------------------------------------------------------- /doctor

async function cmdDoctor(ctx: CommandContext): Promise<CommandOutcome> {
  ctx.progress?.('正在检测各数据源连通性...', null);
  try {
    const checks = await runDoctorChecks(loadConfig());
    const okCount = checks.filter((c) => c.status === 'ok').length;
    const blocks: OutputBlock[] = [
      text(`数据源连通性自检 · ${okCount}/${checks.length} 正常`, 'title'),
      {
        type: 'table',
        columns: [
          { header: '状态', maxWidth: 6 },
          { header: '市场', maxWidth: 5 },
          { header: '检测项', maxWidth: 30 },
          { header: '耗时', align: 'right', maxWidth: 8 },
          { header: '说明', maxWidth: 44 },
        ],
        rows: checks.map((c) => [
          {
            text: c.status === 'ok' ? '正常' : c.status === 'disabled' ? '已关闭' : '失败',
            tone: c.status === 'ok' ? 'success' : c.status === 'disabled' ? 'warning' : 'error',
          },
          c.market === 'CN' ? 'A股' : c.market === 'HK' ? '港股' : c.market === 'US' ? '美股' : '通用',
          c.name,
          c.latencyMs > 0 ? `${c.latencyMs}ms` : '—',
          c.message,
        ]),
        footnote: '自检会实时访问各公开数据源；美股模块默认关闭（opt-in），在 Web 设置页配置代理或 Finnhub Key 后启用。',
      },
    ];
    return ok(blocks);
  } catch (err) {
    return fail(`自检失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------------------------------------------------------------- /analyst

async function cmdAnalyst(ctx: CommandContext, positionals: string[]): Promise<CommandOutcome> {
  const q = positionals.join(' ').trim();
  if (!q) return fail('用法：/analyst <姓名或分析师编号>，例如 /analyst 刘畅');
  ctx.progress?.(`正在查询分析师「${q}」...`, null);
  try {
    let profileData: { profile: AnalystSummary; history: AnalystHistoryRow[] } | null = null;
    if (/^\d+$/.test(q)) {
      profileData = await fetchEastMoneyAnalystProfile(q);
      if (!profileData) {
        return fail(`未在东方财富分析师指数库中检索到编号 ${q} 的分析师档案`);
      }
    } else {
      const hits = await searchEastMoneyAnalysts(q);
      if (hits.length === 0) {
        return fail(`未找到名为「${q}」的卖方分析师档案`);
      }
      profileData = await fetchEastMoneyAnalystProfile(hits[0].code);
      if (!profileData) return fail(`未在东方财富分析师指数库中检索到「${q}」的分析师档案`);
    }
    const recent = getBrokerEventsByAnalyst(ctx.db, profileData.profile.code, profileData.profile.name, 20);
    const blocks: OutputBlock[] = [];
    const p = profileData.profile;
    blocks.push(text(`${p.name} · ${p.orgName}${p.industryName ? ` · ${p.industryName}` : ''}`, 'title'));
    const yieldItem = (label: string, v: number | null): [string, string, Tone | undefined] => [
      label,
      signedNumPct(v),
      v == null || v === 0 ? 'muted' : v > 0 ? 'up' : 'down',
    ];
    blocks.push(
      kv([
        ['分析师编号', p.code],
        ['当前机构', p.orgName],
        ['研究行业', p.industryName ?? '—'],
        ['最新年度', p.latestYear ?? '—'],
        ['分析师指数', p.indexValue != null ? p.indexValue.toFixed(2) : '—'],
        yieldItem('年度收益', p.yearYield),
        yieldItem('近 3 月收益', p.yield3m),
        yieldItem('近 6 月收益', p.yield6m),
        yieldItem('近 12 月收益', p.yield12m),
        ['覆盖股票数', p.stockCount != null ? String(p.stockCount) : '—'],
        [
          '最新覆盖',
          p.newestStockName || p.newestStockCode
            ? `${p.newestStockName ?? ''}${p.newestStockCode ? ` (${p.newestStockCode})` : ''}${
                p.newestStockRating ? ` · ${p.newestStockRating}` : ''
              }`
            : '—',
        ],
      ])
    );
    if (profileData.history.length > 0) {
      blocks.push(text('历年业绩与履历', 'title'));
      blocks.push({
        type: 'table',
        columns: [
          { header: '年度', maxWidth: 6 },
          { header: '任职机构', maxWidth: 16 },
          { header: '研究行业', maxWidth: 10 },
          { header: '分析师指数', align: 'right', maxWidth: 10 },
          { header: '年度收益', align: 'right', maxWidth: 8 },
          { header: '近3月', align: 'right', maxWidth: 8 },
          { header: '近6月', align: 'right', maxWidth: 8 },
          { header: '近12月', align: 'right', maxWidth: 8 },
          { header: '覆盖数', align: 'right', maxWidth: 6 },
        ],
        rows: profileData.history.map((h) => [
          h.year,
          h.orgName,
          h.industryName ?? '—',
          h.indexValue != null ? h.indexValue.toFixed(2) : '—',
          { text: signedNumPct(h.yearYield), tone: h.yearYield == null ? 'muted' : h.yearYield > 0 ? 'up' : h.yearYield < 0 ? 'down' : undefined },
          signedNumPct(h.yield3m),
          signedNumPct(h.yield6m),
          signedNumPct(h.yield12m),
          h.stockCount != null ? String(h.stockCount) : '—',
        ]),
      });
    }
    if (recent.length > 0) {
      blocks.push(text(`本地研报库中的近期研报（${recent.length} 条）`, 'title'));
      blocks.push(brokerEventsTable(recent, 'CNY'));
    } else {
      blocks.push(
        text('本地研报库暂未收录该分析师的近期研报（同步 A 股研报流后会自动入库）。', 'dim')
      );
    }
    blocks.push(
      text(
        '数据来源：东方财富分析师指数库；从业资格可在 SAC 官网核验：https://gs.sac.net.cn/pages/registration/train-line-register.html',
        'dim'
      )
    );
    return ok(blocks);
  } catch (err) {
    return fail(`拉取分析师档案失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------------------------------------------------------------- /config

function cmdConfig(): CommandOutcome {
  const cfg = loadConfig();
  const blocks: OutputBlock[] = [text('当前配置（只读）', 'title')];
  blocks.push(
    kv(
      [
        ['服务地址', `${cfg.server.host}:${cfg.server.port}`],
        ['数据目录', path.dirname(DB_PATH)],
        ['数据库', DB_PATH],
        ['配置文件', CONFIG_PATH],
      ],
      '基础'
    )
  );
  blocks.push(
    kv(
      [
        ['定时同步', cfg.schedule.enabled ? '开启' : '关闭'],
        ['执行日', cfg.schedule.weekdaysOnly ? '仅工作日' : '每日'],
        ['时段', cfg.schedule.slots.join(' / ') || '—'],
        ['启动补采', cfg.schedule.catchupOnStartup ? '开启' : '关闭'],
      ],
      '调度'
    )
  );
  blocks.push(
    kv(
      [
        ['覆盖机构数下限', `${cfg.filters.minAnalystCount} 家`],
        ['变动幅度下限', `${(cfg.filters.minDeltaPct * 100).toFixed(1)}%`],
        ['说明', '以上阈值仅作用于全市场榜单；关注池标的绕过门槛全量展示'],
      ],
      '过滤阈值'
    )
  );
  blocks.push(
    kv(
      [
        ['A 股', `${cfg.markets.cn.enabled ? '启用' : '关闭'} · 研报流 ${cfg.markets.cn.enableReports ? '开启' : '关闭'}`],
        ['港股', `${cfg.markets.hk.enabled ? '启用' : '关闭'} · 全量扫描 ${cfg.markets.hk.fullScan ? '开启' : '关闭'} · 并发 ${cfg.markets.hk.concurrency}`],
        [
          '美股',
          `${cfg.markets.us.enabled ? '启用' : '关闭'} · 数据源 ${cfg.markets.us.source} · 已验证 ${cfg.markets.us.verified ? '是' : '否'}${
            cfg.markets.us.finnhubKey ? ' · Finnhub Key 已配置' : ''
          }`,
        ],
      ],
      '市场开关'
    )
  );
  blocks.push(
    kv(
      [
        ['Webhook', cfg.webhook.enabled ? '开启' : '关闭'],
        ['推送通道', cfg.webhook.provider],
        ['推送地址', cfg.webhook.url ? cfg.webhook.url : '—'],
        ['仅关注池', cfg.webhook.onlyWatchlist ? '是' : '否'],
      ],
      'Webhook 推送'
    )
  );
  blocks.push(
    kv(
      [
        ['界面主题', cfg.ui.theme === 'dark' ? '深色' : '浅色'],
        ['涨跌配色', cfg.ui.colorScheme === 'cn' ? '红涨绿跌' : '绿涨红跌'],
      ],
      '界面'
    )
  );
  blocks.push(text('TUI 仅提供只读查看；修改配置请使用 Web 设置页或编辑 data/config.yaml。', 'dim'));
  return ok(blocks);
}

export { formatFlagValues, COMMANDS };
