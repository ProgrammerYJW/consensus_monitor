import { StringDecoder } from 'node:string_decoder';
import { closeDb, getDb } from '../server/db/client.js';
import { loadConfig } from '../server/config.js';
import { TuiApp } from './app.js';
import { KeyParser, type InputEvent } from './input.js';
import { renderLayout } from './render/layout.js';
import { TerminalScreen } from './render/screen.js';
import { enableWindowsConsoleMouse } from './windowsMouse.js';

/** Run the interactive full-screen TUI until the user quits. */
export async function runTui(): Promise<void> {
  const db = getDb();
  const cfg = loadConfig();
  const app = new TuiApp({
    db,
    config: cfg,
    projectRoot: process.cwd(),
    colorScheme: cfg.ui.colorScheme,
  });

  const screen = new TerminalScreen(process.stdout);
  const stdin = process.stdin;
  const parser = new KeyParser();
  const decoder = new StringDecoder('utf8');

  let closed = false;
  let rafPending = false;
  let spinnerTimer: NodeJS.Timeout | null = null;
  let escTimer: NodeJS.Timeout | null = null;
  let resolveDone: (() => void) | null = null;

  const cleanup = (code = 0): void => {
    if (closed) return;
    closed = true;
    if (spinnerTimer) clearInterval(spinnerTimer);
    if (escTimer) clearTimeout(escTimer);
    process.stdout.off('resize', onResize);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('uncaughtException', onUncaughtError);
    stdin.off('data', onData);
    try {
      stdin.setRawMode(false);
    } catch {
      // ignore
    }
    stdin.pause();
    screen.leave();
    try {
      closeDb();
    } catch {
      // ignore
    }
    process.exitCode = code;
    resolveDone?.();
  };

  const draw = (): void => {
    if (closed) return;
    const cols = process.stdout.columns || 100;
    const rows = process.stdout.rows || 30;
    const state = app.getLayoutState(cols, rows);
    const layout = renderLayout(state, app.colorScheme);
    app.noteLayout(layout, rows, state.pager !== null);
    screen.draw(layout.lines, layout.cursor);
  };

  const schedule = (): void => {
    if (closed || rafPending) return;
    rafPending = true;
    setImmediate(() => {
      rafPending = false;
      draw();
    });
  };

  const dispatch = (events: InputEvent[]): void => {
    for (const ev of events) {
      if (closed) return;
      if (ev.type === 'mouse') {
        const res = app.handleMouse(ev.kind);
        if (res === 'render') schedule();
        continue;
      }
      if (ev.type === 'click') {
        const res = app.handleClick(ev.col, ev.row);
        if (res === 'render') schedule();
        continue;
      }
      if (ev.type === 'drag') {
        const res = app.handleDrag(ev.col, ev.row);
        if (res === 'render') schedule();
        continue;
      }
      if (ev.type === 'mouseup') {
        app.handleMouseUp();
        continue;
      }
      const action = app.handleKey(ev.key);
      if (action === 'quit' || app.shouldQuit) {
        cleanup(0);
        return;
      }
      if (action === 'render') schedule();
    }
  };

  const onData = (chunk: Buffer | string): void => {
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    dispatch(parser.push(text));
    if (closed) return;
    if (parser.hasPendingEscape()) {
      if (escTimer) clearTimeout(escTimer);
      escTimer = setTimeout(() => {
        escTimer = null;
        if (!closed) dispatch(parser.flushEscape());
      }, 35);
    } else if (escTimer) {
      clearTimeout(escTimer);
      escTimer = null;
    }
  };

  const onResize = (): void => {
    screen.invalidate();
    schedule();
  };

  const onSignal = (): void => {
    cleanup(0);
  };

  const onUncaughtError = (err: unknown): void => {
    try {
      screen.leave();
    } catch {
      // ignore
    }
    process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    cleanup(1);
  };

  app.onUpdate = schedule;

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('uncaughtException', onUncaughtError);
  process.stdout.on('resize', onResize);

  // Enter alternate screen AFTER listeners are wired up
  screen.enter();
  if (typeof stdin.setRawMode === 'function') stdin.setRawMode(true);
  // Windows: setRawMode(true) clears ENABLE_MOUSE_INPUT, so classic conhost
  // would never deliver the mouse wheel; re-add it while raw mode is active.
  enableWindowsConsoleMouse();
  // The PowerShell helper briefly changes the console title; set the TUI title.
  if (process.platform === 'win32') process.title = 'consensus_monitor TUI';
  stdin.resume();
  stdin.on('data', onData);

  spinnerTimer = setInterval(() => {
    if (app.isBusy()) {
      app.tickSpinner();
      schedule();
    }
  }, 90);

  draw();

  await new Promise<void>((resolve) => {
    resolveDone = resolve;
    if (closed) resolve();
  });
}
