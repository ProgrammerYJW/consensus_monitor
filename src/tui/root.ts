/**
 * Project-root bootstrap for the TUI (and for `cmon` invoked from any directory).
 *
 * This module is imported FIRST by `src/server/cli.ts` and `src/tui/index.ts`.
 * Importing it has one deliberate side effect: it locates the consensus_monitor
 * project root (the directory containing package.json + assets/) and chdirs
 * there, so the existing server modules (which resolve `data/` and `assets/`
 * relative to process.cwd()) work no matter where the user launched the CLI
 * from. Nothing in the existing server/web code is modified for this.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function findProjectRoot(startDir: string): string | null {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth < 12; depth++) {
    const pkgPath = path.join(dir, 'package.json');
    const assetsDir = path.join(dir, 'assets');
    if (fs.existsSync(pkgPath) && fs.existsSync(assetsDir)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string };
        if (pkg.name === 'consensus_monitor') return dir;
      } catch {
        // keep walking up
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function ensureProjectRootCwd(moduleUrl: string = import.meta.url): string {
  const here = path.dirname(fileURLToPath(moduleUrl));
  const root = findProjectRoot(here) ?? findProjectRoot(process.cwd());
  if (root && path.resolve(process.cwd()) !== root) {
    process.chdir(root);
  }
  return root ?? process.cwd();
}

// Side effect on import (module evaluation order guarantees this runs before
// any sibling static import such as ../server/config.js is initialised).
ensureProjectRootCwd();
