import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/server/db/client.js';
import {
  addWatchlistItems,
  getStockDetail,
  listWatchlistGroups,
  queryRadarChanges,
  upsertBrokerEvents,
  upsertForecastSnapshots,
  upsertStocks,
} from '../../src/server/db/repositories.js';
import { computeForecastChangesForDate } from '../../src/server/services/diff.js';
import { parseCommandLine } from '../../src/tui/commands/parse.js';
import {
  buildStockBlocks,
  executeCommand,
  resolveStockName,
  resolveStockRef,
  type CommandContext,
} from '../../src/tui/commands/handlers.js';
import { blocksToPlainText, renderBlocksWithLinks, type TableBlock } from '../../src/tui/render/blocks.js';
import { stripAnsi } from '../../src/tui/render/width.js';
import { COMMANDS } from '../../src/tui/commands/registry.js';
import { applyLiveQuoteToDetail } from '../../src/shared/valuation.js';

const Y = new Date().getFullYear();
const LONG_TITLE = '贵州茅台深度跟踪报告：量价齐升逻辑持续验证，上调盈利预测，维持买入评级并重点推荐';

function seedDb() {
  const db = createDatabase(':memory:', true);
  const now = new Date().toISOString();
  upsertStocks(db, [
    {
      market: 'CN',
      symbol: '600519',
      name: '贵州茅台',
      industry: '白酒',
      priceCurrency: 'CNY',
      latestPrice: 1500,
      prevClose: 1480,
      totalShares: 1.25e9,
      marketCap: 1.875e12,
      floatMarketCap: 1.875e12,
      priceDate: `${Y}-12-14`,
      updatedAt: now,
    },
    {
      market: 'CN',
      symbol: '000001',
      name: '平安银行',
      industry: '银行',
      priceCurrency: 'CNY',
      latestPrice: 12,
      totalShares: 1.94e10,
      marketCap: 2.328e11,
      priceDate: `${Y}-12-14`,
      updatedAt: now,
    },
    {
      market: 'CN',
      symbol: '300750',
      name: '宁德时代',
      industry: '电池',
      priceCurrency: 'CNY',
      latestPrice: 250,
      totalShares: 4.4e9,
      marketCap: 1.1e12,
      priceDate: `${Y}-12-14`,
      updatedAt: now,
    },
    {
      market: 'HK',
      symbol: '00700',
      name: '腾讯控股',
      industry: '互联网',
      priceCurrency: 'HKD',
      latestPrice: 400,
      totalShares: 9.2e9,
      marketCap: 3.68e12,
      priceDate: `${Y}-12-14`,
      updatedAt: now,
    },
  ]);

  const groups = listWatchlistGroups(db);
  addWatchlistItems(db, groups[0].id, [{ market: 'CN', symbol: '000001' }]);

  upsertForecastSnapshots(db, [
    { market: 'CN', symbol: '600519', fiscalYear: Y - 1, isActual: true, metric: 'eps', value: 55, currency: 'CNY', analystCount: 30, source: 'eastmoney', snapshotDate: '2026-12-14' },
    { market: 'CN', symbol: '600519', fiscalYear: Y, isActual: false, metric: 'eps', value: 60, currency: 'CNY', analystCount: 30, source: 'eastmoney', snapshotDate: '2026-12-07' },
    { market: 'CN', symbol: '600519', fiscalYear: Y, isActual: false, metric: 'eps', value: 65, currency: 'CNY', analystCount: 30, source: 'eastmoney', snapshotDate: '2026-12-13' },
    { market: 'CN', symbol: '000001', fiscalYear: Y, isActual: false, metric: 'eps', value: 2.0, currency: 'CNY', analystCount: 2, source: 'eastmoney', snapshotDate: '2026-12-13' },
    { market: 'CN', symbol: '300750', fiscalYear: Y, isActual: false, metric: 'eps', value: 10, currency: 'CNY', analystCount: 2, source: 'eastmoney', snapshotDate: '2026-12-13' },
  ]);
  upsertForecastSnapshots(db, [
    {
      market: 'CN',
      symbol: '600519',
      fiscalYear: Y,
      isActual: false,
      metric: 'eps',
      value: 68.25,
      currency: 'CNY',
      analystCount: 31,
      ratingBuy: 20,
      ratingAdd: 5,
      ratingNeutral: 3,
      ratingReduce: 2,
      ratingSell: 1,
      source: 'eastmoney',
      snapshotDate: '2026-12-14',
    },
    { market: 'CN', symbol: '600519', fiscalYear: Y, isActual: false, metric: 'target_price_mean', value: 1800, currency: 'CNY', analystCount: 31, source: 'eastmoney', snapshotDate: '2026-12-14' },
    { market: 'CN', symbol: '600519', fiscalYear: Y, isActual: false, metric: 'net_profit', value: 8.0e10, currency: 'CNY', analystCount: 31, source: 'eastmoney', snapshotDate: '2026-12-14' },
    { market: 'CN', symbol: '600519', fiscalYear: Y + 1, isActual: false, metric: 'eps', value: 72.5, currency: 'CNY', analystCount: 31, source: 'eastmoney', snapshotDate: '2026-12-14' },
    { market: 'CN', symbol: '000001', fiscalYear: Y, isActual: false, metric: 'eps', value: 2.01, currency: 'CNY', analystCount: 2, source: 'eastmoney', snapshotDate: '2026-12-14' },
    { market: 'CN', symbol: '300750', fiscalYear: Y, isActual: false, metric: 'eps', value: 10.1, currency: 'CNY', analystCount: 2, source: 'eastmoney', snapshotDate: '2026-12-14' },
    { market: 'HK', symbol: '00700', fiscalYear: Y, isActual: false, metric: 'eps', value: 20, currency: 'HKD', analystCount: 20, source: 'etnet', snapshotDate: '2026-12-14' },
  ]);

  computeForecastChangesForDate(db, '2026-12-14', ['CN', 'HK']);

  upsertBrokerEvents(db, [
    {
      eventUid: 'em:test1',
      market: 'CN',
      symbol: '600519',
      stockName: '贵州茅台',
      brokerName: '中信证券',
      publishDate: '2026-12-14',
      title: LONG_TITLE,
      rating: '买入',
      ratingChange: 'upgrade',
      fiscalYear: Y,
      epsForecast: 68.25,
      netProfit: 8.0e10,
      targetPrice: 1900,
      currency: 'CNY',
      reportUrl: 'https://data.eastmoney.com/report/zw_stock.jshtml?infocode=test1',
      pdfUrl: 'https://pdf.dfcfw.com/pdf/H3_test1_1.pdf',
      source: 'eastmoney_report',
    },
    {
      eventUid: 'etnet:test2',
      market: 'HK',
      symbol: '00700',
      stockName: '腾讯控股',
      brokerName: '高盛',
      publishDate: '2026-12-13',
      title: '高盛 首次覆盖腾讯控股',
      rating: '买入',
      ratingChange: 'initiate',
      fiscalYear: Y,
      epsForecast: 21.5,
      targetPrice: 450,
      currency: 'HKD',
      source: 'etnet',
    },
  ]);

  return { db, groups };
}

function makeCtx(db: ReturnType<typeof createDatabase>, projectRoot = process.cwd()): CommandContext {
  return { db, colorScheme: 'cn', projectRoot, offline: true };
}

async function run(ctx: CommandContext, line: string) {
  const parsed = parseCommandLine(line);
  if (!parsed.ok) throw new Error(`parse failed for ${line}: ${parsed.error}`);
  return executeCommand(ctx, parsed.value);
}


function sliceDisplayCells(line: string, colStart: number, colEnd: number): string {
  let out = '';
  let w = 0;
  for (const ch of line) {
    const cp = ch.codePointAt(0) ?? 0;
    let cw = 1;
    if (cp >= 0x1100 && ((cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6))) cw = 2;
    const next = w + cw;
    if (next > colStart && w < colEnd) out += ch;
    w = next;
    if (w >= colEnd) break;
  }
  return out;
}

function plain(outcome: Awaited<ReturnType<typeof executeCommand>>): string {
  return blocksToPlainText(outcome.blocks, 140);
}

describe('TUI command handlers (in-memory SQLite)', () => {
  it('/help lists every command with Chinese annotations and /help <cmd> shows flags', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const helpOutcome = await run(ctx, '/help');
    const helpTable = helpOutcome.blocks.find((b): b is TableBlock => b.type === 'table');
    expect(helpTable).toBeDefined();
    expect(helpTable!.pagination).toEqual({ pageSize: 10 });
    const allRows = helpTable!.rows
      .map((row) => row.map((cell) => (typeof cell === 'string' ? cell : cell.text)).join(' '))
      .join('\n');
    for (const c of COMMANDS) expect(allRows).toContain(`/${c.name}`);
    for (const c of COMMANDS) expect(allRows).toContain(c.summary.slice(0, 6));
    const all = plain(helpOutcome);
    expect(all).toContain('第 1/2 页');

    const radar = plain(await run(ctx, '/help radar'));
    expect(radar).toContain('/radar — 一致预期异动榜');
    expect(radar).toContain('--window');
    expect(radar).toContain('1(今日');
    expect(radar).toContain('/radar --window 7');

    const analystHelp = plain(await run(ctx, '/help analyst'));
    expect(analystHelp).toContain('卖方分析师档案');
    expect(analystHelp).not.toContain('合作券商');
    expect(analystHelp).not.toContain('华泰');

    const missing = plain(await run(ctx, '/help nope'));
    expect(missing).toContain('未找到命令');
  });

  it('/search finds stocks from the local database (offline mode)', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const out = plain(await run(ctx, '/search 茅台'));
    expect(out).toContain('贵州茅台');
    expect(out).toContain('600519');
    expect(out).toContain('白酒');
    expect(out).toContain('有覆盖');

    const hk = plain(await run(ctx, '/search 00700 --market HK'));
    expect(hk).toContain('腾讯控股');
    const none = plain(await run(ctx, '/search 不存在的名字xyz'));
    expect(none).toContain('未找到匹配的股票');
  });

  it('/stock renders multi-fiscal-year table, ratings, target and broker events', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const out = plain(await run(ctx, '/stock 600519'));
    expect(out).toContain('贵州茅台 600519');
    expect(out).toContain('最新价');
    expect(out).toContain('昨收价');
    expect(out).toContain('1480.00 元');
    expect(out).not.toContain('最新收盘价');
    expect(out).toContain('总市值');
    expect(out).toContain('流通市值');
    expect(out).toContain('18750.00 亿元');
    expect(out).toContain('1500.00 元');
    expect(out).toContain(`FY${Y}`);
    expect(out).toContain('68.25 元');
    expect(out).toContain('72.50 元');
    expect(out).toContain('800.00 亿元');
    expect(out).toContain('PE一致预期');
    expect(out).toContain('1800.00 元');
    expect(out).toContain('买入 20');
    expect(out).toContain('近期一致预期变动');
    expect(out).toContain('+5.00%');
    expect(out).toContain('中信证券');
    expect(out).not.toContain('[PDF]');

    const prefixed = plain(await run(ctx, '/stock SH600519 --events 1'));
    expect(prefixed).toContain('贵州茅台');

    const bad = plain(await run(ctx, '/stock ???'));
    expect(bad).toContain('无法识别股票代码');
    const missing = plain(await run(ctx, '/stock 999999'));
    expect(missing).toContain('本地库未找到');
  });

  it('/stock renders latest price and previous close from liveQuote when present', () => {
    const { db } = seedDb();
    const detail = getStockDetail(db, 'CN', '600519')!;
    const withLive = applyLiveQuoteToDetail(detail, {
      latestPrice: 1522.5,
      prevClose: 1499,
      priceDate: '2026-12-17',
      totalShares: 1.25e9,
      marketCap: 1.9e12,
      floatMarketCap: 1.9e12,
    });
    const out = blocksToPlainText(buildStockBlocks(withLive, 5, -1, 'cn'), 140);
    expect(out).toContain('最新价');
    expect(out).toContain('1522.50 元（2026-12-17）');
    expect(out).toContain('昨收价');
    expect(out).toContain('1499.00 元');
    expect(out).toContain('19000.00 亿元'); // 总市值 / 流通市值按最新价更新
    expect(out).toContain('+18.2%'); // 目标价 1800 相对最新价 1522.5 的上涨空间
    expect(out).not.toContain('最新收盘价');
  });

  it('/stock shows all broker events by default, paginated in pages of 10', async () => {
    const { db } = seedDb();
    const extra = Array.from({ length: 11 }, (_, i) => ({
      eventUid: `em:page${i + 2}`,
      market: 'CN' as const,
      symbol: '600519',
      stockName: '贵州茅台',
      brokerName: `测试券商${i + 2}`,
      publishDate: `2026-11-${String(28 - i).padStart(2, '0')}`,
      title: `分页测试研报标题 ${i + 2}`,
      rating: '买入',
      ratingChange: 'maintain' as const,
      fiscalYear: Y,
      epsForecast: 68.25,
      targetPrice: 1900,
      currency: 'CNY',
      source: 'eastmoney_report' as const,
    }));
    upsertBrokerEvents(db, extra);
    const ctx = makeCtx(db);

    const outcome = await run(ctx, '/stock 600519');
    const out = plain(outcome);
    expect(out).toContain('机构盈利预测与研报动态（共 12 条）');
    expect(out).toContain('第 1/2 页');
    expect(out).toContain('共 12 条');
    expect(out).toContain('中信证券');
    expect(out).not.toContain('分页测试研报标题 12');
    // The stock trend chart is rendered from the bundled history seed, and
    // while it is present the arrow keys belong to chart switching.
    expect(out).toContain('一致预期净利润 vs 日频收盘价（双轴走势）');
    expect(out).toContain('←/→ 切换图表');
    expect(out).toContain('Shift+←/→ 翻页');
    expect(outcome.blocks.some((b) => b.type === 'chart')).toBe(true);

    const table = outcome.blocks.find((b): b is TableBlock => b.type === 'table' && b.rows.some((r) => String((r[0] as { text?: string })?.text ?? r[0]).startsWith('2026-11')));
    expect(table).toBeDefined();
    expect(table!.rows).toHaveLength(12); // full dataset is kept in the block
    expect(table!.pagination).toEqual({ pageSize: 10 });
    expect(table!.pageHint).toContain('Shift+←/→');

    table!.page = 1;
    const page2 = blocksToPlainText([table!], 140);
    expect(page2).toContain('第 2/2 页');
    expect(page2).toContain('分页测试研报标题 12');
    expect(page2).not.toContain('中信证券');
    expect(page2).toContain('研报标题');

    const limited = plain(await run(ctx, '/stock 600519 --events 3'));
    expect(limited).toContain('最近 3 条 / 共 12 条');
    expect(limited).not.toContain('第 1/2 页');
  });

  it('/stock resolves a stock by Chinese name using the local pool when offline', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const out = plain(await run(ctx, '/stock 贵州茅台 --events 0'));
    expect(out).toContain('贵州茅台 600519');
    expect(out).toContain('机构盈利预测与研报动态');
  });

  it('/stock and /financial accept complete security short names and reject partial names', async () => {
    const { db } = seedDb();
    upsertStocks(db, [
      {
        market: 'HK',
        symbol: '00100',
        name: 'MINIMAX-W',
        priceCurrency: 'HKD',
        latestPrice: 200,
        priceDate: '2026-12-14',
        updatedAt: new Date().toISOString(),
      },
    ]);
    const ctx = makeCtx(db);

    // Complete short names (case-insensitive, surrounding whitespace ignored) resolve.
    expect(plain(await run(ctx, '/stock 贵州茅台 --events 0'))).toContain('贵州茅台 600519');
    expect(plain(await run(ctx, '/stock 腾讯控股 --events 0'))).toContain('腾讯控股');
    expect(plain(await run(ctx, '/stock minimax-w --events 0'))).toContain('MINIMAX-W');

    // Partial names are not fuzzy-matched.
    const partial = plain(await run(ctx, '/stock 贵州'));
    expect(partial).toContain('无法识别');
    expect(partial).not.toContain('贵州茅台 600519');
    expect(plain(await run(ctx, '/stock 腾讯'))).toContain('无法识别');
    expect(plain(await run(ctx, '/stock MiniMax'))).toContain('无法识别');

    // /financial resolves the name before reporting the offline gate, so exact
    // names reach the offline error while partial names are rejected as unknown.
    expect(plain(await run(ctx, '/financial 贵州茅台'))).toContain('离线模式');
    expect(plain(await run(ctx, '/financial 腾讯控股'))).toContain('离线模式');
    expect(plain(await run(ctx, '/financial MINIMAX-W'))).toContain('离线模式');
    expect(plain(await run(ctx, '/financial 贵州'))).toContain('无法识别');
    expect(plain(await run(ctx, '/financial MiniMax'))).toContain('无法识别');
  });

  it('/financial refuses to run in offline mode and documents its flags', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const out = plain(await run(ctx, '/financial 600519'));
    expect(out).toContain('离线模式');
    const help = plain(await run(ctx, '/help financial'));
    expect(help).toContain('--statement');
    expect(help).toContain('--period');
    expect(help).toContain('--view');
    expect(help).toContain('利润表');
  });

  it('resolveStockName reads the security short name from the local pool', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    expect(await resolveStockName(ctx, 'CN', '600519')).toBe('贵州茅台');
    expect(await resolveStockName(ctx, 'CN', '999999')).toBeNull();
  });

  it('resolveStockRef accepts CN/HK/US formats', () => {
    expect(resolveStockRef('600519')).toEqual({ market: 'CN', symbol: '600519' });
    expect(resolveStockRef('SH600519')).toEqual({ market: 'CN', symbol: '600519' });
    expect(resolveStockRef('600519.SH')).toEqual({ market: 'CN', symbol: '600519' });
    expect(resolveStockRef('00700')).toEqual({ market: 'HK', symbol: '00700' });
    expect(resolveStockRef('HK700')).toEqual({ market: 'HK', symbol: '00700' });
    expect(resolveStockRef('AAPL')).toEqual({ market: 'US', symbol: 'AAPL' });
    expect(resolveStockRef('CN:600519')).toEqual({ market: 'CN', symbol: '600519' });
    expect(resolveStockRef('???')).toBeNull();
  });

  it('/radar returns filtered change rows, honours watchlist bypass and sort options', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const out = plain(await run(ctx, '/radar'));
    expect(out).toContain('一致预期异动榜 · 1 日窗口');
    expect(out).toContain('贵州茅台');
    expect(out).toContain('+5.00%');
    // 平安银行 is in the watchlist, so its tiny +0.50% move bypasses the noise filter
    expect(out).toContain('平安银行');
    expect(out).toContain('+0.50%');
    // 宁德时代 is not in the watchlist and only has 2 analysts / +1% => filtered out
    expect(out).not.toContain('宁德时代');

    const w7 = plain(await run(ctx, '/radar --window 7 --market CN --sort analysts'));
    expect(w7).toContain('7 日窗口');
    expect(w7).toContain('+13.75%');

    const hk = plain(await run(ctx, '/radar --market HK'));
    expect(hk).toContain('一致预期异动榜');
    expect(hk).toContain('暂无记录');

    const page = await run(ctx, '/radar --page --limit 1');
    expect(page.pager).toBeDefined();
    expect(page.blocks).toHaveLength(0);
    expect(blocksToPlainText(page.pager!.blocks, 120)).toContain('一致预期异动榜');

    const badEnum = parseCommandLine('/radar --sort nope');
    expect(badEnum.ok).toBe(false);
  });

  it('/radar falls back to baseline mode on a fresh database', async () => {
    const db = createDatabase(':memory:', true);
    const now = new Date().toISOString();
    upsertStocks(db, [
      { market: 'CN', symbol: '600519', name: '贵州茅台', priceCurrency: 'CNY', latestPrice: 1500, totalShares: 1.25e9, updatedAt: now },
    ]);
    upsertForecastSnapshots(db, [
      { market: 'CN', symbol: '600519', fiscalYear: Y, isActual: false, metric: 'eps', value: 68.25, currency: 'CNY', analystCount: 31, source: 'eastmoney', snapshotDate: '2026-12-14' },
    ]);
    const ctx = makeCtx(db);
    const result = queryRadarChanges(db, { market: 'ALL', windowDays: 1, scope: 'all', minAnalysts: 3, minDeltaPct: 0.02 });
    expect(result.mode).toBe('baseline');
    const out = plain(await run(ctx, '/radar'));
    expect(out).toContain('首日基线模式');
    expect(out).toContain('贵州茅台');
    expect(out).toContain('基线');
  });

  it('/events lists broker events and supports rating/scope filters', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const all = plain(await run(ctx, '/events'));
    expect(all).toContain('券商最新动态流');
    expect(all).toContain('中信证券');
    expect(all).toContain('贵州茅台');
    expect(all).toContain('上调');
    expect(all).not.toContain('[PDF]');
    expect(all).toContain('高盛');
    expect(all).toContain('首次');

    const up = plain(await run(ctx, '/events --rating upgrade'));
    expect(up).toContain('中信证券');
    expect(up).not.toContain('高盛');

    const watch = plain(await run(ctx, '/events --scope watchlist'));
    expect(watch).toContain('暂无机构动态记录');
  });

  it('/events tables auto-paginate with the shared 10-row rules; --page keeps the full-screen pager unchanged', async () => {
    const { db } = seedDb();
    upsertBrokerEvents(
      db,
      Array.from({ length: 10 }, (_, i) => ({
        eventUid: `em:eventpage${i + 1}`,
        market: 'CN' as const,
        symbol: '600519',
        stockName: '贵州茅台',
        brokerName: `动态券商${i + 1}`,
        publishDate: `2026-10-${String(20 - i).padStart(2, '0')}`,
        title: `动态分页标题 ${i + 1}`,
        rating: '买入',
        ratingChange: 'maintain' as const,
        fiscalYear: Y,
        currency: 'CNY',
        source: 'eastmoney_report' as const,
      }))
    );
    const ctx = makeCtx(db);
    const outcome = await run(ctx, '/events --limit 12');
    const table = outcome.blocks.find((b): b is TableBlock => b.type === 'table');
    expect(table).toBeDefined();
    expect(table!.rows.length).toBeGreaterThan(10);
    expect(table!.pagination).toEqual({ pageSize: 10 });
    expect(plain(outcome)).toContain('第 1/');
    expect(plain(outcome)).toContain('输入框为空时按 ←/→ 翻页');

    const paged = await run(ctx, '/events --limit 12 --page');
    expect(paged.pager).toBeDefined();
    const pagedTable = paged.pager!.blocks.find((b): b is TableBlock => b.type === 'table');
    expect(pagedTable).toBeDefined();
    expect(pagedTable!.pagination).toBeUndefined();
  });

  it('/watch lists, adds and removes watchlist items', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const list0 = plain(await run(ctx, '/watch'));
    expect(list0).toContain('关注池');
    expect(list0).toContain('平安银行');
    expect(list0).toContain('核心持仓(1)');

    const add = plain(await run(ctx, '/watch add 300750 09988 --group 重点跟踪'));
    expect(add).toContain('已向分组「重点跟踪」写入 2 条关注记录');
    expect(add).toContain('宁德时代');
    const list1 = plain(await run(ctx, '/watch list'));
    expect(list1).toContain('重点跟踪(2)');
    expect(list1).toContain('09988');

    const allItems = list1;
    expect(allItems).toContain('300750');

    // find the added HK item's ID through the repository via another list call
    const rows = (await run(ctx, '/watch')).blocks;
    expect(rows.length).toBeGreaterThan(0);
    // remove by a known id: fetch ids from list output by regex (ID column is first numeric column)
    const idMatch = list1.split('\n').find((l) => l.includes('09988'));
    expect(idMatch).toBeDefined();
    const id = Number(idMatch!.trim().split(/\s+/)[0]);
    expect(Number.isInteger(id)).toBe(true);
    const rm = plain(await run(ctx, `/watch rm ${id}`));
    expect(rm).toContain('已移除关注记录');
    const rmAgain = plain(await run(ctx, `/watch rm ${id}`));
    expect(rmAgain).toContain('未找到关注记录');

    const badGroup = plain(await run(ctx, '/watch add 600000 --group 不存在'));
    expect(badGroup).toContain('未找到分组');
    const badSub = plain(await run(ctx, '/watch blah'));
    expect(badSub).toContain('未知子命令');
    const badCode = plain(await run(ctx, '/watch add ???'));
    expect(badCode).toContain('未解析到有效股票代码');
  });

  it('/export writes CSV/JSON files using the shared exporter and reports the path', async () => {
    const { db } = seedDb();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmon-tui-'));
    try {
      const ctx = makeCtx(db, tmp);
      const csvOut = await run(ctx, '/export --format csv --window 1');
      const csvText = plain(csvOut);
      expect(csvText).toContain('导出成功 · CSV');
      const csvPath = path.join(tmp, 'exports', 'consensus_2026-12-14_1d.csv');
      expect(fs.existsSync(csvPath)).toBe(true);
      const csvBody = fs.readFileSync(csvPath, 'utf8');
      expect(csvBody.startsWith('\uFEFF')).toBe(true);
      expect(csvBody).toContain('代码,名称');
      expect(csvBody).toContain('贵州茅台');

      const jsonOut = await run(ctx, '/export --format json --out custom/report.json');
      expect(plain(jsonOut)).toContain('导出成功 · JSON');
      const customPath = path.join(tmp, 'custom', 'report.json');
      expect(fs.existsSync(customPath)).toBe(true);
      const parsed = JSON.parse(fs.readFileSync(customPath, 'utf8')) as { rows: unknown[]; windowDays: number };
      expect(parsed.windowDays).toBe(1);
      expect(parsed.rows.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('/index lists bundled core indices and shows constituents with weights', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const listOutcome = await run(ctx, '/index');
    const listTable = listOutcome.blocks.find((b): b is TableBlock => b.type === 'table');
    expect(listTable).toBeDefined();
    expect(listTable!.pagination).toEqual({ pageSize: 10 });
    const listRows = listTable!.rows
      .map((row) => row.map((cell) => (typeof cell === 'string' ? cell : cell.text)).join(' '))
      .join('\n');
    expect(listRows).toContain('沪深300');
    expect(listRows).toContain('恒生科技指数');
    expect(listRows).toContain('标普500');
    expect(listRows).toContain('纳指');
    expect(plain(listOutcome)).toContain('第 1/2 页');
    expect(plain(listOutcome)).toContain('核心指数 · 当前成分股与权重');

    const hs300 = plain(await run(ctx, '/index 沪深300 --limit 5'));
    expect(hs300).toContain('沪深300 · 当前成分股与权重');
    expect(hs300).toContain('成分股数');
    expect(hs300).toContain('权重来源');
    expect(hs300).toContain('仅展示前 5 只');
    expect(hs300).toMatch(/\d+\.\d{2}/);

    const hsi = plain(await run(ctx, '/index 恒生指数'));
    expect(hsi).toContain('官方前50权重');
    expect(hsi).toContain('权重口径');

    const nz = plain(await run(ctx, '/index 纳指 --limit 3'));
    expect(nz).toContain('无公开权重');
    expect(nz).toContain('—');

    const unknown = plain(await run(ctx, '/index 不存在指数'));
    expect(unknown).toContain('未找到指数');

    // Many constituents default to inline pagination (same page size as the /stock research table)
    const zz500 = await run(ctx, '/index 中证500');
    expect(zz500.pager).toBeUndefined();
    const zzTable = zz500.blocks.find((b): b is TableBlock => b.type === 'table');
    expect(zzTable).toBeDefined();
    expect(zzTable!.pagination).toEqual({ pageSize: 10 });
    expect(zzTable!.rows.length).toBeGreaterThan(10);
    expect(plain(zz500)).toMatch(/第 1\/\d+ 页/);

    const limited = await run(ctx, '/index 中证500 --limit 12');
    const limitedTable = limited.blocks.find((b): b is TableBlock => b.type === 'table');
    expect(limitedTable!.rows).toHaveLength(12);
    expect(blocksToPlainText([limitedTable!], 100)).toContain('第 1/2 页');
  });

  it('/config is read-only and shows key settings', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const out = plain(await run(ctx, '/config'));
    expect(out).toContain('当前配置（只读）');
    expect(out).toContain('定时同步');
    expect(out).toContain('覆盖机构数下限');
    expect(out).toContain('市场开关');
    expect(out).toContain('Webhook 推送');
    expect(out).toContain('涨跌配色');
  });

  it('/stock multi-fiscal-year table matches the web layout (columns, merged fiscal badge, order, centered)', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const outcome = await run(ctx, '/stock 600519');
    const out = plain(outcome);
    expect(out).toContain('多财年一致预期与估值');
    const headerLine = out.split('\n').find((l) => l.includes('财年') && l.includes('一致预期EPS'));
    expect(headerLine).toBeDefined();
    const headers = ['财年', '一致预期EPS', '一致预期净利润', '每股派息', 'PE一致预期', '覆盖机构数', '来源'];
    const positions = headers.map((h) => headerLine!.indexOf(h));
    expect(positions.every((p) => p >= 0)).toBe(true);
    for (let i = 1; i < positions.length; i++) expect(positions[i]).toBeGreaterThan(positions[i - 1]);
    expect(headerLine).not.toContain('口径');
    expect(out).toContain(`FY${Y - 1} 实际 A`);
    expect(out).toContain(`FY${Y} 预期 E`);
    expect(out).toContain(`FY${Y + 1} 预期 E`);

    const table = outcome.blocks.find(
      (b): b is TableBlock => b.type === 'table' && b.columns.some((c) => c.header === '一致预期EPS')
    );
    expect(table).toBeDefined();
    expect(table!.columns.map((c) => c.align)).toEqual(['center', 'center', 'center', 'center', 'center', 'center', 'center']);
  });

  it('broker report titles drop the [PDF] prefix, wrap completely and carry clickable PDF links', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const outcome = await run(ctx, '/stock 600519');
    const table = outcome.blocks.find(
      (b): b is TableBlock => b.type === 'table' && b.columns.some((c) => c.header === '研报标题')
    );
    expect(table).toBeDefined();
    const titleCol = table!.columns.findIndex((c) => c.header === '研报标题');
    expect(table!.columns[titleCol].wrap).toBe(true);

    const rendered = renderBlocksWithLinks([table!], 100, 'cn');
    const plainLines = rendered.lines.map((l) => stripAnsi(l));
    expect(plainLines.join('\n')).not.toContain('[PDF]');
    expect(plainLines.join('\n')).not.toContain('…');

    const links = rendered.links.filter((l) => l.url === 'https://pdf.dfcfw.com/pdf/H3_test1_1.pdf');
    expect(links.length).toBeGreaterThan(0);
    const titleText = links
      .map((l) => sliceDisplayCells(plainLines[l.line], l.colStart, l.colEnd).trim())
      .join('');
    expect(titleText).toBe(LONG_TITLE);
    expect(links.length).toBeGreaterThan(1); // long title wrapped onto multiple lines
  });

  it('/events also wraps full titles without [PDF] and links them to report URLs', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const outcome = await run(ctx, '/events');
    const table = outcome.blocks.find((b): b is TableBlock => b.type === 'table' && b.columns.some((c) => c.header === '研报标题'));
    expect(table).toBeDefined();
    const rendered = renderBlocksWithLinks([table!], 100, 'cn');
    const full = rendered.lines.map((l) => stripAnsi(l)).join('\n');
    expect(full).not.toContain('[PDF]');
    const urls = rendered.links.map((l) => l.url);
    expect(urls).toContain('https://pdf.dfcfw.com/pdf/H3_test1_1.pdf');
    // HK event has no pdfUrl but has reportUrl fallback? seed HK event has neither -> not linked
    expect(urls.some((u) => u.includes('etnet'))).toBe(false);
  });

  it('/clear, /quit and /sync validation do not touch the network', async () => {
    const { db } = seedDb();
    const ctx = makeCtx(db);
    const cleared = await run(ctx, '/clear');
    expect(cleared.clear).toBe(true);
    const quit = await run(ctx, '/quit');
    expect(quit.quit).toBe(true);
    const badMarket = plain(await run(ctx, '/sync --market xx'));
    expect(badMarket).toContain('取值无效');
  });
});
