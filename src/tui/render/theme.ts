/** ANSI styling helpers. 256-colour palette tuned for dark terminals (Pi / OpenCode style). */

export type Tone =
  | 'normal'
  | 'dim'
  | 'muted'
  | 'accent'
  | 'title'
  | 'success'
  | 'warning'
  | 'error'
  | 'up'
  | 'down'
  | 'badge'
  | 'selected'
  | 'link';

export type ColorScheme = 'cn' | 'us';

export const RESET = '\x1b[0m';

const SGR: Record<Exclude<Tone, 'up' | 'down' | 'selected' | 'link'>, string> = {
  normal: '',
  dim: '\x1b[38;5;240m',
  muted: '\x1b[38;5;245m',
  accent: '\x1b[1;38;5;111m',
  title: '\x1b[1;38;5;117m',
  success: '\x1b[38;5;114m',
  warning: '\x1b[38;5;179m',
  error: '\x1b[1;38;5;203m',
  badge: '\x1b[1;38;5;234;48;5;111m',
};

export function toneSgr(tone: Tone | undefined, colorScheme: ColorScheme = 'cn'): string {
  if (!tone || tone === 'normal') return '';
  if (tone === 'up') return colorScheme === 'cn' ? '\x1b[1;38;5;203m' : '\x1b[1;38;5;114m';
  if (tone === 'down') return colorScheme === 'cn' ? '\x1b[38;5;114m' : '\x1b[1;38;5;203m';
  if (tone === 'selected') return '\x1b[1;38;5;255;48;5;237m';
  if (tone === 'link') return '\x1b[4;38;5;111m';
  return SGR[tone];
}

export function paint(text: string, tone: Tone | undefined, colorScheme: ColorScheme = 'cn'): string {
  const sgr = toneSgr(tone, colorScheme);
  if (!sgr) return text;
  return `${sgr}${text}${RESET}`;
}

export function deltaTone(value: number | null | undefined): Tone {
  if (value == null || value === 0) return 'muted';
  return value > 0 ? 'up' : 'down';
}

/** Chrome colours (borders, bars, accents) */
export const BORDER_SGR = '\x1b[38;5;239m';
export const ACCENT_BORDER_SGR = '\x1b[38;5;61m';
export const BAR_SGR = '\x1b[38;5;250;48;5;236m';
export const BRAND_SGR = '\x1b[1;38;5;234;48;5;111m';
export const POPUP_TITLE_SGR = '\x1b[1;38;5;111m';
export const KEY_SGR = '\x1b[38;5;111m';
