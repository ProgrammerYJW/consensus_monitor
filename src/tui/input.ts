/**
 * Raw terminal input parser (replaces readline.emitKeypressEvents).
 *
 * Handles printable UTF-8 text (incl. Chinese IME chunks), control keys,
 * navigation/function escape sequences, bracketed paste and SGR mouse wheel
 * events. Splitting this into a pure-ish class makes it unit-testable without
 * a real TTY.
 */
import type { KeyInput } from './app.js';

export type InputEvent =
  | { type: 'key'; key: KeyInput }
  | { type: 'mouse'; kind: 'wheelUp' | 'wheelDown' }
  | { type: 'click'; col: number; row: number }
  | { type: 'drag'; col: number; row: number }
  | { type: 'mouseup' };

const SEQ_MAP: Record<string, KeyInput> = {
  '\x1b[A': { name: 'up', sequence: '\x1b[A' },
  '\x1b[B': { name: 'down', sequence: '\x1b[B' },
  '\x1b[C': { name: 'right', sequence: '\x1b[C' },
  '\x1b[D': { name: 'left', sequence: '\x1b[D' },
  '\x1bOA': { name: 'up', sequence: '\x1bOA' },
  '\x1bOB': { name: 'down', sequence: '\x1bOB' },
  '\x1bOC': { name: 'right', sequence: '\x1bOC' },
  '\x1bOD': { name: 'left', sequence: '\x1bOD' },
  '\x1b[1;2A': { name: 'up', sequence: '\x1b[1;2A', shift: true },
  '\x1b[1;2B': { name: 'down', sequence: '\x1b[1;2B', shift: true },
  '\x1b[1;2C': { name: 'right', sequence: '\x1b[1;2C', shift: true },
  '\x1b[1;2D': { name: 'left', sequence: '\x1b[1;2D', shift: true },
  '\x1b[1;5A': { name: 'up', sequence: '\x1b[1;5A', ctrl: true },
  '\x1b[1;5B': { name: 'down', sequence: '\x1b[1;5B', ctrl: true },
  '\x1b[H': { name: 'home', sequence: '\x1b[H' },
  '\x1b[F': { name: 'end', sequence: '\x1b[F' },
  '\x1bOH': { name: 'home', sequence: '\x1bOH' },
  '\x1bOF': { name: 'end', sequence: '\x1bOF' },
  '\x1b[1~': { name: 'home', sequence: '\x1b[1~' },
  '\x1b[4~': { name: 'end', sequence: '\x1b[4~' },
  '\x1b[7~': { name: 'home', sequence: '\x1b[7~' },
  '\x1b[8~': { name: 'end', sequence: '\x1b[8~' },
  '\x1b[5~': { name: 'pageup', sequence: '\x1b[5~' },
  '\x1b[6~': { name: 'pagedown', sequence: '\x1b[6~' },
  '\x1b[3~': { name: 'delete', sequence: '\x1b[3~' },
};

// Longest first so prefixes (e.g. \x1b[1;2A before \x1b[A) match correctly.
const SEQUENCES = Object.keys(SEQ_MAP).sort((a, b) => b.length - a.length);
const CTRL_LETTERS: Record<string, string> = {
  '\x01': 'a',
  '\x02': 'b',
  '\x03': 'c',
  '\x04': 'd',
  '\x05': 'e',
  '\x06': 'f',
  '\x07': 'g',
  '\x08': 'h', // treated as backspace below
  '\x0a': 'j',
  '\x0b': 'k',
  '\x0c': 'l',
  '\x0e': 'n',
  '\x0f': 'o',
  '\x10': 'p',
  '\x12': 'r',
  '\x13': 's',
  '\x14': 't',
  '\x15': 'u',
  '\x16': 'v',
  '\x17': 'w',
  '\x18': 'x',
  '\x19': 'y',
  '\x1a': 'z',
};

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const MOUSE_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/;

function mapSeqToKey(seq: string): KeyInput {
  return { ...SEQ_MAP[seq] };
}

function isCompleteSequence(buf: string, seq: string): boolean {
  return buf.startsWith(seq);
}

function couldBeLongerSequence(buf: string): boolean {
  return SEQUENCES.some((s) => s.startsWith(buf) && s.length > buf.length);
}

export class KeyParser {
  private buffer = '';

  /** Feed a chunk of decoded text, returns parsed events. */
  push(chunk: string): InputEvent[] {
    this.buffer += chunk;
    const events: InputEvent[] = [];

    while (this.buffer.length > 0) {
      const buf = this.buffer;

      // --- Bracketed paste ------------------------------------------------
      if (buf.startsWith(PASTE_START)) {
        const end = buf.indexOf(PASTE_END);
        if (end < 0) break; // wait for the rest of the paste
        const paste = buf.slice(PASTE_START.length, end);
        this.buffer = buf.slice(end + PASTE_END.length);
        const clean = paste.replace(/\r\n|\r|\n|\t/g, ' ');
        if (clean) events.push({ type: 'key', key: { sequence: clean } });
        continue;
      }
      if (PASTE_START.startsWith(buf)) break; // split marker
      if (buf.startsWith('\x1b[200') && PASTE_START.startsWith(buf)) break;

      // --- SGR mouse ------------------------------------------------------
      if (buf.startsWith('\x1b[<')) {
        const m = MOUSE_RE.exec(buf);
        if (!m) {
          // Maybe incomplete; wait for more unless it's clearly malformed
          if (buf.length < 32) break;
          this.buffer = buf.slice(1);
          continue;
        }
        this.buffer = buf.slice(m[0].length);
        const button = Number(m[1]);
        const final = m[4];
        const col = Number(m[2]) - 1;
        const row = Number(m[3]) - 1;
        if ((button & 64) === 64) {
          events.push({ type: 'mouse', kind: (button & 1) === 0 ? 'wheelUp' : 'wheelDown' });
        } else if (final === 'm') {
          // left button release
          events.push({ type: 'mouseup' });
        } else if ((button & 32) === 32 && (button & 3) === 0) {
          // motion event while left button is held -> drag
          events.push({ type: 'drag', col, row });
        } else if (final === 'M' && (button & 3) === 0 && (button & 32) === 0) {
          // left button press -> click at 0-based column / row
          events.push({ type: 'click', col, row });
        }
        continue;
      }
      if ('\x1b[<'.startsWith(buf)) break; // split mouse prefix

      // --- Escape sequences ----------------------------------------------
      if (buf[0] === '\x1b') {
        let matched = false;
        for (const seq of SEQUENCES) {
          if (isCompleteSequence(buf, seq)) {
            events.push({ type: 'key', key: mapSeqToKey(seq) });
            this.buffer = buf.slice(seq.length);
            matched = true;
            break;
          }
        }
        if (matched) continue;

        if (buf.length === 1) break; // lone ESC — wait for possible continuation

        if (couldBeLongerSequence(buf)) break; // incomplete known prefix

        // Alt+key or unknown CSI: consume CSI sequence up to final byte
        if (buf[1] === '[') {
          const final = buf.slice(2).search(/[@-~]/);
          if (final < 0) {
            if (buf.length < 24) break;
            this.buffer = buf.slice(1);
            continue;
          }
          this.buffer = buf.slice(2 + final + 1);
          continue;
        }
        // Alt + single char -> ignore
        this.buffer = buf.slice(2);
        continue;
      }

      // --- Control characters --------------------------------------------
      const ch = buf[0];
      const code = ch.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) {
        this.buffer = buf.slice(1);
        if (ch === '\r' || ch === '\n') {
          events.push({ type: 'key', key: { name: 'return', sequence: '\r' } });
        } else if (ch === '\t') {
          events.push({ type: 'key', key: { name: 'tab', sequence: '\t' } });
        } else if (ch === '\x7f' || ch === '\x08') {
          events.push({ type: 'key', key: { name: 'backspace', sequence: ch } });
        } else if (ch === '\x00') {
          // ignore
        } else if (CTRL_LETTERS[ch]) {
          events.push({ type: 'key', key: { name: CTRL_LETTERS[ch], sequence: ch, ctrl: true } });
        }
        continue;
      }

      // --- Printable text chunk ------------------------------------------
      let end = 1;
      while (end < buf.length) {
        const c = buf.charCodeAt(end);
        if (c < 0x20 || c === 0x7f) break;
        if (buf[end] === '\x1b') break;
        end++;
      }
      const text = buf.slice(0, end);
      this.buffer = buf.slice(end);
      const clean = text.replace(/[\x00-\x1f\x7f]/g, '');
      if (clean) events.push({ type: 'key', key: { sequence: clean } });
    }

    return events;
  }

  /** True when the only buffered content is a lone ESC waiting for timeout. */
  hasPendingEscape(): boolean {
    return this.buffer === '\x1b';
  }

  /** Emit a standalone Escape key (call after a short timeout in main.ts). */
  flushEscape(): InputEvent[] {
    if (this.buffer === '\x1b') {
      this.buffer = '';
      return [{ type: 'key', key: { name: 'escape', sequence: '\x1b' } }];
    }
    return [];
  }
}
