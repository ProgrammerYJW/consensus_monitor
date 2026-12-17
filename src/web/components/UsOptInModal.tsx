import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert, X } from 'lucide-react';
import type { AppConfig } from '../../shared/types.js';
import { api } from '../api/client.js';

interface Props {
  open: boolean;
  initialConfig: AppConfig['markets']['us'];
  onClose: () => void;
  onSuccess: (updated: AppConfig) => void;
}

export const UsOptInModal: React.FC<Props> = ({ open, initialConfig, onClose, onSuccess }) => {
  const [source, setSource] = useState<'yahoo' | 'finnhub'>(initialConfig.source || 'yahoo');
  const [proxy, setProxy] = useState(initialConfig.proxy || '');
  const [finnhubKey, setFinnhubKey] = useState(initialConfig.finnhubKey || '');
  const [acknowledged, setAcknowledged] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; latencyMs: number } | null>(null);

  if (!open) return null;

  const canSubmit =
    acknowledged &&
    !testing &&
    (source === 'yahoo' || (source === 'finnhub' && finnhubKey.trim().length > 0));

  async function handleVerifyAndEnable() {
    setTesting(true);
    setResult(null);
    try {
      const res = await api.verifyUsSource({
        source,
        proxy: proxy.trim(),
        finnhubKey: finnhubKey.trim(),
        enableOnSuccess: true,
      });
      setResult({ ok: res.ok, message: res.message, latencyMs: res.latencyMs });
      if (res.ok) {
        onSuccess(res.config);
      }
    } catch (err) {
      setResult({
        ok: false,
        message: err instanceof Error ? err.message : '连通性探测失败',
        latencyMs: 0,
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-400">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                开启美股一致预期前的必要说明
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                需完成连通性自检后方可启用，避免日常采集报错
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <p className="font-medium">为什么美股模块默认关闭？</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4">
            <li>
              <strong>雅虎财经（推荐主源）</strong>：可获取完整前瞻 EPS 一致预期与目标价，但在中国大陆网络下无法直连（实测 HTTP 403），需本机开启代理并填写代理地址。
            </li>
            <li>
              <strong>Finnhub（备选）</strong>：大陆可直连但需自带免费 Key；注意 Finnhub 免费套餐通常仅开放行情与评级分布，前瞻 EPS 预测需要付费套餐。
            </li>
          </ul>
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
              选择数据源路径
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setSource('yahoo')}
                className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                  source === 'yahoo'
                    ? 'border-blue-500 bg-blue-50 text-blue-800 dark:bg-blue-950/50 dark:text-blue-200'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="font-semibold">Yahoo Finance（需代理）</div>
                <div className="mt-0.5 text-[11px] opacity-80">完整 EPS 预测 + 目标价</div>
              </button>
              <button
                type="button"
                onClick={() => setSource('finnhub')}
                className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                  source === 'finnhub'
                    ? 'border-blue-500 bg-blue-50 text-blue-800 dark:bg-blue-950/50 dark:text-blue-200'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="font-semibold">Finnhub（自带 Key）</div>
                <div className="mt-0.5 text-[11px] opacity-80">免代理 · 评级与行情降级</div>
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              本地 HTTP 代理地址（可选；已开 TUN 全局代理或海外网络可留空）
            </label>
            <input
              type="text"
              value={proxy}
              onChange={(e) => setProxy(e.target.value)}
              placeholder="例如：http://127.0.0.1:7890"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          {source === 'finnhub' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Finnhub API Key（必填，仅保存于本地 config.yaml）
              </label>
              <input
                type="password"
                value={finnhubKey}
                onChange={(e) => setFinnhubKey(e.target.value)}
                placeholder="输入你在 finnhub.io 申请的免费 Key"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          )}

          <label className="flex cursor-pointer items-start gap-2 pt-1 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
            />
            <span>
              我已了解美股接口的网络依赖与数据源限制，同意开启前立即执行连通性探测（若后续连续 3 天探测失败将自动降级关闭，不影响 A 股与港股）。
            </span>
          </label>
        </div>

        {result && (
          <div
            className={`mt-4 flex items-start gap-2 rounded-xl border p-3 text-xs ${
              result.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
                : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200'
            }`}
          >
            {result.ok ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <div>
              <div className="font-medium">
                {result.ok ? `探测通过 (${result.latencyMs}ms)` : '未检测到可用连接，保持关闭'}
              </div>
              <div className="mt-0.5 opacity-90">{result.message}</div>
            </div>
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={handleVerifyAndEnable}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {testing ? '正在探测连通性...' : '我已了解，探测并开启'}
          </button>
        </div>
      </div>
    </div>
  );
};
