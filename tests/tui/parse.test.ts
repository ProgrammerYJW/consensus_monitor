import { describe, expect, it } from 'vitest';
import { parseCommandLine, tokenize } from '../../src/tui/commands/parse.js';
import { getCompletions } from '../../src/tui/commands/completions.js';
import { getInputHint } from '../../src/tui/commands/hint.js';
import { COMMANDS, getCommand } from '../../src/tui/commands/registry.js';
import { displayWidth, truncateToWidth, wrapText, windowAroundCursor } from '../../src/tui/render/width.js';

describe('TUI command line parsing', () => {
  it('parses flags, inline values, enums (case-normalised) and positional args', () => {
    const res = parseCommandLine('/radar --window 7 --market cn --scope watchlist --min-delta 3.5');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.def.name).toBe('radar');
    expect(res.value.flags).toMatchObject({
      window: '7',
      market: 'CN',
      scope: 'watchlist',
      'min-delta': '3.5',
    });
    expect(res.value.positionals).toEqual([]);

    const eq = parseCommandLine('stock 600519 --changes=3 --events=4');
    expect(eq.ok).toBe(true);
    if (eq.ok) {
      expect(eq.value.def.name).toBe('stock');
      expect(eq.value.positionals).toEqual(['600519']);
      expect(eq.value.flags).toMatchObject({ changes: '3', events: '4' });
    }
  });

  it('handles quotes, boolean flags and tokenization errors', () => {
    const tok = tokenize('search "贵州 茅台" --market CN');
    expect(tok.tokens).toEqual(['search', '贵州 茅台', '--market', 'CN']);
    const res = parseCommandLine('/radar --page');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.flags.page).toBe(true);

    const unclosed = parseCommandLine('/search "茅台');
    expect(unclosed.ok).toBe(false);
    if (!unclosed.ok) expect(unclosed.error).toContain('引号');
  });

  it('rejects unknown commands/flags and invalid enum/number/missing values', () => {
    const unknown = parseCommandLine('/rader');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toContain('未知命令');

    const badFlag = parseCommandLine('/radar --wibdow 7');
    expect(badFlag.ok).toBe(false);
    if (!badFlag.ok) expect(badFlag.error).toContain('未知选项 --wibdow');

    const badEnum = parseCommandLine('/radar --window 9');
    expect(badEnum.ok).toBe(false);
    if (!badEnum.ok) expect(badEnum.error).toContain('可选：1 / 7 / 30');

    const badNum = parseCommandLine('/radar --min-delta abc');
    expect(badNum.ok).toBe(false);
    if (!badNum.ok) expect(badNum.error).toContain('需要数字');

    const missingVal = parseCommandLine('/radar --window');
    expect(missingVal.ok).toBe(false);
    if (!missingVal.ok) expect(missingVal.error).toContain('缺少取值');

    const missingPos = parseCommandLine('/stock');
    expect(missingPos.ok).toBe(false);
    if (!missingPos.ok) expect(missingPos.error).toContain('缺少必填参数');
  });
});

describe('TUI completions with Chinese annotations', () => {
  it('suggests commands with Chinese summaries after typing /', () => {
    const items = getCompletions('/r', 2);
    expect(items.map((i) => i.label)).toEqual(['/radar']);
    expect(items[0].description).toContain('一致预期异动榜');
    const all = getCompletions('/', 1);
    expect(all.length).toBe(COMMANDS.length);
    expect(all.every((i) => i.description.length > 0)).toBe(true);
  });

  it('suggests flags, enum values and positional subcommands', () => {
    const flags = getCompletions('/radar --wi', 11);
    expect(flags[0].label).toBe('--window');
    expect(flags[0].description).toContain('观察窗口');

    const afterCmd = getCompletions('/radar ', 7);
    expect(afterCmd.some((i) => i.label === '--window')).toBe(true);
    // A single leading dash also brings up the flag list.
    const afterSingleDash = getCompletions('/radar -', 8);
    expect(afterSingleDash.some((i) => i.label === '--window')).toBe(true);
    const afterDashPrefix = getCompletions('/radar -w', 9);
    expect(afterDashPrefix.some((i) => i.label === '--window')).toBe(true);
    const afterFlagPrefix = getCompletions('/radar --w', 10);
    expect(afterFlagPrefix.some((i) => i.label === '--window')).toBe(true);

    const enums = getCompletions('/radar --window ', 16);
    expect(enums.map((i) => i.label)).toEqual(['1', '7', '30']);
    expect(enums.find((i) => i.label === '7')?.description).toContain('近 7 日');
    const enumFiltered = getCompletions('/radar --window 3', 17);
    expect(enumFiltered.map((i) => i.label)).toEqual(['30']);

    const watchSubs = getCompletions('/watch ', 7);
    expect(watchSubs.map((i) => i.label)).toEqual(['list', 'add', 'rm']);
    expect(watchSubs[1].description).toContain('添加');

    const helpCmds = getCompletions('/help st', 8);
    expect(helpCmds.map((i) => i.label)).toEqual(['stock']);
    expect(helpCmds[0].description).toContain('个股档案');
  });

  it('prompts for missing required stock arguments instead of showing flags first', () => {
    const stockArg = getCompletions('/stock ', 7);
    expect(stockArg).toHaveLength(1);
    expect(stockArg[0].kind).toBe('hint');
    expect(stockArg[0].label).toBe('<股票代码或证券简称>');
    expect(stockArg[0].description).toContain('股票代码');
    expect(stockArg[0].description).not.toContain('简称必须完整');

    const finArg = getCompletions('/financial ', 11);
    expect(finArg).toHaveLength(1);
    expect(finArg[0].kind).toBe('hint');
    expect(finArg[0].label).toBe('<股票代码或证券简称>');
    expect(finArg.some((i) => i.label === '--statement')).toBe(false);

    const searchArg = getCompletions('/search ', 8);
    expect(searchArg).toHaveLength(1);
    expect(searchArg[0].label).toBe('<关键词>');
    expect(searchArg[0].kind).toBe('hint');

    // Once the positional is supplied, a trailing space stays quiet; typing `-` / `--`
    // brings the command's flags back.
    expect(getCompletions('/stock 600519 ', 14)).toHaveLength(0);
    const stockFlags = getCompletions('/stock 600519 --c', 17);
    expect(stockFlags.some((i) => i.label === '--changes')).toBe(true);
    expect(getCompletions('/financial 600519 ', 18)).toHaveLength(0);
    const finFlags = getCompletions('/financial 600519 --s', 21);
    expect(finFlags.some((i) => i.label === '--statement')).toBe(true);
    const completed = '/radar --window 7 ';
    expect(getCompletions(completed, completed.length)).toHaveLength(0);
  });
});

describe('TUI live Chinese hint line', () => {
  it('shows default hint, command summary, flag annotation and enum validation error', () => {
    expect(getInputHint('').text).toContain('/ 唤起命令');
    expect(getInputHint('/radar').text).toContain('一致预期异动榜');
    expect(getInputHint('/radar --win').text).toContain('匹配选项');
    const win = getInputHint('/radar --window ');
    expect(win.text).toContain('--window');
    expect(win.text).toContain('1=今日');
    const okEnum = getInputHint('/radar --window 7');
    expect(okEnum.text).toContain('近 7 日');
    const badEnum = getInputHint('/radar --window 9');
    expect(badEnum.tone).toBe('error');
    expect(badEnum.text).toContain('无效');
    const unknown = getInputHint('/rader');
    expect(unknown.tone).toBe('error');
    const unknownFlag = getInputHint('/radar --foo');
    expect(unknownFlag.tone).toBe('error');
    expect(unknownFlag.text).toContain('未知选项');
    expect(getInputHint('/watch blah').tone).toBe('error');
  });
});

describe('Display width (CJK aware)', () => {
  it('measures, truncates and wraps mixed Chinese/ASCII text', () => {
    expect(displayWidth('贵州茅台')).toBe(8);
    expect(displayWidth('600519')).toBe(6);
    expect(displayWidth('一致预期EPS')).toBe(11);
    expect(truncateToWidth('贵州茅台股份有限公司', 10)).toBe('贵州茅台…');
    expect(displayWidth(truncateToWidth('贵州茅台股份有限公司', 10))).toBeLessThanOrEqual(10);
    const wrapped = wrapText('一致预期异动榜按一致预期EPS变动幅度排序', 12);
    expect(wrapped.length).toBeGreaterThan(1);
    for (const line of wrapped) expect(displayWidth(line)).toBeLessThanOrEqual(12);
    const win = windowAroundCursor('/radar --search 贵州茅台', 22, 12);
    expect(win.cursorCol).toBeLessThanOrEqual(12);
    expect(displayWidth(win.text)).toBeLessThanOrEqual(12);
  });
});
