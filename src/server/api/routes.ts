import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { serveStatic } from '@hono/node-server/serve-static';
import type { DatabaseSync } from 'node:sqlite';
import type { Market, SyncProgressEvent } from '../../shared/types.js';
import { applyLiveQuoteToDetail, type LiveQuoteSnapshot } from '../../shared/valuation.js';
import { DEFAULT_HK_CORE_STOCKS, inferMarketFromInput, normalizeSymbol } from '../../shared/presets.js';
import { loadConfig, updateConfig } from '../config.js';
import {
  addWatchlistItems,
  clearWatchlistGroup,
  createWatchlistGroup,
  deleteWatchlistGroup,
  filterNewBrokerEventsByDateBroker,
  getBrokerEventsByAnalyst,
  getDashboardSummary,
  getStockDetail,
  hasStockConsensus,
  listSyncRuns,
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
} from '../db/repositories.js';
import {
  fetchEastMoneyAnalystProfile,
  fetchEastMoneyHkOrgRatings,
  fetchEastMoneyStockReportsEnriched,
  SAC_LOOKUP_URL,
  searchEastMoneyAnalysts,
  searchEastMoneySuggest,
} from '../adapters/eastmoney.js';
import { todayDateString } from '../adapters/types.js';
import { fetchEtnetSingleStock } from '../adapters/etnet.js';
import { fetchThsCnRatings, fetchThsHkRatings } from '../adapters/ths.js';
import { syncYahooUS } from '../adapters/yahoo.js';
import { syncFinnhubUS } from '../adapters/finnhub.js';
import { fetchTencentQuotesBatch } from '../adapters/quote.js';
import { FinancialsError, getFinancialStatement, listFinancialPeriods } from '../services/financials.js';
import type { FinancialPeriodType, StatementType, StatementView } from '../../shared/financials.js';
import { getCurrentSyncProgress, runSync, syncEvents } from '../services/sync.js';
import { startScheduler } from '../services/scheduler.js';
import { recordUsHealthOutcome, runDoctorChecks, verifyUsMarketSource } from '../services/health.js';
import { sendWebhookNotification } from '../services/notify.js';
import { generateExportPayload } from '../services/exporter.js';
import { getIndexDetail, getIndicesBundleUpdatedAt, listIndices } from '../services/indexMembership.js';

export function createApp(db: DatabaseSync): Hono {
  const app = new Hono();

  // --- Summary & Radar ---
  app.get('/api/summary', (c) => {
    const cfg = loadConfig();
    return c.json({
      summary: getDashboardSummary(db),
      syncProgress: getCurrentSyncProgress(),
      markets: cfg.markets,
      filters: cfg.filters,
      ui: cfg.ui,
    });
  });

  app.get('/api/radar', (c) => {
    const cfg = loadConfig();
    const marketParam = (c.req.query('market') || 'ALL').toUpperCase();
    const market: Market | 'ALL' =
      marketParam === 'CN' || marketParam === 'HK' || marketParam === 'US' ? marketParam : 'ALL';
    const wRaw = Number(c.req.query('window') || 1);
    const windowDays: 1 | 7 | 30 = wRaw === 7 ? 7 : wRaw === 30 ? 30 : 1;
    const fiscalYear = c.req.query('fiscalYear') ? Number(c.req.query('fiscalYear')) : undefined;
    const scope = c.req.query('scope') === 'watchlist' ? 'watchlist' : 'all';
    const directionRaw = c.req.query('direction') || 'all';
    const direction = directionRaw === 'up' || directionRaw === 'down' ? directionRaw : 'all';
    const minAnalysts =
      c.req.query('minAnalysts') !== undefined
        ? Number(c.req.query('minAnalysts'))
        : cfg.filters.minAnalystCount;
    const minDeltaPct =
      c.req.query('minDeltaPct') !== undefined
        ? Number(c.req.query('minDeltaPct'))
        : cfg.filters.minDeltaPct;
    const search = c.req.query('search') || '';
    const limit = Math.min(500, Math.max(20, Number(c.req.query('limit') || 200)));

    const data = queryRadarChanges(db, {
      market,
      windowDays,
      fiscalYear,
      scope,
      direction,
      minAnalysts,
      minDeltaPct,
      search,
      limit,
    });
    return c.json(data);
  });

  app.get('/api/events', (c) => {
    const marketParam = (c.req.query('market') || 'ALL').toUpperCase();
    const market: Market | 'ALL' =
      marketParam === 'CN' || marketParam === 'HK' || marketParam === 'US' ? marketParam : 'ALL';
    const scope = c.req.query('scope') === 'watchlist' ? 'watchlist' : 'all';
    const ratingChange = c.req.query('ratingChange') || 'all';
    const search = c.req.query('search') || '';
    const limit = Math.min(300, Math.max(20, Number(c.req.query('limit') || 120)));

    return c.json({
      events: queryBrokerEvents(db, { market, scope, ratingChange, search, limit }),
    });
  });

  // --- Core Index Constituents & Weights ---
  app.get('/api/indices', (c) => {
    const m = (c.req.query('market') || '').toUpperCase();
    const market: Market | undefined = m === 'CN' || m === 'HK' || m === 'US' ? m : undefined;
    return c.json({
      updatedAt: getIndicesBundleUpdatedAt(),
      indices: listIndices(market),
    });
  });

  app.get('/api/indices/:market/:name', (c) => {
    const marketRaw = c.req.param('market').toUpperCase();
    if (marketRaw !== 'CN' && marketRaw !== 'HK' && marketRaw !== 'US') {
      return c.json({ error: 'Invalid market' }, 400);
    }
    let name = c.req.param('name') || '';
    try {
      name = decodeURIComponent(name);
    } catch {
      // keep raw name
    }
    const detail = getIndexDetail(name, marketRaw as Market);
    if (!detail) {
      return c.json({ error: `未找到指数「${name}」` }, 404);
    }
    return c.json(detail);
  });

  // --- Stock Search & Detail ---
  app.get('/api/stocks/search', async (c) => {
    const q = (c.req.query('q') || '').trim();
    const m = (c.req.query('market') || '').toUpperCase();
    const market = m === 'CN' || m === 'HK' || m === 'US' ? m : undefined;
    if (!q) return c.json({ items: [] });

    const localItems = searchStocks(db, q, market);
    const seen = new Set(localItems.map((it) => `${it.market}:${it.symbol}`));

    // Augment with EastMoney live suggest (covers all A-shares including uncovered/ST/new IPOs & pinyin)
    const remoteItems = await searchEastMoneySuggest(q, market);
    const merged = [...localItems];
    for (const r of remoteItems) {
      const key = `${r.market}:${r.symbol}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({
        ...r,
        hasConsensus: hasStockConsensus(db, r.market, r.symbol),
      });
    }

    return c.json({ items: merged.slice(0, 30) });
  });

  // --- Financial Statements (A-share F10 + HK official PDF parsing, on-demand cache) ---
  app.get('/api/stocks/:market/:symbol/financials', async (c) => {
    const marketRaw = c.req.param('market').toUpperCase();
    if (marketRaw !== 'CN' && marketRaw !== 'HK') {
      return c.json({ error: '目前仅支持 A 股与港股财务报表' }, 400);
    }
    const symbol = normalizeSymbol(marketRaw as Market, c.req.param('symbol'));
    try {
      const periods = await listFinancialPeriods(db, marketRaw as Market, symbol);
      return c.json({ market: marketRaw, symbol, periods });
    } catch (err) {
      return c.json(
        { error: `获取财报期列表失败：${err instanceof Error ? err.message : String(err)}` },
        502
      );
    }
  });

  app.get('/api/stocks/:market/:symbol/financials/:statement', async (c) => {
    const marketRaw = c.req.param('market').toUpperCase();
    if (marketRaw !== 'CN' && marketRaw !== 'HK') {
      return c.json({ error: '目前仅支持 A 股与港股财务报表' }, 400);
    }
    const statement = c.req.param('statement').toLowerCase() as StatementType;
    if (!['income', 'balance', 'cashflow'].includes(statement)) {
      return c.json({ error: '无效的报表类型（应为 income / balance / cashflow）' }, 400);
    }
    const symbol = normalizeSymbol(marketRaw as Market, c.req.param('symbol'));
    const periodEnd = (c.req.query('period') || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
      return c.json({ error: '缺少或无效的 period 参数（格式 YYYY-MM-DD）' }, 400);
    }
    let periodType = (c.req.query('periodType') || '').toLowerCase() as FinancialPeriodType;
    if (!['q1', 'interim', 'q3', 'annual', 'other'].includes(periodType)) {
      try {
        const periods = await listFinancialPeriods(db, marketRaw as Market, symbol);
        const hit = periods.find((p) => p.periodEnd === periodEnd);
        if (!hit) return c.json({ error: `未找到 ${periodEnd} 对应的报告期` }, 404);
        periodType = hit.periodType;
      } catch (err) {
        return c.json(
          { error: `获取报告期失败：${err instanceof Error ? err.message : String(err)}` },
          502
        );
      }
    }
    const viewRaw = (c.req.query('view') || 'cumulative').toLowerCase();
    const view: StatementView = viewRaw === 'single' ? 'single' : 'cumulative';
    try {
      const payload = await getFinancialStatement(
        db,
        marketRaw as Market,
        symbol,
        statement,
        periodEnd,
        periodType,
        view
      );
      return c.json(payload);
    } catch (err) {
      if (err instanceof FinancialsError) {
        return c.json(
          {
            error: err.message,
            announcementUrl: err.announcementUrl || null,
            announcementTitle: err.announcementTitle || null,
          },
          502
        );
      }
      return c.json(
        { error: `获取财务报表失败：${err instanceof Error ? err.message : String(err)}` },
        502
      );
    }
  });

  app.get('/api/stocks/:market/:symbol', async (c) => {
    const marketRaw = c.req.param('market').toUpperCase();
    if (marketRaw !== 'CN' && marketRaw !== 'HK' && marketRaw !== 'US') {
      return c.json({ error: 'Invalid market' }, 400);
    }
    const symbol = normalizeSymbol(marketRaw, c.req.param('symbol'));
    let detail = getStockDetail(db, marketRaw, symbol);
    const cfg = loadConfig();

    // 1. Fetch one live quote per detail request (no polling, and no DB write unless
    // the stock is new or lacks quote data). Applied to price, market cap and valuation
    // metrics at the end of the request.
    let liveQuoteSnapshot: LiveQuoteSnapshot | null = null;
    try {
      const quotes = await fetchTencentQuotesBatch([
        { market: marketRaw, symbol, secucode: detail?.stock.secucode },
      ]);
      const q = quotes[0];
      if (q) {
        liveQuoteSnapshot = q;
        if (!detail || detail.stock.latestPrice == null || detail.stock.floatMarketCap == null) {
          upsertStocks(db, quotes);
          detail = getStockDetail(db, marketRaw, symbol);
        }
      }
    } catch {
      // Fallback to cached detail (latest close) / suggest/existing detail
    }

    // 2a. On-demand 1-year broker reports + exact F10 parent net profits & PDF links & researchers for CN stocks
    const missingExactNp = Boolean(
      detail &&
        detail.fiscalYears.length > 0 &&
        detail.fiscalYears.every((f) => f.netProfitEstimated)
    );
    const missingResearchers = Boolean(
      detail &&
        detail.brokerEvents.some((b) => b.source === 'eastmoney_report') &&
        detail.brokerEvents
          .filter((b) => b.source === 'eastmoney_report')
          .every((b) => !b.researchers || b.researchers.length === 0)
    );
    if (
      marketRaw === 'CN' &&
      detail &&
      (needsStockReportRefresh(db, 'CN', symbol, todayDateString()) || missingExactNp || missingResearchers)
    ) {
      const [emOutcome, thsOutcome] = await Promise.allSettled([
        fetchEastMoneyStockReportsEnriched(symbol, detail.stock.secucode, 365, 50),
        fetchThsCnRatings(symbol),
      ]);
      if (emOutcome.status === 'fulfilled') {
        const { reports, consensusNetProfits } = emOutcome.value;
        if (consensusNetProfits.length > 0) {
          upsertForecastSnapshots(db, consensusNetProfits);
        }
        if (reports.length > 0) {
          upsertBrokerEvents(db, reports);
        }
      }
      if (thsOutcome.status === 'fulfilled') {
        // Supplementary 同花顺 A-share ratings (broader broker coverage), deduped against existing rows
        const fresh = filterNewBrokerEventsByDateBroker(db, thsOutcome.value);
        if (fresh.length > 0) {
          upsertBrokerEvents(db, fresh);
        }
      }
      if (emOutcome.status === 'fulfilled' || thsOutcome.status === 'fulfilled') {
        markStockReportRefreshed(db, 'CN', symbol, todayDateString());
        detail = getStockDetail(db, marketRaw, symbol);
      }
    }

    // 2b. On-demand consensus fetch for HK stocks: etnet (foreign/HK brokers) + EastMoney HK F10 (mainland/Chinese brokers)
    if (marketRaw === 'HK') {
      const needEtnet = !detail || detail.fiscalYears.length === 0;
      const needMainlandHk = needsStockReportRefresh(db, 'HK', symbol, todayDateString());
      if (needEtnet || needMainlandHk) {
        const tasks: Array<Promise<void>> = [];
        if (needEtnet) {
          tasks.push(
            fetchEtnetSingleStock(symbol)
              .then((et) => {
                if (et.stockName) {
                  upsertStocks(db, [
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
                if (et.forecasts.length > 0) upsertForecastSnapshots(db, et.forecasts);
                if (et.brokerEvents.length > 0) upsertBrokerEvents(db, et.brokerEvents);
              })
              .catch(() => {
                // Uncovered HK stock or transient error — keep quote detail cleanly
              })
          );
        }
        if (needMainlandHk) {
          tasks.push(
            fetchEastMoneyHkOrgRatings(symbol, 200)
              .then((hkRatings) => {
                if (hkRatings.length > 0) {
                  upsertBrokerEvents(db, hkRatings);
                }
                markStockReportRefreshed(db, 'HK', symbol, todayDateString());
              })
              .catch(() => {
                // Non-blocking if EastMoney HK F10 fails
              })
          );
          tasks.push(
            fetchThsHkRatings(symbol)
              .then((thsRatings) => {
                const fresh = filterNewBrokerEventsByDateBroker(db, thsRatings);
                if (fresh.length > 0) {
                  upsertBrokerEvents(db, fresh);
                }
              })
              .catch(() => {
                // Non-blocking if 同花顺 HK rating page fails
              })
          );
        }
        await Promise.all(tasks);
        detail = getStockDetail(db, marketRaw, symbol);
      }
    }

    // 3. On-demand consensus fetch for US stocks when US module is enabled & verified
    if (
      marketRaw === 'US' &&
      (!detail || detail.fiscalYears.length === 0) &&
      cfg.markets.us.enabled &&
      cfg.markets.us.verified
    ) {
      try {
        const usRes =
          cfg.markets.us.source === 'finnhub'
            ? await syncFinnhubUS([symbol], cfg.markets.us.finnhubKey, cfg.markets.us.proxy)
            : await syncYahooUS([symbol], cfg.markets.us.proxy);
        if (usRes.stocks.length > 0) upsertStocks(db, usRes.stocks);
        if (usRes.forecasts.length > 0) upsertForecastSnapshots(db, usRes.forecasts);
        detail = getStockDetail(db, marketRaw, symbol);
      } catch {
        // Keep quote detail cleanly
      }
    }

    // 4. Final zero-404 safety net for obscure HK GEM / US OTC / CN listings found via suggest
    if (!detail) {
      try {
        const hits = await searchEastMoneySuggest(symbol, marketRaw);
        const exact = hits.find((h) => h.symbol === symbol);
        if (exact) {
          upsertStocks(db, [exact]);
          detail = getStockDetail(db, marketRaw, symbol);
        }
      } catch {
        // Ignore
      }
    }

    if (!detail) {
      return c.json({ error: '未找到该标的，请检查股票代码是否正确' }, 404);
    }
    if (liveQuoteSnapshot) {
      detail = applyLiveQuoteToDetail(detail, liveQuoteSnapshot);
    }
    return c.json(detail);
  });

  // --- Sell-side Analyst Profile & Search ---
  app.get('/api/analysts/search', async (c) => {
    const q = (c.req.query('q') || '').trim();
    if (!q) return c.json({ items: [] });
    try {
      const items = await searchEastMoneyAnalysts(q);
      return c.json({ items });
    } catch (err) {
      return c.json({ items: [], error: err instanceof Error ? err.message : '检索失败' });
    }
  });

  app.get('/api/analysts/:code', async (c) => {
    const rawCode = decodeURIComponent(c.req.param('code') || '').trim();
    if (!rawCode) return c.json({ error: '分析师编号或姓名不能为空' }, 400);

    try {
      let targetCode = rawCode;
      if (!/^\d+$/.test(rawCode)) {
        const hits = await searchEastMoneyAnalysts(rawCode);
        if (hits.length === 0) {
          return c.json({ error: `未找到名为「${rawCode}」的卖方分析师档案` }, 404);
        }
        targetCode = hits[0].code;
      }

      const data = await fetchEastMoneyAnalystProfile(targetCode);
      if (!data) {
        return c.json({ error: '未在东方财富分析师指数库中检索到该分析师档案' }, 404);
      }
      const recentReports = getBrokerEventsByAnalyst(db, data.profile.code, data.profile.name, 40);
      return c.json({
        profile: data.profile,
        history: data.history,
        recentReports,
        sacLookupUrl: SAC_LOOKUP_URL,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : '拉取分析师档案失败' },
        500
      );
    }
  });

  // --- Watchlist ---
  app.get('/api/watchlist', (c) => {
    const groupId = c.req.query('groupId') ? Number(c.req.query('groupId')) : undefined;
    return c.json({
      groups: listWatchlistGroups(db),
      items: listWatchlistItems(db, groupId),
    });
  });

  app.post('/api/watchlist/groups', async (c) => {
    const body = await c.req.json<{ name?: string }>();
    const name = (body.name || '').trim();
    if (!name) return c.json({ error: '分组名不能为空' }, 400);
    try {
      const group = createWatchlistGroup(db, name);
      return c.json({ group }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '分组已存在' }, 409);
    }
  });

  app.delete('/api/watchlist/groups/:id', (c) => {
    deleteWatchlistGroup(db, Number(c.req.param('id')));
    return c.json({ ok: true });
  });

  app.post('/api/watchlist/groups/:id/clear', (c) => {
    clearWatchlistGroup(db, Number(c.req.param('id')));
    return c.json({ ok: true });
  });

  app.post('/api/watchlist/groups/:id/reset-hk-default', (c) => {
    const groupId = Number(c.req.param('id'));
    clearWatchlistGroup(db, groupId);
    const added = addWatchlistItems(
      db,
      groupId,
      DEFAULT_HK_CORE_STOCKS.map((s) => ({ market: s.market, symbol: s.symbol, name: s.name }))
    );
    return c.json({ ok: true, added });
  });

  app.post('/api/watchlist/items', async (c) => {
    const body = await c.req.json<{
      groupId?: number;
      items?: Array<{ market: Market; symbol: string; name?: string; note?: string }>;
      rawText?: string;
    }>();

    const groups = listWatchlistGroups(db);
    const targetGroupId = body.groupId || groups[0]?.id;
    if (!targetGroupId) return c.json({ error: '请先创建分组' }, 400);

    const toAdd: Array<{ market: Market; symbol: string; name?: string; note?: string }> = [];
    if (Array.isArray(body.items)) {
      for (const it of body.items) {
        if (!it.market || !it.symbol) continue;
        toAdd.push({
          market: it.market,
          symbol: normalizeSymbol(it.market, it.symbol),
          name: it.name,
          note: it.note,
        });
      }
    }
    if (body.rawText) {
      const tokens = body.rawText
        .split(/[\r\n,;\t\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      for (const tk of tokens) {
        const inferred = inferMarketFromInput(tk);
        if (inferred) {
          toAdd.push(inferred);
        }
      }
    }

    if (toAdd.length === 0) {
      return c.json({ error: '未解析到有效股票代码（支持如 600519、00700、AAPL）' }, 400);
    }

    const added = addWatchlistItems(db, targetGroupId, toAdd);
    return c.json({ ok: true, added, parsedCount: toAdd.length });
  });

  app.delete('/api/watchlist/items/:id', (c) => {
    removeWatchlistItem(db, Number(c.req.param('id')));
    return c.json({ ok: true });
  });

  // --- Sync & SSE Progress ---
  app.post('/api/sync/trigger', async (c) => {
    let markets: Market[] | undefined;
    try {
      const body = await c.req.json<{ markets?: Market[] }>();
      if (Array.isArray(body?.markets) && body.markets.length > 0) {
        markets = body.markets;
      }
    } catch {
      // Optional JSON body
    }

    // Fire asynchronously so UI gets immediate response and tracks progress via SSE
    void runSync(db, { markets, triggerType: 'manual' });
    return c.json({ started: true, progress: getCurrentSyncProgress() });
  });

  app.get('/api/sync/status', (c) => {
    return c.json({
      progress: getCurrentSyncProgress(),
      runs: listSyncRuns(db, 20),
    });
  });

  app.get('/api/sync/stream', (c) => {
    return streamSSE(c, async (stream) => {
      await stream.writeSSE({
        event: 'progress',
        data: JSON.stringify(getCurrentSyncProgress()),
      });

      const listener = (ev: SyncProgressEvent) => {
        void stream.writeSSE({
          event: 'progress',
          data: JSON.stringify(ev),
        });
      };

      syncEvents.on('progress', listener);
      const keepAlive = setInterval(() => {
        void stream.writeSSE({ event: 'ping', data: 'ok' });
      }, 20000);

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          clearInterval(keepAlive);
          syncEvents.off('progress', listener);
          resolve();
        });
      });
    });
  });

  // --- Settings, US Opt-in Verification, Webhook Test, Doctor ---
  app.get('/api/settings', (c) => {
    return c.json({ config: loadConfig() });
  });

  app.put('/api/settings', async (c) => {
    const patch = await c.req.json<Record<string, unknown>>();
    const updated = updateConfig(patch);
    startScheduler(db, updated);
    return c.json({ config: updated });
  });

  app.post('/api/settings/us/verify', async (c) => {
    const body = await c.req.json<{
      source: 'yahoo' | 'finnhub';
      proxy?: string;
      finnhubKey?: string;
      enableOnSuccess?: boolean;
    }>();

    const probe = await verifyUsMarketSource({
      source: body.source || 'yahoo',
      proxy: body.proxy,
      finnhubKey: body.finnhubKey,
    });

    if (probe.ok) {
      const updated = updateConfig({
        markets: {
          us: {
            enabled: body.enableOnSuccess !== false,
            verified: true,
            source: body.source || 'yahoo',
            proxy: (body.proxy || '').trim(),
            finnhubKey: (body.finnhubKey || '').trim(),
            consecutiveFailDays: 0,
            lastFailDate: null,
            lastVerifiedAt: new Date().toISOString(),
          },
        },
      });
      return c.json({ ...probe, config: updated });
    }

    const { config } = recordUsHealthOutcome(false);
    return c.json({ ...probe, config });
  });

  app.post('/api/settings/webhook/test', async (c) => {
    const body = await c.req.json<{
      provider?: 'feishu' | 'wecom' | 'dingtalk' | 'telegram' | 'generic';
      url?: string;
      telegramChatId?: string;
    }>();
    const cfg = loadConfig();
    const target = {
      ...cfg.webhook,
      provider: body.provider || cfg.webhook.provider,
      url: body.url ?? cfg.webhook.url,
      telegramChatId: body.telegramChatId ?? cfg.webhook.telegramChatId,
    };
    const res = await sendWebhookNotification(
      target,
      'consensus_monitor 推送测试',
      '这是一条来自本地 **consensus_monitor** 的测试消息。\n\n- 状态：Webhook 配置正常\n- 定时计划：工作日 10:00 / 15:00 / 18:00'
    );
    return c.json(res);
  });

  app.get('/api/doctor', async (c) => {
    const checks = await runDoctorChecks(loadConfig());
    return c.json({ checks });
  });

  // --- Export ---
  app.get('/api/export', (c) => {
    const fmtRaw = (c.req.query('format') || 'csv').toLowerCase();
    const format: 'csv' | 'json' | 'md' = fmtRaw === 'json' ? 'json' : fmtRaw === 'md' ? 'md' : 'csv';
    const marketRaw = (c.req.query('market') || 'ALL').toUpperCase();
    const market: Market | 'ALL' =
      marketRaw === 'CN' || marketRaw === 'HK' || marketRaw === 'US' ? marketRaw : 'ALL';
    const wRaw = Number(c.req.query('window') || 1);
    const windowDays: 1 | 7 | 30 = wRaw === 7 ? 7 : wRaw === 30 ? 30 : 1;
    const fiscalYear = c.req.query('fiscalYear') ? Number(c.req.query('fiscalYear')) : undefined;
    const scope = c.req.query('scope') === 'watchlist' ? 'watchlist' : 'all';

    const payload = generateExportPayload(db, { format, market, windowDays, fiscalYear, scope });
    c.header('Content-Type', payload.contentType);
    c.header('Content-Disposition', `attachment; filename="${payload.filename}"`);
    return c.body(payload.body);
  });

  // --- Static Frontend Hosting (dist/web) ---
  const webDistDir = path.resolve(process.cwd(), 'dist/web');
  if (fs.existsSync(webDistDir)) {
    app.use('/assets/*', serveStatic({ root: './dist/web' }));
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api/')) {
        return c.json({ error: 'Not Found' }, 404);
      }
      const indexPath = path.join(webDistDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        return c.html(fs.readFileSync(indexPath, 'utf8'));
      }
      return c.text('Web assets not built. Run npm run build:web.', 404);
    });
  } else {
    app.get('/', (c) =>
      c.text('consensus_monitor API is running. Run `npm run build:web` or `npm run dev:web` for the UI.')
    );
  }

  return app;
}
