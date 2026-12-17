#!/usr/bin/env node
// Must stay first: locates the project root and chdirs there so `cmon` / `cmon tui`
// work from any directory, before config/db modules evaluate their cwd-based paths.
import '../tui/root.js';
import fs from 'node:fs';
import { Command } from 'commander';
import type { Market } from '../shared/types.js';
import { inferMarketFromInput } from '../shared/presets.js';
import { loadConfig } from './config.js';
import { closeDb, getDb } from './db/client.js';
import {
  addWatchlistItems,
  listWatchlistGroups,
  listWatchlistItems,
  removeWatchlistItem,
} from './db/repositories.js';
import { runSync } from './services/sync.js';
import { runDoctorChecks } from './services/health.js';
import { generateExportPayload } from './services/exporter.js';
import { startServer } from './index.js';

const program = new Command();

program
  .name('cmon')
  .description('consensus_monitor — 本地开源 A股/港股/美股 一致预期监控系统')
  .version('0.1.0')
  .action(() => {
    // `cmon` with no subcommand starts the Web dashboard + scheduler
    startServer();
  });

program
  .command('tui')
  .description('启动全屏终端交互界面（TUI，纯命令驱动，不涉及 AI 对话）')
  .action(async () => {
    const { startTui } = await import('../tui/index.js');
    await startTui();
  });

program
  .command('serve')
  .description('启动本地 Web 看板与定时调度服务')
  .option('-H, --host <host>', '监听地址')
  .option('-p, --port <port>', '监听端口', (v) => Number(v))
  .action((opts) => {
    startServer({ host: opts.host, port: opts.port });
  });

program
  .command('sync')
  .description('立即执行一致预期同步')
  .option('-m, --market <markets>', '指定市场，逗号分隔：all | cn | hk | us', 'all')
  .action(async (opts) => {
    const db = getDb();
    try {
      let markets: Market[] | undefined;
      if (opts.market && opts.market.toLowerCase() !== 'all') {
        markets = String(opts.market)
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter((m): m is Market => m === 'CN' || m === 'HK' || m === 'US');
      }
      const res = await runSync(db, { markets, triggerType: 'cli' });
      console.log(
        `\n[sync] 状态: ${res.status} | 市场: ${res.markets.join(',')} | 快照: ${res.recordsSaved} | 研报动态: ${res.eventsSaved} | 变动: ${res.changesFound} | 耗时: ${(res.durationMs / 1000).toFixed(1)}s`
      );
      if (res.warnings.length > 0) {
        console.log('\n[warnings]');
        for (const w of res.warnings) console.log(`  - ${w}`);
      }
      if (res.status === 'failed') process.exitCode = 1;
    } finally {
      closeDb();
    }
  });

program
  .command('doctor')
  .description('检测各市场数据源连通性与本地数据库状态')
  .action(async () => {
    const cfg = loadConfig();
    const checks = await runDoctorChecks(cfg);
    console.log('\nconsensus_monitor 网络与数据源自检：\n');
    for (const c of checks) {
      const icon = c.status === 'ok' ? '✅' : c.status === 'disabled' ? '⏸️' : '❌';
      console.log(`${icon} [${c.market}] ${c.name} (${c.latencyMs}ms) — ${c.message}`);
    }
    console.log('');
  });

program
  .command('export')
  .description('导出一致预期异动报告（CSV / JSON / Markdown）')
  .option('-f, --format <fmt>', '格式：csv | json | md', 'md')
  .option('-w, --window <days>', '窗口：1 | 7 | 30', '1')
  .option('-m, --market <market>', '市场：ALL | CN | HK | US', 'ALL')
  .option('-s, --scope <scope>', '范围：all | watchlist', 'all')
  .option('-o, --out <file>', '输出文件路径（不指定则打印到 stdout）')
  .action((opts) => {
    const db = getDb();
    try {
      const fmt = opts.format === 'csv' || opts.format === 'json' ? opts.format : 'md';
      const w = Number(opts.window);
      const windowDays: 1 | 7 | 30 = w === 7 ? 7 : w === 30 ? 30 : 1;
      const payload = generateExportPayload(db, {
        format: fmt,
        market: opts.market.toUpperCase(),
        windowDays,
        scope: opts.scope === 'watchlist' ? 'watchlist' : 'all',
      });
      if (opts.out) {
        fs.writeFileSync(opts.out, payload.body, 'utf8');
        console.log(`已导出到 ${opts.out}`);
      } else {
        console.log(payload.body);
      }
    } finally {
      closeDb();
    }
  });

const wl = program.command('watchlist').description('管理自选关注池');

wl.command('list')
  .description('列出当前关注池标的')
  .action(() => {
    const db = getDb();
    try {
      const items = listWatchlistItems(db);
      for (const it of items) {
        console.log(
          `[${it.id}] [${it.groupName}] ${it.market}:${it.symbol} ${it.stockName || ''} | 股价:${it.latestPrice ?? '-'} | EPS:${it.epsCurrent ?? '-'} | FwdPE:${it.forwardPe ?? '-'}`
        );
      }
      console.log(`\n共 ${items.length} 条关注记录`);
    } finally {
      closeDb();
    }
  });

wl.command('add <codes...>')
  .description('添加股票代码到关注池（如 600519 00700 AAPL）')
  .option('-g, --group <name>', '分组名称')
  .action((codes: string[], opts) => {
    const db = getDb();
    try {
      const groups = listWatchlistGroups(db);
      let targetGroup = groups[0];
      if (opts.group) {
        targetGroup = groups.find((g) => g.name === opts.group) || targetGroup;
      }
      const parsed = codes
        .map((c) => inferMarketFromInput(c))
        .filter((x): x is { market: Market; symbol: string } => Boolean(x));
      const added = addWatchlistItems(db, targetGroup.id, parsed);
      console.log(`已向分组「${targetGroup.name}」写入 ${added} 条记录`);
    } finally {
      closeDb();
    }
  });

wl.command('remove <id>')
  .description('按记录 ID 删除关注池标的')
  .action((id: string) => {
    const db = getDb();
    try {
      removeWatchlistItem(db, Number(id));
      console.log(`已移除关注记录 #${id}`);
    } finally {
      closeDb();
    }
  });

program.parse();
