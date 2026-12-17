import { describe, expect, it } from 'vitest';
import {
  ENABLE_EXTENDED_FLAGS,
  ENABLE_MOUSE_INPUT,
  buildWindowsMouseModeScript,
  encodePowerShellCommand,
  getWindowsMouseModeCommand,
  withMouseMode,
} from '../../src/tui/windowsMouse.js';

describe('Windows console mouse mode', () => {
  it('adds mouse input + extended flags without clearing VT input', () => {
    // 520 (0x208) = ENABLE_WINDOW_INPUT | ENABLE_VIRTUAL_TERMINAL_INPUT, the mode
    // Node leaves behind after stdin.setRawMode(true) on Windows (measured).
    // 664 (0x298) is that mode after re-adding ENABLE_MOUSE_INPUT + ENABLE_EXTENDED_FLAGS.
    expect(withMouseMode(520)).toBe(664);
    expect(withMouseMode(520) & 0x200).toBe(0x200);
    expect(withMouseMode(0)).toBe(ENABLE_MOUSE_INPUT | ENABLE_EXTENDED_FLAGS);
    expect(ENABLE_MOUSE_INPUT).toBe(0x10);
    expect(ENABLE_EXTENDED_FLAGS).toBe(0x80);
  });

  it('builds a PowerShell command that opens CONIN$ and re-enables mouse reporting', () => {
    const spec = getWindowsMouseModeCommand('win32');
    expect(spec).not.toBeNull();
    expect(spec!.command).toBe('powershell.exe');
    expect(spec!.args).toContain('-NoProfile');
    expect(spec!.args).toContain('-NonInteractive');
    expect(spec!.args).toContain('-EncodedCommand');
    const encoded = spec!.args[spec!.args.indexOf('-EncodedCommand') + 1];
    expect(encoded).toBe(encodePowerShellCommand(buildWindowsMouseModeScript()));
    const script = Buffer.from(encoded, 'base64').toString('utf16le');
    expect(script).toContain('SetConsoleMode');
    expect(script).toContain('CONIN$');
    expect(script).toContain('0x10');
    expect(script).toContain('0x80');
  });

  it('is a no-op on non-Windows platforms', () => {
    expect(getWindowsMouseModeCommand('darwin')).toBeNull();
    expect(getWindowsMouseModeCommand('linux')).toBeNull();
  });
});
