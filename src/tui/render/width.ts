/**
 * Display-width helpers for terminal layout (CJK wide characters count as 2 cells).
 * Pure functions — heavily covered by tests/tui/layout.test.ts.
 */

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_RE, '');
}

export function charWidth(cp: number): number {
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  // combining marks
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  ) {
    return 0;
  }
  // zero width
  if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return 0;
  // CJK & East Asian wide / fullwidth ranges
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1f64f) ||
      (cp >= 0x1f900 && cp <= 0x1f9ff) ||
      (cp >= 0x1fa70 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

export function displayWidth(input: string): number {
  const plain = stripAnsi(input);
  let w = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    w += charWidth(cp);
  }
  return w;
}

/** Truncate plain text to fit maxWidth cells, appending ellipsis when needed. */
export function truncateToWidth(input: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (displayWidth(input) <= maxWidth) return input;
  if (maxWidth === 1) return '…';
  const budget = maxWidth - 1;
  let out = '';
  let w = 0;
  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 0;
    const cw = charWidth(cp);
    if (w + cw > budget) break;
    out += ch;
    w += cw;
  }
  return out + '…';
}

export function padToWidth(input: string, width: number, align: 'left' | 'right' | 'center' = 'left'): string {
  const w = displayWidth(input);
  if (w >= width) return input;
  const gap = width - w;
  if (align === 'right') return ' '.repeat(gap) + input;
  if (align === 'center') {
    const left = Math.floor(gap / 2);
    return ' '.repeat(left) + input + ' '.repeat(gap - left);
  }
  return input + ' '.repeat(gap);
}

/** Wrap plain text (may contain \n) into lines no wider than maxWidth cells. */
export function wrapText(text: string, maxWidth: number): string[] {
  const width = Math.max(1, maxWidth);
  const result: string[] = [];
  for (const rawLine of text.split('\n')) {
    if (rawLine === '') {
      result.push('');
      continue;
    }
    let line = '';
    let lineW = 0;
    for (const ch of rawLine) {
      const cp = ch.codePointAt(0) ?? 0;
      const cw = charWidth(cp);
      if (lineW + cw > width && line.length > 0) {
        result.push(line);
        line = '';
        lineW = 0;
      }
      if (cw > width && line.length === 0) {
        // extremely narrow terminal: hard cut
        continue;
      }
      line += ch;
      lineW += cw;
    }
    result.push(line);
  }
  return result;
}

/** Clip a string that may contain ANSI escapes to at most maxWidth display cells. */
export function clipAnsiToWidth(input: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (displayWidth(input) <= maxWidth) return input;
  let out = '';
  let w = 0;
  // Walk raw string, copying escape sequences verbatim and stopping visible text at the budget.
  for (let i = 0; i < input.length; ) {
    if (input[i] === '\x1b' && input[i + 1] === '[') {
      const m = /^\x1b\[[0-9;?]*[ -/]*[@-~]/.exec(input.slice(i));
      if (m) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    const cp = input.codePointAt(i);
    if (cp === undefined) break;
    const ch = String.fromCodePoint(cp);
    const cw = charWidth(cp);
    if (w + cw > maxWidth) break;
    out += ch;
    w += cw;
    i += ch.length;
  }
  return out + '\x1b[0m';
}

/**
 * Horizontal window for the single-line input editor so the cursor stays visible.
 * Returns the visible slice plus the cursor column within that slice.
 */
export function windowAroundCursor(
  text: string,
  cursor: number,
  maxWidth: number
): { text: string; cursorCol: number; hiddenLeft: boolean; hiddenRight: boolean } {
  const chars = Array.from(text);
  const max = Math.max(1, maxWidth);
  const total = displayWidth(text);
  if (total <= max) {
    return {
      text,
      cursorCol: displayWidth(chars.slice(0, cursor).join('')),
      hiddenLeft: false,
      hiddenRight: false,
    };
  }
  // Move start left until [start..cursor] fits in max-1 cells (leave room for cursor)
  let start = 0;
  let visible = total;
  // First advance start so suffix from start fits max
  let acc = 0;
  for (let i = 0; i < chars.length; i++) {
    const cw = charWidth(chars[i].codePointAt(0) ?? 0);
    if (acc + cw > max) {
      start = i;
      break;
    }
    acc += cw;
  }
  visible = displayWidth(chars.slice(start).join(''));
  // If cursor before start, shift window left to include cursor
  if (cursor < start) {
    start = cursor;
    while (start > 0 && displayWidth(chars.slice(start - 1).join('')) <= max - 1) {
      start--;
    }
    visible = displayWidth(chars.slice(start).join(''));
  }
  // If cursor at end and visible text fills max, cursor sits on last cell -> shrink by 1
  let cursorCol = displayWidth(chars.slice(start, cursor).join(''));
  if (cursorCol >= max) {
    if (start < cursor) {
      start++;
      cursorCol = displayWidth(chars.slice(start, cursor).join(''));
    }
    if (cursorCol >= max) cursorCol = max - 1;
  }
  const slice = chars.slice(start).join('');
  const applied = truncateToWidthFromRight(slice, max);
  return {
    text: applied.text,
    cursorCol: Math.min(cursorCol, applied.width),
    hiddenLeft: start > 0,
    hiddenRight: applied.truncated,
  };
}

function truncateToWidthFromRight(input: string, maxWidth: number): { text: string; width: number; truncated: boolean } {
  if (displayWidth(input) <= maxWidth) {
    return { text: input, width: displayWidth(input), truncated: false };
  }
  let out = '';
  let w = 0;
  for (const ch of input) {
    const cw = charWidth(ch.codePointAt(0) ?? 0);
    if (w + cw > maxWidth) break;
    out += ch;
    w += cw;
  }
  return { text: out, width: w, truncated: true };
}
