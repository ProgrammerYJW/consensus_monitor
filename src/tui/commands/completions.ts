import { COMMANDS, describeFlag, getCommand, getFlag, type CommandDef } from './registry.js';
import { tokenize } from './parse.js';

export interface CompletionItem {
  label: string;
  insertText: string;
  description: string;
  /** 'hint' items are non-insertable argument prompts shown before flags. */
  kind: 'command' | 'flag' | 'enum' | 'value' | 'hint';
}

interface Ctx {
  tokensBefore: string[];
  current: string;
  command?: CommandDef;
}

function buildContext(input: string, cursor: number): Ctx | null {
  const before = input.slice(0, Math.max(0, Math.min(cursor, input.length)));
  const m = before.match(/(\S*)$/);
  const current = m ? m[1] : '';
  const beforeText = before.slice(0, before.length - current.length);
  const trimmed = beforeText.trim();
  if (!trimmed) {
    return { tokensBefore: [], current };
  }
  const tok = tokenize(trimmed);
  if (tok.error) return null;
  return {
    tokensBefore: tok.tokens,
    current,
    command: tok.tokens[0] ? getCommand(tok.tokens[0]) : undefined,
  };
}

/** Count how many positional arguments were already supplied. */
function countPositionals(tokensBefore: string[], def: CommandDef): number {
  let pos = 0;
  for (let i = 1; i < tokensBefore.length; i++) {
    const t = tokensBefore[i];
    if (t === '--') {
      pos += tokensBefore.length - i - 1;
      break;
    }
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      if (eq >= 0) continue;
      const name = t.slice(2);
      const flag = getFlag(def, name);
      if (flag && flag.type !== 'boolean') {
        i++; // skip its value token
      }
      continue;
    }
    pos++;
  }
  return pos;
}

export function getCompletions(input: string, cursor: number = input.length): CompletionItem[] {
  const ctx = buildContext(input, cursor);
  if (!ctx) return [];
  const { tokensBefore, current } = ctx;

  // 1) Command name completion (only when the line starts with '/')
  if (tokensBefore.length === 0) {
    if (!current.startsWith('/')) return [];
    const q = current.slice(1).toLowerCase();
    return COMMANDS.filter((c) => c.name.startsWith(q)).map((c) => ({
      label: `/${c.name}`,
      insertText: `/${c.name} `,
      description: c.summary,
      kind: 'command' as const,
    }));
  }

  const def = ctx.command;
  if (!def) return [];
  if (current.startsWith('"') || current.startsWith("'")) return [];

  // 2) Flag name completion (a single leading `-` also triggers the flag list)
  if (/^-{1,2}[A-Za-z0-9-]*$/.test(current) && !current.includes('=')) {
    const q = current.replace(/^-+/, '').toLowerCase();
    return def.flags
      .filter((f) => f.name.startsWith(q))
      .map((f) => ({
        label: `--${f.name}`,
        insertText: `--${f.name}${f.type === 'boolean' ? ' ' : ' '}`,
        description: describeFlag(f),
        kind: 'flag' as const,
      }));
  }

  // 3) Enum value completion when the previous token is a flag awaiting a value
  const last = tokensBefore[tokensBefore.length - 1];
  if (last && last.startsWith('--') && !last.includes('=')) {
    const flag = getFlag(def, last.slice(2));
    if (flag && flag.type === 'enum' && flag.values) {
      const q = current.toLowerCase();
      return flag.values
        .filter((v) => v.toLowerCase().startsWith(q))
        .map((v) => ({
          label: v,
          insertText: `${v} `,
          description: flag.valueDescriptions?.[v] ?? '',
          kind: 'enum' as const,
        }));
    }
    if (flag && flag.type !== 'boolean') {
      // Free-form string / number value — nothing to suggest
      return [];
    }
  }

  const posIdx = countPositionals(tokensBefore, def);
  // 3.5) After a bare command plus space, still offer flags / positional suggestions
  //      (e.g. /radar → --window). Once arguments/options have already been supplied
  //      and all required positionals are satisfied, a trailing space no longer
  //      re-opens the popup; typing `-` / `--` brings flag suggestions back.
  const missingRequiredPositional = (def.positionals ?? []).some(
    (p, idx) => p.required && posIdx <= idx
  );
  if (current === '' && tokensBefore.length > 1 && !missingRequiredPositional) return [];

  // 4) Positional value suggestions
  if (def.name === 'help' && posIdx === 0) {
    const q = current.replace(/^\//, '').toLowerCase();
    return COMMANDS.filter((c) => c.name.startsWith(q)).map((c) => ({
      label: c.name,
      insertText: `${c.name} `,
      description: c.summary,
      kind: 'value' as const,
    }));
  }
  const posDef = def.positionals?.[posIdx] ?? (def.positionals?.[def.positionals.length - 1]?.variadic ? def.positionals[def.positionals.length - 1] : undefined);
  if (posDef?.suggestions?.length) {
    const q = current.toLowerCase();
    const items = posDef.suggestions.filter((s) => s.value.toLowerCase().startsWith(q));
    if (items.length > 0) {
      return items.map((s) => ({
        label: s.value,
        insertText: `${s.value} `,
        description: s.description,
        kind: 'value' as const,
      }));
    }
  }

  // 4.5) A required positional without suggestions (e.g. /stock <股票代码或证券简称>,
  //      /financial <股票代码或证券简称>, /search <关键词>) is still missing: prompt for it
  //      instead of jumping straight to --flags, which misleads users into skipping it.
  if (current === '' && posIdx === 0 && posDef?.required && !posDef.suggestions?.length) {
    return [
      {
        label: posDef.name,
        insertText: '',
        description: posDef.description,
        kind: 'hint' as const,
      },
    ];
  }

  // 5) With an empty current token, offer the command's flags for discovery
  if (current === '' && def.flags.length > 0) {
    return def.flags.map((f) => ({
      label: `--${f.name}`,
      insertText: `--${f.name} `,
      description: describeFlag(f),
      kind: 'flag' as const,
    }));
  }

  return [];
}
