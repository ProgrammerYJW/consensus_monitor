import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DB_PATH } from '../../src/server/config.js';
import { findProjectRoot } from '../../src/tui/root.js';

describe('TUI shares the exact same SQLite database with the Web dashboard', () => {
  it('resolves the database to <projectRoot>/data/consensus.db (no separate TUI database)', () => {
    const root = findProjectRoot(process.cwd());
    expect(root).not.toBeNull();
    expect(path.resolve(DB_PATH)).toBe(path.resolve(root!, 'data', 'consensus.db'));

    // TUI main.ts must obtain its handle from the shared server db client (getDb),
    // never open its own DatabaseSync on a different file.
    const mainSrc = fs.readFileSync(path.resolve('src/tui/main.ts'), 'utf8');
    expect(mainSrc).toContain("from '../server/db/client.js'");
    expect(mainSrc).toContain('getDb()');
    expect(mainSrc).not.toContain('new DatabaseSync');
  });
});
