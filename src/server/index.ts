import { serve } from '@hono/node-server';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { getDb } from './db/client.js';
import { createApp } from './api/routes.js';
import { checkAndRunStartupCatchup, startScheduler } from './services/scheduler.js';
import { recordUsHealthOutcome, verifyUsMarketSource } from './services/health.js';
import { loadHistorySeedBundle } from './services/historySeed.js';
import { loadHkHistorySeedBundle } from './services/hkHistorySeed.js';
import { loadIndicesBundle } from './services/indexMembership.js';

export function startServer(opts: { host?: string; port?: number } = {}): void {
  const cfg = loadConfig();
  const host = opts.host || cfg.server.host || '127.0.0.1';
  const port = opts.port || cfg.server.port || 18688;

  const db = getDb();
  loadHistorySeedBundle();
  loadHkHistorySeedBundle();
  loadIndicesBundle();
  const app = createApp(db);

  // Start cron scheduler (default Mon-Fri 10:00 / 15:00 / 18:00)
  startScheduler(db, cfg);

  // Non-blocking US health re-check on startup if enabled
  if (cfg.markets.us.enabled) {
    void verifyUsMarketSource({
      source: cfg.markets.us.source,
      proxy: cfg.markets.us.proxy,
      finnhubKey: cfg.markets.us.finnhubKey,
    }).then((res) => {
      const { autoDisabled } = recordUsHealthOutcome(res.ok, cfg);
      if (!res.ok) {
        console.warn(
          `[health] 启动自检：美股数据源不可达 (${res.message})${autoDisabled ? '，已连续 3 天失败自动降级关闭' : ''}`
        );
      }
    });
  }

  // Startup catch-up check if latest slot today was missed
  checkAndRunStartupCatchup(db, cfg);

  serve({ fetch: app.fetch, hostname: host, port }, (info) => {
    console.log(`consensus_monitor 已启动: http://${host}:${info.port}`);
    console.log(
      `定时计划: ${cfg.schedule.enabled ? `${cfg.schedule.weekdaysOnly ? '工作日' : '每日'} ${cfg.schedule.slots.join(' / ')}` : '已关闭'}`
    );
  });
}

// Run directly when executed via node/tsx src/server/index.ts
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
