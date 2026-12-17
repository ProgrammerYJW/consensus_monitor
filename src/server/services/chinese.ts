/**
 * Traditional → Simplified Chinese conversion for HK announcement line items
 * (uses the pure-JS OpenCC data, no native dependency).
 */
import * as OpenCC from 'opencc-js';

let converter: ((text: string) => string) | null = null;

function getConverter(): (text: string) => string {
  if (!converter) {
    converter = OpenCC.Converter({ from: 'hk', to: 'cn' }) as (text: string) => string;
  }
  return converter as (text: string) => string;
}

/** Convert HK Traditional Chinese text to Simplified; non-Chinese text is returned as-is. */
export function toSimplified(text: string | null | undefined): string {
  if (!text) return text ?? '';
  if (!/[\u3400-\u9fff]/.test(text)) return text;
  try {
    return getConverter()(text);
  } catch {
    return text;
  }
}
