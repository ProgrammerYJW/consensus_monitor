import { describe, expect, it } from 'vitest';
import { KeyParser } from '../../src/tui/input.js';
import { getBrowserOpenCommand, openInDefaultBrowser } from '../../src/tui/open.js';

describe('TUI raw input parser (keys, paste, mouse wheel)', () => {
  it('parses printable text, CJK chunks and control keys', () => {
    const p = new KeyParser();
    const ev1 = p.push('/rad');
    expect(ev1).toEqual([{ type: 'key', key: { sequence: '/rad' } }]);
    const ev2 = p.push('\r');
    expect(ev2[0]).toMatchObject({ type: 'key', key: { name: 'return' } });
    const ev3 = p.push('\t');
    expect(ev3[0]).toMatchObject({ type: 'key', key: { name: 'tab' } });
    const ev4 = p.push('\x7f');
    expect(ev4[0]).toMatchObject({ type: 'key', key: { name: 'backspace' } });
    const ev5 = p.push('\x03');
    expect(ev5[0]).toMatchObject({ type: 'key', key: { name: 'c', ctrl: true } });
    const ev6 = p.push('贵州茅台');
    expect(ev6).toEqual([{ type: 'key', key: { sequence: '贵州茅台' } }]);
  });

  it('parses navigation sequences, including split chunks and shift/ctrl variants', () => {
    const p = new KeyParser();
    expect(p.push('\x1b[A')[0]).toMatchObject({ type: 'key', key: { name: 'up' } });
    expect(p.push('\x1b[B')[0]).toMatchObject({ type: 'key', key: { name: 'down' } });
    expect(p.push('\x1b[5~')[0]).toMatchObject({ type: 'key', key: { name: 'pageup' } });
    expect(p.push('\x1b[6~')[0]).toMatchObject({ type: 'key', key: { name: 'pagedown' } });
    expect(p.push('\x1b[3~')[0]).toMatchObject({ type: 'key', key: { name: 'delete' } });
    expect(p.push('\x1b[H')[0]).toMatchObject({ type: 'key', key: { name: 'home' } });
    expect(p.push('\x1b[1;2A')[0]).toMatchObject({ type: 'key', key: { name: 'up', shift: true } });
    expect(p.push('\x1b[1;5B')[0]).toMatchObject({ type: 'key', key: { name: 'down', ctrl: true } });
    expect(p.push('\x1b[1;2C')[0]).toMatchObject({ type: 'key', key: { name: 'right', shift: true } });
    expect(p.push('\x1b[1;2D')[0]).toMatchObject({ type: 'key', key: { name: 'left', shift: true } });
    // split across chunks
    expect(p.push('\x1b')).toEqual([]);
    expect(p.hasPendingEscape()).toBe(true);
    expect(p.push('[')).toEqual([]);
    expect(p.push('A')[0]).toMatchObject({ type: 'key', key: { name: 'up' } });
  });

  it('emits a standalone Escape via flushEscape after timeout', () => {
    const p = new KeyParser();
    expect(p.push('\x1b')).toEqual([]);
    expect(p.hasPendingEscape()).toBe(true);
    const ev = p.flushEscape();
    expect(ev[0]).toMatchObject({ type: 'key', key: { name: 'escape' } });
    expect(p.hasPendingEscape()).toBe(false);
  });

  it('parses SGR mouse wheel events and left clicks (including split chunks)', () => {
    const p = new KeyParser();
    expect(p.push('\x1b[<64;10;5M')).toEqual([{ type: 'mouse', kind: 'wheelUp' }]);
    expect(p.push('\x1b[<65;10;5M')).toEqual([{ type: 'mouse', kind: 'wheelDown' }]);
    expect(p.push('\x1b[<64;10;5M\x1b[<65;10;5M')).toEqual([
      { type: 'mouse', kind: 'wheelUp' },
      { type: 'mouse', kind: 'wheelDown' },
    ]);
    expect(p.push('\x1b[<0;10;5M')).toEqual([{ type: 'click', col: 9, row: 4 }]);
    expect(p.push('\x1b[<0;10;5m')).toEqual([{ type: 'mouseup' }]);
    expect(p.push('\x1b[<32;12;6M')).toEqual([{ type: 'drag', col: 11, row: 5 }]);
    expect(p.push('\x1b[<2;10;5M')).toEqual([]);
    expect(p.push('\x1b[<6')).toEqual([]);
    expect(p.push('4;1;1M')).toEqual([{ type: 'mouse', kind: 'wheelUp' }]);
  });

  it('handles bracketed paste as a single input chunk with newlines collapsed', () => {
    const p = new KeyParser();
    expect(p.push('\x1b[200~hello')).toEqual([]);
    const ev = p.push(' world\nline2\x1b[201~');
    expect(ev).toEqual([{ type: 'key', key: { sequence: 'hello world line2' } }]);
    const ev2 = p.push('\x1b[200~600519\x1b[201~/rad');
    expect(ev2[0]).toEqual({ type: 'key', key: { sequence: '600519' } });
    expect(ev2[1]).toEqual({ type: 'key', key: { sequence: '/rad' } });
  });

  it('ignores unknown escape sequences without leaking printable fragments', () => {
    const p = new KeyParser();
    expect(p.push('\x1b[99~abc')).toEqual([{ type: 'key', key: { sequence: 'abc' } }]);
    expect(p.push('\x1bq')).toEqual([]);
  });
});

describe('openInDefaultBrowser validation', () => {
  it('rejects non-http(s) URLs', () => {
    expect(() => openInDefaultBrowser('file:///C:/Windows/System32/calc.exe')).toThrow();
    expect(() => openInDefaultBrowser('javascript:alert(1)')).toThrow();
  });

  it('builds the Windows start command with an explicit empty title (URL must not become the title)', () => {
    const spec = getBrowserOpenCommand('win32', 'https://pdf.dfcfw.com/pdf/H3_202611191831864270_1.pdf');
    expect(spec.command).toBe('cmd.exe');
    expect(spec.verbatim).toBe(true);
    expect(spec.args).toEqual([
      '/c',
      'start',
      '""',
      '"https://pdf.dfcfw.com/pdf/H3_202611191831864270_1.pdf"',
    ]);
    // keep query-string ampersands inside the quoted URL
    const withQuery = getBrowserOpenCommand('win32', 'https://example.com/a?b=1&c=2');
    expect(withQuery.args[3]).toBe('"https://example.com/a?b=1&c=2"');
  });

  it('uses open / xdg-open on macOS and Linux', () => {
    expect(getBrowserOpenCommand('darwin', 'https://example.com/a?b=1&c=2')).toEqual({
      command: 'open',
      args: ['https://example.com/a?b=1&c=2'],
      verbatim: false,
    });
    expect(getBrowserOpenCommand('linux', 'https://example.com/')).toEqual({
      command: 'xdg-open',
      args: ['https://example.com/'],
      verbatim: false,
    });
  });
});
