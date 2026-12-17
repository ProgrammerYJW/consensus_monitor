import { spawn } from 'node:child_process';

export interface BrowserOpenCommand {
  command: string;
  args: string[];
  /** pass through to spawn(): Windows needs the raw command line */
  verbatim: boolean;
}

/**
 * Build the platform command used to open a URL in the default browser.
 * On Windows, `start` treats the FIRST quoted argument as the window title, so
 * an explicit empty title `""` is mandatory: `cmd.exe /c start "" "https://..."`.
 * Without the empty-title quotes, `start "https://..."` treats the URL as a
 * window title and opens a blank console window instead of the browser.
 */
export function getBrowserOpenCommand(platform: NodeJS.Platform, url: string): BrowserOpenCommand {
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(`不支持的链接：${url}`);
  }
  const safeUrl = url.replace(/"/g, '%22');
  if (platform === 'win32') {
    return {
      command: 'cmd.exe',
      args: ['/c', 'start', '""', `"${safeUrl}"`],
      verbatim: true,
    };
  }
  return {
    command: platform === 'darwin' ? 'open' : 'xdg-open',
    args: [safeUrl],
    verbatim: false,
  };
}

/** Open an http(s) URL in the system default browser (best-effort, non-blocking). */
export function openInDefaultBrowser(url: string): void {
  const spec = getBrowserOpenCommand(process.platform, url);
  const child = spawn(spec.command, spec.args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: spec.verbatim,
  });
  child.on('error', () => {});
  child.unref();
}
