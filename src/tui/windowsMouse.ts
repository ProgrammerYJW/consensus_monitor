/**
 * Windows console mouse support for the TUI.
 *
 * Node's `stdin.setRawMode(true)` on Windows leaves the console input mode at
 * ENABLE_WINDOW_INPUT | ENABLE_VIRTUAL_TERMINAL_INPUT (0x208) and clears
 * ENABLE_MOUSE_INPUT. Classic conhost (a plain PowerShell window) then never
 * reports mouse input at all, so wheel scrolling dies while the keyboard
 * still works. Windows Terminal's ConPTY happens to pass SGR mouse reports
 * through, which is why the problem is console-host dependent.
 *
 * There is no Node API for the missing flag, so a short-lived PowerShell child
 * sharing our console opens CONIN$ and re-adds ENABLE_MOUSE_INPUT +
 * ENABLE_EXTENDED_FLAGS once raw mode is active. It adds no native dependency
 * and writes no files. The child MUST inherit our console (windowsHide:false):
 * CREATE_NO_WINDOW gives it a separate console, where the flag change has no
 * effect on us.
 */
import { spawnSync } from 'node:child_process';

export const ENABLE_MOUSE_INPUT = 0x0010;
export const ENABLE_EXTENDED_FLAGS = 0x0080;

/** Add the console input flags needed for mouse reporting. */
export function withMouseMode(mode: number): number {
  return (mode | ENABLE_MOUSE_INPUT | ENABLE_EXTENDED_FLAGS) >>> 0;
}

const CSHARP_HELPER = `using System;
using System.Runtime.InteropServices;
public static class CmonConsoleMouse {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool GetConsoleMode(IntPtr handle, out uint mode);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool SetConsoleMode(IntPtr handle, uint mode);
  public static int Enable() {
    IntPtr handle = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return 1;
    uint mode;
    if (!GetConsoleMode(handle, out mode)) return 2;
    return SetConsoleMode(handle, mode | 0x10 | 0x80) ? 0 : 3;
  }
}`;

/** PowerShell source that compiles and runs the tiny CONIN$ helper (ASCII only). */
export function buildWindowsMouseModeScript(): string {
  return `$code = @'\n${CSHARP_HELPER}\n'@\nAdd-Type -TypeDefinition $code\n$result = [CmonConsoleMouse]::Enable()\nexit $result\n`;
}

export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export interface ProcessCommand {
  command: string;
  args: string[];
}

/** Build the PowerShell invocation; null on platforms without a Windows console. */
export function getWindowsMouseModeCommand(platform: NodeJS.Platform = process.platform): ProcessCommand | null {
  if (platform !== 'win32') return null;
  return {
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(buildWindowsMouseModeScript())],
  };
}

/**
 * Re-enable console mouse reporting. Call AFTER stdin.setRawMode(true), because
 * raw mode is what clears the flag. Best-effort: returns false when the helper
 * cannot run (non-Windows, non-TTY, missing PowerShell, ...).
 */
export function enableWindowsConsoleMouse(): boolean {
  if (process.platform !== 'win32' || !process.stdin.isTTY) return false;
  // Git Bash / MSYS / Cygwin terminals are not Win32 consoles: mouse reports
  // already arrive as VT sequences, and spawning a console child could flash a
  // detached window. Leave them alone.
  if (process.env.MSYSTEM) return false;
  const spec = getWindowsMouseModeCommand();
  if (!spec) return false;
  try {
    const res = spawnSync(spec.command, spec.args, {
      stdio: 'ignore',
      timeout: 8000,
    });
    return !res.error && res.status === 0;
  } catch {
    return false;
  }
}
