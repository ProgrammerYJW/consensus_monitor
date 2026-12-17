import { EventEmitter } from 'node:events';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AppConfig,
  Market,
  SyncProgressEvent,
  TriggerType,
} from '../../shared/types.js';
import { loadConfig } from '../config.js';
import {
  createSyncRun,
  filterNewBrokerEventsByDateBroker,
  finishSyncRun,
  getWatchlistSymbolsByMarket,
  queryBrokerEvents,
  queryRadarChanges,
  upsertBrokerEvents,
  upsertForecastSnapshots,
  upsertFxRates,
  upsertStocks,
} from '../db/repositories.js';
import { fetchEastMoneyHkOrgRatings, syncEastMoneyCN } from '../adapters/eastmoney.js';
import { sleep } from '../http/client.js';
import { syncEtnetHK } from '../adapters/etnet.js';
import { fetchThsHkRatings } from '../adapters/ths.js';
import { syncYahooUS } from '../adapters/yahoo.js';
import { syncFinnhubUS } from '../adapters/finnhub.js';
import { fetchReferenceFxRates, fetchTencentQuotesBatch } from '../adapters/quote.js';
import { todayDateString } from '../adapters/types.js';
import { computeForecastChangesForDate } from './diff.js';
import { recordUsHealthOutcome } from './health.js';
import { buildDigestMarkdown, sendWebhookNotification } from './notify.js';

export const syncEvents = new EventEmitter();
syncEvents.setMaxListeners(50);

let activeSyncPromise: Promise<SyncSummary> | null = null;
let latestProgress: SyncProgressEvent = {
  runId: null,
  running: false,
  stage: 'idle',
  message: '空闲',
  percent: 0,
  timestamp: new Date().toISOString(),
};

export interface SyncSummary {
  runId: number;
  status: 'success' | 'partial' | 'failed';
  markets: Market[];
  recordsSaved: number;
  eventsSaved: number;
  changesFound: number;
  warnings: string[];
  durationMs: number;
}

export function getCurrentSyncProgress(): SyncProgressEvent {
  return latestProgress;
}

function emitProgress(runId: number | null, running: boolean, stage: string, message: string, percent: number): void {
  latestProgress = {
    runId,
    running,
    stage,
    message,
    percent: Math.max(0, Math.min(100, Math.round(percent))),
    timestamp: new Date().toISOString(),
  };
  syncEvents.emit('progress', latestProgress);
}

export async function runSync(
  db: DatabaseSync,
  options: {
    markets?: Market[];
    triggerType?: TriggerType;
    config?: AppConfig;
  } = {}
): Promise<SyncSummary> {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = executeSync(db, options).finally(() => {
    activeSyncPromise = null;
  });
  return activeSyncPromise;
}

async function executeSync(
  db: DatabaseSync,
  options: {
    markets?: Market[];
    triggerType?: TriggerType;
    config?: AppConfig;
  }
): Promise<SyncSummary> {
  const t0 = Date.now();
  const cfg = options.config || loadConfig();
  const triggerType: TriggerType = options.triggerType || 'manual';

  const targetMarkets: Market[] = options.markets?.length
    ? options.markets
    : ([
        cfg.markets.cn.enabled ? 'CN' : null,
        cfg.markets.hk.enabled ? 'HK' : null,
        cfg.markets.us.enabled && cfg.markets.us.verified ? 'US' : null,
      ].filter(Boolean) as Market[]);

  const runId = createSyncRun(db, triggerType, targetMarkets);
  const warnings: string[] = [];
  let recordsSaved = 0;
  let eventsSaved = 0;
  let failedMarkets = 0;

  const quoteTargets: Array<{ market: Market; symbol: string; secucode?: string | null }> = [];

  try {
    emitProgress(runId, true, 'init', `开始同步（${targetMarkets.join(' / ') || '无启用市场'}）...`, 5);

    // Refresh reference FX rates (non-blocking if offline)
    const fxRates = await fetchReferenceFxRates();
    upsertFxRates(db, fxRates);

    // 1. A-share (EastMoney Consensus + Route A Broker Reports)
    if (targetMarkets.includes('CN')) {
      try {
        const cnRes = await syncEastMoneyCN(cfg.markets.cn.enableReports, (msg) => {
          emitProgress(runId, true, 'CN', msg, 20);
        });
        upsertStocks(db, cnRes.stocks);
        recordsSaved += upsertForecastSnapshots(db, cnRes.forecasts);
        eventsSaved += upsertBrokerEvents(db, cnRes.brokerEvents);
        warnings.push(...cnRes.warnings);

        for (const s of cnRes.stocks) {
          quoteTargets.push({ market: 'CN', symbol: s.symbol, secucode: s.secucode });
        }
      } catch (err) {
        failedMarkets++;
        warnings.push(`A 股同步失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. HK (etnet Watchlist)
    if (targetMarkets.includes('HK')) {
      try {
        const hkWatch = getWatchlistSymbolsByMarket(db, 'HK').map((x) => x.symbol);
        if (hkWatch.length === 0) {
          warnings.push('港股关注池为空，跳过港股同步');
        } else {
          emitProgress(runId, true, 'HK', `开始抓取港股关注池（${hkWatch.length} 只）...`, 40);
          const hkRes = await syncEtnetHK(hkWatch, cfg.markets.hk.concurrency || 3, (done, total, sym) => {
            const pct = 40 + (done / Math.max(total, 1)) * 25;
            emitProgress(runId, true, 'HK', `港股 etnet：${done}/${total}（${sym}）`, pct);
          });
          upsertStocks(db, hkRes.stocks);
          recordsSaved += upsertForecastSnapshots(db, hkRes.forecasts);
          eventsSaved += upsertBrokerEvents(db, hkRes.brokerEvents);
          warnings.push(...hkRes.warnings);

          // Also fetch mainland / Chinese-broker HK coverage for watchlist stocks
          for (const sym of hkWatch) {
            quoteTargets.push({ market: 'HK', symbol: sym });
            try {
              const mainlandEvents = await fetchEastMoneyHkOrgRatings(sym, 200);
              if (mainlandEvents.length > 0) {
                eventsSaved += upsertBrokerEvents(db, mainlandEvents);
              }
              await sleep(120);
            } catch {
              // Non-blocking per HK stock
            }
            try {
              // Supplementary 同花顺 HK ratings (covers 华泰/中信/浙商 etc.), deduped against existing rows
              const thsEvents = await fetchThsHkRatings(sym);
              const fresh = filterNewBrokerEventsByDateBroker(db, thsEvents);
              if (fresh.length > 0) {
                eventsSaved += upsertBrokerEvents(db, fresh);
              }
              await sleep(120);
            } catch {
              // Non-blocking per HK stock
            }
          }
        }
      } catch (err) {
        failedMarkets++;
        warnings.push(`港股同步失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 3. US (opt-in Yahoo / Finnhub)
    if (targetMarkets.includes('US')) {
      if (!cfg.markets.us.enabled) {
        warnings.push('美股模块未启用，已跳过');
      } else {
        try {
          const usWatch = getWatchlistSymbolsByMarket(db, 'US').map((x) => x.symbol);
          if (usWatch.length === 0) {
            warnings.push('美股关注池为空，跳过美股同步');
          } else {
            emitProgress(runId, true, 'US', `正在同步美股关注池（${usWatch.length} 只 · ${cfg.markets.us.source}）...`, 70);
            const usRes =
              cfg.markets.us.source === 'finnhub'
                ? await syncFinnhubUS(usWatch, cfg.markets.us.finnhubKey, cfg.markets.us.proxy, (done, total, sym) => {
                    emitProgress(runId, true, 'US', `美股 Finnhub：${done}/${total}（${sym}）`, 70 + (done / total) * 10);
                  })
                : await syncYahooUS(usWatch, cfg.markets.us.proxy, (done, total, sym) => {
                    emitProgress(runId, true, 'US', `美股 Yahoo：${done}/${total}（${sym}）`, 70 + (done / total) * 10);
                  });

            upsertStocks(db, usRes.stocks);
            recordsSaved += upsertForecastSnapshots(db, usRes.forecasts);
            warnings.push(...usRes.warnings);
            recordUsHealthOutcome(usRes.stocks.length > 0 || usRes.forecasts.length > 0, cfg);
          }
        } catch (err) {
          failedMarkets++;
          const msg = err instanceof Error ? err.message : String(err);
          const { autoDisabled } = recordUsHealthOutcome(false, cfg);
          warnings.push(
            `美股同步失败：${msg}${autoDisabled ? '（已连续 3 天失败，自动降级关闭美股模块）' : ''}`
          );
        }
      }
    }

    // 4. Batch Quotes & Total Shares (Tencent qt.gtimg.cn) for Forward PE & Implied Net Profit
    if (quoteTargets.length > 0) {
      try {
        emitProgress(runId, true, 'quotes', `正在批量拉取收盘价与总股本（${quoteTargets.length} 只）...`, 83);
        const quoteRecords = await fetchTencentQuotesBatch(quoteTargets);
        upsertStocks(db, quoteRecords);
      } catch (err) {
        warnings.push(`行情/股本更新异常（不影响一致预期入库）：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 5. Recompute 1D / 7D / 30D changes
    emitProgress(runId, true, 'diff', '正在计算 1日 / 7日 / 30日 一致预期变动...', 92);
    const today = todayDateString();
    const changes = computeForecastChangesForDate(db, today, targetMarkets);
    const changesFound = changes.length;

    // 6. Optional Webhook notification
    if (cfg.webhook.enabled && cfg.webhook.url.trim()) {
      try {
        const radarWatch = queryRadarChanges(db, {
          market: 'ALL',
          windowDays: 1,
          scope: 'watchlist',
          limit: 15,
        });
        const radarAll = queryRadarChanges(db, {
          market: 'ALL',
          windowDays: 1,
          scope: 'all',
          minAnalysts: cfg.filters.minAnalystCount,
          minDeltaPct: cfg.filters.minDeltaPct,
          limit: 50,
        });
        const topUp = radarAll.mode === 'changes' ? radarAll.rows.filter((r) => (r.deltaPct ?? 0) > 0) : [];
        const topDown = radarAll.mode === 'changes' ? radarAll.rows.filter((r) => (r.deltaPct ?? 0) < 0) : [];
        const watchMovers = radarWatch.mode === 'changes' ? radarWatch.rows : [];
        const highlights = queryBrokerEvents(db, {
          market: 'ALL',
          scope: cfg.webhook.onlyWatchlist ? 'watchlist' : 'all',
          limit: 8,
        }).filter((e) => e.publishDate === today);

        if (watchMovers.length > 0 || (!cfg.webhook.onlyWatchlist && (topUp.length > 0 || topDown.length > 0)) || highlights.length > 0) {
          const md = buildDigestMarkdown({
            date: today,
            watchlistMovers: watchMovers,
            topUp: cfg.webhook.onlyWatchlist ? [] : topUp,
            topDown: cfg.webhook.onlyWatchlist ? [] : topDown,
            highlights,
          });
          const hookRes = await sendWebhookNotification(cfg.webhook, `一致预期异动播报 (${today})`, md);
          if (!hookRes.ok) warnings.push(`Webhook 推送失败：${hookRes.message}`);
        }
      } catch (err) {
        warnings.push(`Webhook 推送异常：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const status: 'success' | 'partial' | 'failed' =
      failedMarkets === 0 ? 'success' : failedMarkets < targetMarkets.length ? 'partial' : 'failed';

    finishSyncRun(db, runId, {
      status,
      recordsSaved,
      eventsSaved,
      changesFound,
      errorMessage: warnings.length > 0 ? warnings.join('\n') : null,
    });

    emitProgress(
      runId,
      false,
      'done',
      `同步完成：快照 ${recordsSaved} 条 · 研报动态 ${eventsSaved} 条 · 变动 ${changesFound} 条`,
      100
    );

    return {
      runId,
      status,
      markets: targetMarkets,
      recordsSaved,
      eventsSaved,
      changesFound,
      warnings,
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    finishSyncRun(db, runId, {
      status: 'failed',
      recordsSaved,
      eventsSaved,
      changesFound: 0,
      errorMessage: errMsg,
    });
    emitProgress(runId, false, 'error', `同步异常：${errMsg}`, 0);
    return {
      runId,
      status: 'failed',
      markets: targetMarkets,
      recordsSaved,
      eventsSaved,
      changesFound: 0,
      warnings: [errMsg],
      durationMs: Date.now() - t0,
    };
  }
}
