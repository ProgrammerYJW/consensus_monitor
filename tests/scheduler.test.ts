import { describe, expect, it } from 'vitest';
import { parseSlotToCron, shouldTriggerStartupCatchup } from '../src/server/services/scheduler.js';

describe('Scheduler 10/15/18 slots & startup catch-up logic', () => {
  const schedule = {
    enabled: true,
    weekdaysOnly: true,
    slots: ['10:00', '15:00', '18:00'],
    catchupOnStartup: true,
  };

  it('parses slots into weekday cron expressions', () => {
    expect(parseSlotToCron('10:00', true)).toEqual({ expr: '0 10 * * 1-5', triggerType: 'schedule_10' });
    expect(parseSlotToCron('15:00', true)).toEqual({ expr: '0 15 * * 1-5', triggerType: 'schedule_15' });
    expect(parseSlotToCron('18:00', false)).toEqual({ expr: '0 18 * * *', triggerType: 'schedule_18' });
  });

  it('triggers catch-up when starting at 20:30 on a weekday and 18:00 slot was missed', () => {
    // 2026-12-14 is Monday
    const now = new Date('2026-12-14T20:30:00');
    const dec = shouldTriggerStartupCatchup({
      now,
      schedule,
      lastCompletedSyncAt: '2026-12-14T15:05:00',
    });
    expect(dec).toEqual({ shouldCatchup: true, missedSlot: '18:00' });
  });

  it('does NOT trigger catch-up when 18:00 slot already completed today', () => {
    const now = new Date('2026-12-14T20:30:00');
    const dec = shouldTriggerStartupCatchup({
      now,
      schedule,
      lastCompletedSyncAt: '2026-12-14T18:02:00',
    });
    expect(dec).toEqual({ shouldCatchup: false, missedSlot: null });
  });

  it('skips catch-up on weekends when weekdaysOnly is true', () => {
    // 2026-12-13 is Sunday
    const now = new Date('2026-12-13T19:00:00');
    const dec = shouldTriggerStartupCatchup({
      now,
      schedule,
      lastCompletedSyncAt: null,
    });
    expect(dec).toEqual({ shouldCatchup: false, missedSlot: null });
  });
});
