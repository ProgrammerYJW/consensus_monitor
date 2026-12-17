import {
  COMMANDS,
  describeFlag,
  formatFlagValues,
  getCommand,
  getFlag,
  type CommandDef,
  type FlagDef,
} from './registry.js';
import { canonicalEnum, tokenize } from './parse.js';
import type { Tone } from '../render/theme.js';

export interface InputHint {
  text: string;
  tone: Tone;
}

const DEFAULT_HINT: InputHint = {
  text: '输入 / 唤起命令；示例：/radar · /stock 600519 · /watch · /help 查看全部命令',
  tone: 'muted',
};

function flagHint(flag: FlagDef): string {
  const parts = [`--${flag.name}：${flag.description}`];
  if (flag.values && flag.values.length > 0) {
    parts.push(`可选：${formatFlagValues(flag)}`);
  }
  if (flag.defaultValue) parts.push(`默认 ${flag.defaultValue}`);
  return parts.join(' · ');
}

/**
 * Live hint line shown under the input box:
 *  - default: command summary + usage
 *  - while typing a flag: that flag's Chinese annotation and options
 *  - while typing an enum value: value label / validation error
 *  - unknown command / flag: red error hint
 */
export function getInputHint(input: string): InputHint {
  const trimmed = input.trim();
  if (!trimmed) return DEFAULT_HINT;

  const trailingSpace = /\s$/.test(input);
  const tok = tokenize(trimmed);
  if (tok.error) return { text: tok.error, tone: 'warning' };
  const tokens = tok.tokens;
  if (tokens.length === 0) return DEFAULT_HINT;

  const rawName = tokens[0].replace(/^\//, '');
  const def = getCommand(rawName);
  if (!def) {
    const q = rawName.toLowerCase();
    if (q === '') return DEFAULT_HINT;
    const matches = COMMANDS.filter((c) => c.name.startsWith(q));
    if (matches.length > 0) {
      return {
        text: `继续输入命令名（匹配：${matches.map((c) => '/' + c.name).join(' ')}），Tab 可补全`,
        tone: 'dim',
      };
    }
    return { text: `未知命令：/${rawName}，输入 /help 查看全部命令`, tone: 'error' };
  }

  // Determine the token currently being edited
  const curIdx = trailingSpace ? tokens.length : tokens.length - 1;
  const current = curIdx >= 1 ? tokens[curIdx] ?? '' : '';
  const prev = curIdx >= 2 ? tokens[curIdx - 1] : undefined;

  // Editing a flag name: /radar --wi
  if (curIdx >= 1 && current.startsWith('--') && current !== '--' && !current.includes('=')) {
    const name = current.slice(2);
    const exact = getFlag(def, name);
    if (exact) return { text: flagHint(exact), tone: 'accent' };
    const matches = def.flags.filter((f) => f.name.startsWith(name));
    if (matches.length > 0) {
      return { text: `匹配选项：${matches.map((f) => '--' + f.name).join(' ')}（Tab 补全）`, tone: 'dim' };
    }
    return {
      text: `未知选项 --${name}；该命令可用选项：${def.flags.length ? def.flags.map((f) => '--' + f.name).join(' ') : '（无）'}`,
      tone: 'error',
    };
  }

  // Editing a flag value: /radar --window 7  or  /radar --window
  if (prev && prev.startsWith('--') && !prev.includes('=')) {
    const pflag = getFlag(def, prev.slice(2));
    if (pflag && pflag.type !== 'boolean') {
      if (current === '') return { text: flagHint(pflag), tone: 'accent' };
      if (pflag.type === 'enum' && pflag.values) {
        const canon = canonicalEnum(pflag, current);
        if (pflag.values.includes(canon)) {
          return {
            text: `--${pflag.name} = ${canon}：${pflag.valueDescriptions?.[canon] ?? ''}（可选：${pflag.values.join(' | ')}）`,
            tone: 'accent',
          };
        }
        return {
          text: `--${pflag.name} 的值 "${current}" 无效，可选：${pflag.values.map((v) => `${v}（${pflag.valueDescriptions?.[v] ?? v}）`).join(' / ')}`,
          tone: 'error',
        };
      }
      return { text: `--${pflag.name}：${pflag.description}`, tone: 'accent' };
    }
  }

  // /watch subcommand validation
  if (def.name === 'watch' && curIdx >= 1) {
    const sub = tokens[1] ?? '';
    const validSubs = ['list', 'add', 'rm'];
    if (!validSubs.includes(sub)) {
      if (curIdx === 1 && validSubs.some((s) => s.startsWith(sub))) {
        return { text: '子命令：list 查看关注池 · add 添加股票 · rm 删除记录（Tab 补全）', tone: 'dim' };
      }
      return { text: `未知子命令 "${sub}"，可用：list / add / rm`, tone: 'error' };
    }
  }

  return { text: `${def.summary} · 用法：${def.usage}`, tone: 'normal' };
}

export function getHelpSummaryLine(): string {
  return `${COMMANDS.length} 条命令可用；输入 /help 查看完整中文速查表`;
}
