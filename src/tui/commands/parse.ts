import { COMMANDS, getCommand, type CommandDef, type FlagDef } from './registry.js';

export interface ParsedCommand {
  def: CommandDef;
  flags: Record<string, string | boolean>;
  positionals: string[];
}

export type ParseResult = { ok: true; value: ParsedCommand } | { ok: false; error: string };

export interface TokenizeResult {
  tokens: string[];
  error?: string;
}

/** Split an input line on whitespace, honouring single/double quotes. */
export function tokenize(input: string): TokenizeResult {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let hasContent = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasContent = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0 || hasContent) {
        tokens.push(cur);
        cur = '';
        hasContent = false;
      }
      continue;
    }
    cur += ch;
    hasContent = true;
  }
  if (quote) {
    return { tokens, error: '引号未闭合，请检查命令中的引号配对' };
  }
  if (cur.length > 0 || hasContent) tokens.push(cur);
  return { tokens };
}

export function parseCommandLine(input: string): ParseResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: '请输入命令（输入 / 或 /help 查看全部命令）' };
  }

  const tok = tokenize(trimmed);
  if (tok.error) return { ok: false, error: tok.error };
  const tokens = tok.tokens;
  if (tokens.length === 0) {
    return { ok: false, error: '请输入命令（输入 / 或 /help 查看全部命令）' };
  }

  const rawName = tokens[0].replace(/^\//, '').toLowerCase();
  if (!rawName) {
    return { ok: false, error: '请输入命令名，例如 /radar、/stock 600519' };
  }
  const def = getCommand(rawName);
  if (!def) {
    const suggestions = suggestCommandNames(rawName);
    const hint = suggestions.length > 0 ? `，你是不是想输入：${suggestions.map((s) => '/' + s).join('、')}` : '，输入 /help 查看全部命令';
    return { ok: false, error: `未知命令：/${rawName}${hint}` };
  }

  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  let endOfFlags = false;

  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (!endOfFlags && t === '--') {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && t.startsWith('--') && t.length > 2) {
      const eq = t.indexOf('=');
      const name = eq >= 0 ? t.slice(2, eq) : t.slice(2);
      const inlineVal = eq >= 0 ? t.slice(eq + 1) : undefined;
      const flag = def.flags.find((f) => f.name === name);
      if (!flag) {
        return {
          ok: false,
          error: `未知选项 --${name}（/help ${def.name} 可查看该命令的可用选项${def.flags.length ? '：' + def.flags.map((f) => '--' + f.name).join(' ') : ''}）`,
        };
      }
      if (flag.type === 'boolean') {
        if (inlineVal !== undefined) {
          if (inlineVal === 'true' || inlineVal === '1') flags[name] = true;
          else if (inlineVal === 'false' || inlineVal === '0') flags[name] = false;
          else return { ok: false, error: `选项 --${name} 是开关型参数，不接受值 "${inlineVal}"` };
        } else {
          flags[name] = true;
        }
        continue;
      }
      let value: string;
      if (inlineVal !== undefined) {
        value = inlineVal;
      } else {
        const next = tokens[i + 1];
        if (next === undefined || next.startsWith('--')) {
          return { ok: false, error: `选项 --${name} 缺少取值（${flag.description}）` };
        }
        value = next;
        i++;
      }
      const validated = validateFlagValue(flag, value);
      if (!validated.ok) return validated;
      flags[name] = flag.type === 'enum' ? canonicalEnum(flag, value) : value;
      continue;
    }
    positionals.push(t);
  }

  // Validate required positionals
  const posDefs = def.positionals ?? [];
  let requiredCount = 0;
  let hasVariadic = false;
  for (const p of posDefs) {
    if (p.required) {
      requiredCount++;
      if (p.variadic) hasVariadic = true;
    }
  }
  if (requiredCount > 0) {
    const missing = !hasVariadic && positionals.length < requiredCount;
    const missingVariadic = hasVariadic && positionals.length < requiredCount;
    if (missing || missingVariadic) {
      const needed = posDefs.filter((p) => p.required).map((p) => p.name).join(' ');
      return { ok: false, error: `缺少必填参数 ${needed}（用法：${def.usage}）` };
    }
  }

  return { ok: true, value: { def, flags, positionals } };
}

function validateFlagValue(flag: FlagDef, value: string): { ok: true } | { ok: false; error: string } {
  if (flag.type === 'enum') {
    const values = flag.values ?? [];
    const matched = values.find((v) => v === value) ?? values.find((v) => v.toLowerCase() === value.toLowerCase());
    if (!matched) {
      return {
        ok: false,
        error: `选项 --${flag.name} 的值 "${value}" 无效，可选：${values.join(' / ')}`,
      };
    }
  }
  if (flag.type === 'number') {
    if (!/^-?\d+(\.\d+)?$/.test(value.trim()) || !Number.isFinite(Number(value))) {
      return { ok: false, error: `选项 --${flag.name} 需要数字，收到 "${value}"` };
    }
  }
  return { ok: true };
}

/** Case-insensitive enum normalisation helper used by handlers. */
export function canonicalEnum(flag: FlagDef | undefined, value: string): string {
  if (!flag?.values) return value;
  return flag.values.find((v) => v === value) ?? flag.values.find((v) => v.toLowerCase() === value.toLowerCase()) ?? value;
}

function suggestCommandNames(prefix: string): string[] {
  const q = prefix.toLowerCase();
  return COMMANDS.map((c) => c.name)
    .filter((n) => n.startsWith(q) || editDistanceAtMost(n, q, 2))
    .slice(0, 3);
}

function editDistanceAtMost(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return dp[a.length][b.length] <= max;
}
