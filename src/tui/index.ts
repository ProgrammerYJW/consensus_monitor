/**
 * Entry point for `cmon tui` (and `npm run tui`).
 * Order matters: locate project root & chdir BEFORE importing any server
 * module that resolves data/ or assets/ from process.cwd(), and silence
 * console output before modules may log into our full-screen UI.
 */
import { ensureProjectRootCwd } from './root.js';

type ConsoleMethod = (...args: unknown[]) => void;

export async function startTui(): Promise<void> {
  ensureProjectRootCwd();

  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    process.stderr.write(
      'cmon tui 需要在交互式终端中运行（请直接在 PowerShell / Windows Terminal 里执行，不要通过管道重定向）。\n'
    );
    process.exitCode = 1;
    return;
  }

  const saved: {
    log: ConsoleMethod;
    info: ConsoleMethod;
    debug: ConsoleMethod;
    warn: ConsoleMethod;
    error: ConsoleMethod;
  } = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    debug: console.debug.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };
  const silence: ConsoleMethod = () => {};
  console.log = silence;
  console.info = silence;
  console.debug = silence;
  console.warn = silence;
  console.error = silence;

  try {
    const { runTui } = await import('./main.js');
    await runTui();
  } finally {
    console.log = saved.log;
    console.info = saved.info;
    console.debug = saved.debug;
    console.warn = saved.warn;
    console.error = saved.error;
  }
}

// Direct invocation: node ... src/tui/index.ts
const isDirectRun = (() => {
  try {
    const entry = process.argv[1] ? new URL(`file://${process.argv[1].replace(/\\/g, '/')}`) : null;
    if (!entry) return false;
    return import.meta.url === entry.href;
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  void startTui();
}
