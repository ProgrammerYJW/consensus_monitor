import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  CheckCircle2,
  Clock,
  Globe,
  Loader2,
  Save,
  Send,
  ShieldAlert,
  Stethoscope,
  XCircle,
} from 'lucide-react';
import type { AppConfig, SyncRunRecord } from '../../shared/types.js';
import { api } from '../api/client.js';

interface Props {
  config: AppConfig;
  onConfigUpdated: (next: AppConfig) => void;
  onOpenUsOptIn: () => void;
}

const WEBHOOK_URL_PLACEHOLDERS: Record<AppConfig['webhook']['provider'], string> = {
  feishu: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
  wecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
  dingtalk: 'https://oapi.dingtalk.com/robot/send?access_token=...',
  telegram: 'https://api.telegram.org/bot<TOKEN>/sendMessage',
  generic: 'https://your-server.example.com/webhook',
};

export const SettingsPage: React.FC<Props> = ({ config, onConfigUpdated, onOpenUsOptIn }) => {
  const [slotsText, setSlotsText] = useState(config.schedule.slots.join(', '));
  const [scheduleEnabled, setScheduleEnabled] = useState(config.schedule.enabled);
  const [weekdaysOnly, setWeekdaysOnly] = useState(config.schedule.weekdaysOnly);
  const [catchupOnStartup, setCatchupOnStartup] = useState(config.schedule.catchupOnStartup);

  const [cnReports, setCnReports] = useState(config.markets.cn.enableReports);
  const [hkConcurrency, setHkConcurrency] = useState(config.markets.hk.concurrency);
  const [minAnalysts, setMinAnalysts] = useState(config.filters.minAnalystCount);
  const [minDeltaPct, setMinDeltaPct] = useState(Number((config.filters.minDeltaPct * 100).toFixed(1)));

  const [webhookEnabled, setWebhookEnabled] = useState(config.webhook.enabled);
  const [webhookProvider, setWebhookProvider] = useState(config.webhook.provider);
  const [webhookUrl, setWebhookUrl] = useState(config.webhook.url);
  const [telegramChatId, setTelegramChatId] = useState(config.webhook.telegramChatId || '');
  const [webhookOnlyWatchlist, setWebhookOnlyWatchlist] = useState(config.webhook.onlyWatchlist);

  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [testingHook, setTestingHook] = useState(false);
  const [hookResult, setHookResult] = useState<{ ok: boolean; message: string } | null>(null);

  const [runs, setRuns] = useState<SyncRunRecord[]>([]);
  const [doctorLoading, setDoctorLoading] = useState(false);
  const [doctorChecks, setDoctorChecks] = useState<
    Array<{ name: string; market: string; status: 'ok' | 'disabled' | 'failed'; latencyMs: number; message: string }>
  >([]);

  useEffect(() => {
    void api.getSyncStatus().then((r) => setRuns(r.runs));
  }, []);

  async function handleSaveAll() {
    setSaving(true);
    setSaveMsg(null);
    try {
      const slots = slotsText
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter((s) => /^\d{1,2}:\d{2}$/.test(s));

      const res = await api.updateSettings({
        schedule: {
          enabled: scheduleEnabled,
          weekdaysOnly,
          slots: slots.length > 0 ? slots : ['10:00', '15:00', '18:00'],
          catchupOnStartup,
        },
        filters: {
          minAnalystCount: Math.max(0, Number(minAnalysts)),
          minDeltaPct: Math.max(0, Number(minDeltaPct) / 100),
        },
        markets: {
          cn: { enableReports: cnReports },
          hk: { concurrency: Math.min(5, Math.max(1, Number(hkConcurrency))) },
        },
        webhook: {
          enabled: webhookEnabled,
          provider: webhookProvider,
          url: webhookUrl.trim(),
          telegramChatId: telegramChatId.trim(),
          onlyWatchlist: webhookOnlyWatchlist,
        },
      });
      onConfigUpdated(res.config);
      setSaveMsg('设置已保存并立即生效（定时调度器已重载）');
    } catch (err) {
      setSaveMsg(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleDisableUs() {
    const res = await api.updateSettings({
      markets: { us: { enabled: false } },
    });
    onConfigUpdated(res.config);
  }

  async function handleTestWebhook() {
    setTestingHook(true);
    setHookResult(null);
    try {
      const res = await api.testWebhook({
        provider: webhookProvider,
        url: webhookUrl.trim(),
        telegramChatId: telegramChatId.trim(),
      });
      setHookResult({ ok: res.ok, message: res.message });
    } catch (err) {
      setHookResult({ ok: false, message: err instanceof Error ? err.message : '测试失败' });
    } finally {
      setTestingHook(false);
    }
  }

  async function handleRunDoctor() {
    setDoctorLoading(true);
    try {
      const res = await api.runDoctor();
      setDoctorChecks(res.checks);
    } finally {
      setDoctorLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white">设置</h1>
          <p className="text-xs text-slate-500">管理三市场数据源、10/15/18 点定时补采、Webhook 推送与网络自检</p>
        </div>
        <div className="flex items-center gap-3">
          {saveMsg && <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">{saveMsg}</span>}
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveAll}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? '保存中...' : '保存全部设置'}
          </button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Market & US Opt-in Card */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4 flex items-center gap-2 text-sm font-semibold">
            <Globe className="h-4 w-4 text-blue-600" />
            市场数据源配置
          </div>

          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between rounded-xl border border-slate-100 p-3 dark:border-slate-800">
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">A 股 · 东方财富数据中心</div>
                <div className="mt-0.5 text-slate-500">全市场约 2,380 家串行抓取（~2 秒）</div>
                <label className="mt-2 inline-flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={cnReports}
                    onChange={(e) => setCnReports(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  启用路线 A：同步东财公开个股研报流（Day 1 即有券商动态）
                </label>
              </div>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                已启用
              </span>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-slate-100 p-3 dark:border-slate-800">
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">港股 · etnet 经济通</div>
                <div className="mt-0.5 text-slate-500">按关注池抓取综合预测与逐券商更新日期</div>
                <div className="mt-2 flex items-center gap-2 text-slate-600 dark:text-slate-300">
                  <span>抓取并发数（1-5）：</span>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={hkConcurrency}
                    onChange={(e) => setHkConcurrency(Number(e.target.value))}
                    className="w-14 rounded border border-slate-200 px-2 py-0.5 text-center dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                已启用
              </span>
            </div>

            <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-3.5 dark:border-amber-900/50 dark:bg-amber-950/20">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                  <ShieldAlert className="h-4 w-4 text-amber-500" />
                  美股 · {config.markets.us.source === 'finnhub' ? 'Finnhub' : 'Yahoo Finance'}（可选开关）
                </div>
                {config.markets.us.enabled && config.markets.us.verified ? (
                  <button
                    type="button"
                    onClick={handleDisableUs}
                    className="rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-400"
                  >
                    关闭美股
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenUsOptIn}
                    className="rounded-lg bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    配置并开启
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {config.markets.us.enabled && config.markets.us.verified
                  ? `已通过连通探测（数据源：${config.markets.us.source} · 代理：${config.markets.us.proxy || '无'}）`
                  : '默认关闭。雅虎财经在大陆无法直连（403），需配置本地代理或 Finnhub Key 并通过健康检查。'}
              </p>
            </div>
          </div>
        </section>

        {/* Schedule & Filters Card */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4 flex items-center gap-2 text-sm font-semibold">
            <Clock className="h-4 w-4 text-blue-600" />
            定时刷新、开机补采与异动门槛
          </div>

          <div className="space-y-3.5 text-xs">
            <label className="flex cursor-pointer items-center justify-between">
              <span className="font-medium text-slate-700 dark:text-slate-200">开启内置定时调度</span>
              <input
                type="checkbox"
                checked={scheduleEnabled}
                onChange={(e) => setScheduleEnabled(e.target.checked)}
                className="h-4 w-4 rounded text-blue-600"
              />
            </label>

            <div>
              <label className="mb-1 block text-slate-500">每日同步时间点（24小时制，逗号分隔）</label>
              <input
                type="text"
                value={slotsText}
                onChange={(e) => setSlotsText(e.target.value)}
                placeholder="10:00, 15:00, 18:00"
                className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
              />
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={weekdaysOnly}
                onChange={(e) => setWeekdaysOnly(e.target.checked)}
                className="rounded text-blue-600"
              />
              仅在工作日（周一至周五）自动运行
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={catchupOnStartup}
                onChange={(e) => setCatchupOnStartup(e.target.checked)}
                className="rounded text-blue-600"
              />
              启动智能补采（若启动时当日最近一档未同步，自动补采一次）
            </label>

            <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
              <div className="mb-2 font-medium text-slate-700 dark:text-slate-200">
                全市场异动榜默认降噪阈值（关注池不受此限）
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-slate-500">最低覆盖机构数</label>
                  <input
                    type="number"
                    min={0}
                    value={minAnalysts}
                    onChange={(e) => setMinAnalysts(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-slate-500">最低 EPS 变动幅度 (%)</label>
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={minDeltaPct}
                    onChange={(e) => setMinDeltaPct(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Webhook Card */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Bell className="h-4 w-4 text-blue-600" />
              Webhook 异动推送（可选）
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={webhookEnabled}
                onChange={(e) => setWebhookEnabled(e.target.checked)}
                className="rounded text-blue-600"
              />
              启用推送
            </label>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block text-slate-500">平台类型</label>
              <select
                value={webhookProvider}
                onChange={(e) => setWebhookProvider(e.target.value as AppConfig['webhook']['provider'])}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="feishu">飞书机器人 Webhook</option>
                <option value="wecom">企业微信机器人 Webhook</option>
                <option value="dingtalk">钉钉机器人 Webhook</option>
                <option value="telegram">Telegram Bot API</option>
                <option value="generic">通用 JSON Webhook</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-slate-500">Webhook URL</label>
              <input
                type="text"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder={WEBHOOK_URL_PLACEHOLDERS[webhookProvider]}
                className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
              />
            </div>

            {webhookProvider === 'telegram' && (
              <div>
                <label className="mb-1 block text-slate-500">Telegram Chat ID</label>
                <input
                  type="text"
                  value={telegramChatId}
                  onChange={(e) => setTelegramChatId(e.target.value)}
                  placeholder="例如：123456789"
                  className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            )}

            <label className="flex cursor-pointer items-center gap-2 text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={webhookOnlyWatchlist}
                onChange={(e) => setWebhookOnlyWatchlist(e.target.checked)}
                className="rounded text-blue-600"
              />
              仅推送关注池相关异动与研报
            </label>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                disabled={testingHook || !webhookUrl.trim()}
                onClick={handleTestWebhook}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200"
              >
                {testingHook ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                发送测试消息
              </button>
              {hookResult && (
                <span className={hookResult.ok ? 'text-emerald-600' : 'text-rose-600'}>
                  {hookResult.message}
                </span>
              )}
            </div>
          </div>
        </section>

        {/* Network Doctor Card */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Stethoscope className="h-4 w-4 text-blue-600" />
              数据源连通性自检 (Doctor)
            </div>
            <button
              type="button"
              disabled={doctorLoading}
              onClick={handleRunDoctor}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900"
            >
              {doctorLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              立即自检
            </button>
          </div>

          {doctorChecks.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              点击「立即自检」实时探测东财、etnet、腾讯行情与美股线路状态。
            </p>
          ) : (
            <div className="space-y-2 text-xs">
              {doctorChecks.map((c) => (
                <div
                  key={c.name}
                  className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 dark:border-slate-800"
                >
                  <div className="flex items-center gap-2">
                    {c.status === 'ok' ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    ) : c.status === 'disabled' ? (
                      <Activity className="h-4 w-4 text-slate-400" />
                    ) : (
                      <XCircle className="h-4 w-4 text-rose-500" />
                    )}
                    <div>
                      <div className="font-medium text-slate-900 dark:text-slate-100">{c.name}</div>
                      <div className="text-[11px] text-slate-500">{c.message}</div>
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400">{c.latencyMs}ms</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Sync Run Logs */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">最近同步运行日志</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-slate-800">
                <th className="py-2 pr-3">ID</th>
                <th className="px-3 py-2">触发方式</th>
                <th className="px-3 py-2">市场</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2 text-right">快照 / 研报 / 变动</th>
                <th className="px-3 py-2">时间</th>
                <th className="py-2 pl-3">告警 / 备注</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums dark:divide-slate-800/80">
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-slate-400">
                    暂无运行记录
                  </td>
                </tr>
              ) : (
                runs.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 pr-3 font-mono text-slate-400">#{r.id}</td>
                    <td className="px-3 py-2 font-mono">{r.triggerType}</td>
                    <td className="px-3 py-2">
                      {r.markets
                        .map((m) => (m === 'CN' ? 'A股' : m === 'HK' ? '港股' : m === 'US' ? '美股' : m))
                        .join(' / ')}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                          r.status === 'success'
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                            : r.status === 'failed'
                            ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                            : 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {r.recordsSaved} / {r.eventsSaved} / {r.changesFound}
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-500">
                      {new Date(r.startedAt).toLocaleString('zh-CN')}
                    </td>
                    <td className="max-w-xs truncate py-2 pl-3 text-slate-500">
                      {r.errorMessage || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
