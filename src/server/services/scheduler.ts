import cron, { type ScheduledTask } from 'node-cron';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig, TriggerType } from '../../shared/types.js';
import { loadConfig } from '../config.js';
import { listSyncRuns } from '../db/repositories.js';
import { todayDateString } from '../adapters/types.js';
import { runSync } from './sync.js';

let activeTasks: ScheduledTask[] = [];

export function parseSlotToCron(slot: string, weekdaysOnly: boolean): { expr: string; triggerType: TriggerType } | null {
  const m = slot.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  const dow = weekdaysOnly ? '1-5' : '*';
  const triggerType: TriggerType =
    hh === 10 ? 'schedule_10' : hh === 15 ? 'schedule_15' : hh === 18 ? 'schedule_18' : 'schedule_18';
  return { expr: `${mm} ${hh} * * ${dow}`, triggerType };
}

/**
 * Pure decision function for startup catch-up:
 * Returns true if today is a valid scheduled day, at least one configured slot has already passed,
 * and no successful/partial sync has completed on or after that latest passed slot today.
 */
export function shouldTriggerStartupCatchup(params: {
  now: Date;
  schedule: AppConfig['schedule'];
  lastCompletedSyncAt: string | null;
}): { shouldCatchup: boolean; missedSlot: string | null } {
  const { now, schedule, lastCompletedSyncAt } = params;
  if (!schedule.enabled || !schedule.catchupOnStartup) {
    return { shouldCatchup: false, missedSlot: null };
  }
  const day = now.getDay(); // 0=Sun, 6=Sat
  if (schedule.weekdaysOnly && (day === 0 || day === 6)) {
    return { shouldCatchup: false, missedSlot: null };
  }

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const parsedSlots = schedule.slots
    .map((s) => {
      const m = s.trim().match(/^(\d{1,2}):(\d{2})$/);
      if (!m) return null;
      return { raw: s.trim(), minutes: Number(m[1]) * 60 + Number(m[2]) };
    })
    .filter((x): x is { raw: string; minutes: number } => Boolean(x))
    .sort((a, b) => a.minutes - b.minutes);

  let latestPassed: { raw: string; minutes: number } | null = null;
  for (const s of parsedSlots) {
    if (nowMinutes >= s.minutes) {
      latestPassed = s;
    }
  }
  if (!latestPassed) {
    return { shouldCatchup: false, missedSlot: null };
  }

  if (!lastCompletedSyncAt) {
    return { shouldCatchup: true, missedSlot: latestPassed.raw };
  }

  const lastDate = new Date(lastCompletedSyncAt);
  if (Number.isNaN(lastDate.getTime())) {
    return { shouldCatchup: true, missedSlot: latestPassed.raw };
  }

  const todayStr = todayDateString(now);
  const lastStr = todayDateString(lastDate);
  if (lastStr !== todayStr) {
    return { shouldCatchup: true, missedSlot: latestPassed.raw };
  }

  const lastMinutes = lastDate.getHours() * 60 + lastDate.getMinutes();
  if (lastMinutes < latestPassed.minutes) {
    return { shouldCatchup: true, missedSlot: latestPassed.raw };
  }

  return { shouldCatchup: false, missedSlot: null };
}

export function stopScheduler(): void {
  for (const t of activeTasks) {
    t.stop();
  }
  activeTasks = [];
}

export function startScheduler(db: DatabaseSync, cfg: AppConfig = loadConfig()): void {
  stopScheduler();
  if (!cfg.schedule.enabled) return;

  for (const slot of cfg.schedule.slots) {
    const parsed = parseSlotToCron(slot, cfg.schedule.weekdaysOnly);
    if (!parsed) continue;
    const task = cron.schedule(parsed.expr, () => {
      console.log(`[scheduler] 定时同步触发 (${slot})`);
      void runSync(db, { triggerType: parsed.triggerType });
    });
    activeTasks.push(task);
  }
}

export function checkAndRunStartupCatchup(db: DatabaseSync, cfg: AppConfig = loadConfig()): void {
  const recent = listSyncRuns(db, 10);
  const lastOk = recent.find((r) => r.status === 'success' || r.status === 'partial');
  const decision = shouldTriggerStartupCatchup({
    now: new Date(),
    schedule: cfg.schedule,
    lastCompletedSyncAt: lastOk?.finishedAt || lastOk?.startedAt || null,
  });

  if (decision.shouldCatchup) {
    console.log(`[scheduler] 检测到今日 ${decision.missedSlot} 档尚未同步，3 秒后自动执行启动补采...`);
    setTimeout(() => {
      void runSync(db, { triggerType: 'catchup' });
    }, 3000);
  }
}
