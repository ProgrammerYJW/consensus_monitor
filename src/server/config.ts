import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { AppConfig } from '../shared/types.js';

export const DATA_DIR = path.resolve(process.env.CMON_DATA_DIR || path.join(process.cwd(), 'data'));
export const CONFIG_PATH = path.join(DATA_DIR, 'config.yaml');
export const DB_PATH = path.join(DATA_DIR, 'consensus.db');

export const DEFAULT_CONFIG: AppConfig = {
  server: {
    host: '127.0.0.1',
    port: 18688,
  },
  schedule: {
    enabled: true,
    weekdaysOnly: true,
    slots: ['10:00', '15:00', '18:00'],
    catchupOnStartup: true,
  },
  filters: {
    minAnalystCount: 3,
    minDeltaPct: 0.02,
  },
  markets: {
    cn: {
      enabled: true,
      enableReports: true,
    },
    hk: {
      enabled: true,
      fullScan: false,
      concurrency: 3,
    },
    us: {
      enabled: false,
      verified: false,
      source: 'yahoo',
      proxy: '',
      finnhubKey: '',
      consecutiveFailDays: 0,
      lastFailDate: null,
      lastVerifiedAt: null,
    },
  },
  webhook: {
    enabled: false,
    provider: 'feishu',
    url: '',
    telegramChatId: '',
    onlyWatchlist: false,
  },
  ui: {
    theme: 'light',
    colorScheme: 'cn',
  },
};

function deepMerge<T extends Record<string, unknown>>(base: T, patch: Record<string, unknown>): T {
  const result: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (
      v !== null &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      result[k] !== null &&
      typeof result[k] === 'object' &&
      !Array.isArray(result[k])
    ) {
      result[k] = deepMerge(result[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      result[k] = v;
    }
  }
  return result as T;
}

export function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadConfig(): AppConfig {
  ensureDataDir();
  if (!fs.existsSync(CONFIG_PATH)) {
    saveConfig(DEFAULT_CONFIG);
    return structuredClone(DEFAULT_CONFIG);
  }
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = YAML.parse(raw) || {};
    return deepMerge(structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>, parsed) as unknown as AppConfig;
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function saveConfig(config: AppConfig): AppConfig {
  ensureDataDir();
  const merged = deepMerge(
    structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>,
    config as unknown as Record<string, unknown>
  ) as unknown as AppConfig;
  fs.writeFileSync(CONFIG_PATH, YAML.stringify(merged), 'utf8');
  return merged;
}

export function updateConfig(patch: Record<string, unknown>): AppConfig {
  const current = loadConfig();
  const updated = deepMerge(current as unknown as Record<string, unknown>, patch) as unknown as AppConfig;
  return saveConfig(updated);
}
