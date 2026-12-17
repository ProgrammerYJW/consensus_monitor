/** Full-screen terminal driver: alternate screen + row-level differential refresh. */

export const ALT_SCREEN_ON = '\x1b[?1049h';
export const ALT_SCREEN_OFF = '\x1b[?1049l';
export const CURSOR_HIDE = '\x1b[?25l';
export const CURSOR_SHOW = '\x1b[?25h';
export const WRAP_OFF = '\x1b[?7l';
export const WRAP_ON = '\x1b[?7h';
export const SYNC_BEGIN = '\x1b[?2026h';
export const SYNC_END = '\x1b[?2026l';
// 1002 = button-event tracking (reports drag motion while a button is held);
// 1006 = SGR extended mouse coordinates.
export const MOUSE_ON = '\x1b[?1002h\x1b[?1006h';
export const MOUSE_OFF = '\x1b[?1006l\x1b[?1002l\x1b[?1000l';
export const PASTE_ON = '\x1b[?2004h';
export const PASTE_OFF = '\x1b[?2004l';

export interface ScreenTarget {
  write(chunk: string): unknown;
}

export class TerminalScreen {
  private prev: string[] = [];
  private prevHeight = 0;
  private cursorVisible = false;

  constructor(private readonly out: ScreenTarget) {}

  enter(): void {
    this.out.write(ALT_SCREEN_ON + CURSOR_HIDE + WRAP_OFF + PASTE_ON + MOUSE_ON + '\x1b[2J\x1b[H');
    this.prev = [];
    this.prevHeight = 0;
  }

  leave(): void {
    this.out.write(RESET_ALL + MOUSE_OFF + PASTE_OFF + CURSOR_SHOW + WRAP_ON + ALT_SCREEN_OFF);
  }

  invalidate(): void {
    this.prev = [];
    this.prevHeight = 0;
  }

  /**
   * Draw a full frame. `lines` must have exactly `height` entries; each entry
   * should be padded to `width` display cells so old content is fully erased.
   * Only rows whose content changed are rewritten (differential rendering).
   */
  draw(lines: string[], cursor?: { row: number; col: number } | null): void {
    const chunks: string[] = [SYNC_BEGIN];
    const fullRedraw = this.prevHeight !== lines.length || this.prev.length === 0;
    if (fullRedraw) chunks.push('\x1b[2J');
    for (let i = 0; i < lines.length; i++) {
      if (!fullRedraw && this.prev[i] === lines[i]) continue;
      chunks.push(`\x1b[${i + 1};1H${lines[i]}\x1b[0m`);
    }
    if (cursor) {
      chunks.push(CURSOR_SHOW + `\x1b[${cursor.row + 1};${cursor.col + 1}H`);
      this.cursorVisible = true;
    } else if (this.cursorVisible) {
      chunks.push(CURSOR_HIDE);
      this.cursorVisible = false;
    }
    chunks.push(SYNC_END);
    this.out.write(chunks.join(''));
    this.prev = lines.slice();
    this.prevHeight = lines.length;
  }
}

const RESET_ALL = '\x1b[0m';
