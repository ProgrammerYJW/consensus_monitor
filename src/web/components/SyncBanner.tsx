import React from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle, Clock } from 'lucide-react';
import type { Market, SyncProgressEvent, SyncRunRecord } from '../../shared/types.js';

interface Props {
  progress: SyncProgressEvent;
  lastSync: SyncRunRecord | null;
  onSync: (markets?: Market[]) => void;
}

export const SyncBanner: React.FC<Props> = ({ progress, lastSync, onSync }) => {
  const isRunning = progress.running;

  return (
    <div className="mb-5 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {isRunning ? (
            <RefreshCw className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-400" />
          ) : lastSync?.status === 'failed' ? (
            <AlertTriangle className="h-4 w-4 text-amber-500" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          )}
          <div className="text-sm">
            {isRunning ? (
              <span className="font-medium text-blue-700 dark:text-blue-300">
                {progress.message} ({progress.percent}%)
              </span>
            ) : lastSync ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1 font-medium text-slate-900 dark:text-slate-100">
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                  上次同步：{new Date(lastSync.finishedAt || lastSync.startedAt).toLocaleString('zh-CN')}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  市场：
                  {lastSync.markets
                    .map((m) => (m === 'CN' ? 'A股' : m === 'HK' ? '港股' : m === 'US' ? '美股' : m))
                    .join(' / ')}{' '}
                  · 快照 {lastSync.recordsSaved} · 动态 {lastSync.eventsSaved} · 变动 {lastSync.changesFound}
                </span>
                {lastSync.status !== 'success' && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                    {lastSync.status === 'partial' ? '部分告警' : '上次失败'}
                  </span>
                )}
              </div>
            ) : (
              <span className="text-slate-600 dark:text-slate-300">
                尚未执行首次采集，点击右侧「立即同步」开始拉取 A 股全市场与港股核心池数据
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onSync(['CN'])}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            仅同步 A 股
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onSync(['HK'])}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            仅同步港股
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onSync()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRunning ? 'animate-spin' : ''}`} />
            {isRunning ? '同步中...' : '立即同步全部'}
          </button>
        </div>
      </div>

      {isRunning && (
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div
            className="h-full rounded-full bg-blue-600 transition-all duration-300"
            style={{ width: `${Math.max(4, progress.percent)}%` }}
          />
        </div>
      )}
    </div>
  );
};
