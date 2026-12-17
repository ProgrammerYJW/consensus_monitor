import React, { useCallback, useEffect, useState } from 'react';
import {
  FolderPlus,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import type { Market, WatchlistGroup, WatchlistItem } from '../../shared/types.js';
import { formatEpsByCurrency, formatPriceByCurrency } from '../../shared/valuation.js';
import { api } from '../api/client.js';
import { MarketFlag } from '../components/MarketFlag.js';

interface Props {
  colorScheme: 'cn' | 'us';
  refreshTick: number;
  onOpenStock: (market: Market, symbol: string) => void;
  onSync: (markets?: Market[]) => void;
  onChanged: () => void;
}

export const WatchlistPage: React.FC<Props> = ({
  colorScheme,
  refreshTick,
  onOpenStock,
  onSync,
  onChanged,
}) => {
  const [groups, setGroups] = useState<WatchlistGroup[]>([]);
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<number | undefined>(undefined);
  const [newGroupName, setNewGroupName] = useState('');
  const [batchText, setBatchText] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const res = await api.getWatchlist(selectedGroupId);
    setGroups(res.groups);
    setItems(res.items);
    if (selectedGroupId === undefined && res.groups.length > 0) {
      setSelectedGroupId(res.groups[0].id);
    }
  }, [selectedGroupId]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  const upColor =
    colorScheme === 'cn'
      ? 'text-rose-600 dark:text-rose-400'
      : 'text-emerald-600 dark:text-emerald-400';
  const downColor =
    colorScheme === 'cn'
      ? 'text-emerald-600 dark:text-emerald-400'
      : 'text-rose-600 dark:text-rose-400';

  async function handleCreateGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    try {
      const res = await api.createWatchlistGroup(newGroupName.trim());
      setNewGroupName('');
      setSelectedGroupId(res.group.id);
      setStatusMsg(`已创建分组「${res.group.name}」`);
      onChanged();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '创建失败');
    }
  }

  async function handleBatchAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!batchText.trim() || !selectedGroupId) return;
    try {
      const res = await api.addWatchlistItems({ groupId: selectedGroupId, rawText: batchText });
      setBatchText('');
      setStatusMsg(`已解析 ${res.parsedCount} 个代码，成功写入 ${res.added} 条记录`);
      await loadData();
      onChanged();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '导入失败');
    }
  }

  function handleCsvFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setBatchText(content);
      setStatusMsg(`已读取文件 ${file.name}，点击「批量导入」即可写入当前分组`);
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  async function handleClearGroup() {
    if (!selectedGroupId) return;
    await api.clearWatchlistGroup(selectedGroupId);
    setStatusMsg('已清空当前分组');
    await loadData();
    onChanged();
  }

  async function handleRemoveItem(id: number) {
    await api.removeWatchlistItem(id);
    await loadData();
    onChanged();
  }

  async function handleDeleteGroup(id: number) {
    await api.deleteWatchlistGroup(id);
    setSelectedGroupId(undefined);
    onChanged();
  }

  function fmtPct(v: number | null | undefined) {
    if (v == null) return <span className="text-slate-400">—</span>;
    return (
      <span className={`font-mono font-medium ${v > 0 ? upColor : v < 0 ? downColor : 'text-slate-500'}`}>
        {v > 0 ? '+' : ''}
        {(v * 100).toFixed(2)}%
      </span>
    );
  }

  const activeGroup = groups.find((g) => g.id === selectedGroupId);

  return (
    <div className="grid gap-5 lg:grid-cols-4">
      {/* Left Sidebar: Groups */}
      <div className="space-y-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">关注池分组</h2>
          <div className="space-y-1">
            {groups.map((g) => (
              <div
                key={g.id}
                className={`group flex items-center justify-between rounded-xl px-3 py-2 text-xs transition ${
                  selectedGroupId === g.id
                    ? 'bg-blue-50 font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedGroupId(g.id)}
                  className="flex-1 text-left"
                >
                  {g.name}
                  <span className="ml-1.5 text-[11px] opacity-60">({g.itemCount ?? 0})</span>
                </button>
                {groups.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleDeleteGroup(g.id)}
                    title="删除分组"
                    className="opacity-0 transition group-hover:opacity-100 text-slate-400 hover:text-rose-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={handleCreateGroup} className="mt-4 flex gap-1.5">
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="新建分组名称..."
              className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>

        {/* Batch Paste / CSV Import */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <h3 className="mb-2 text-xs font-semibold text-slate-900 dark:text-white">
            批量添加 / CSV 导入
          </h3>
          <p className="mb-2 text-[11px] text-slate-400">
            自动识别 A股（600519）、港股（00700）、美股（AAPL），用空格/逗号/换行分隔。
          </p>
          <form onSubmit={handleBatchAdd} className="space-y-2">
            <textarea
              rows={4}
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder={'600519, 000858\n00700 09988\nAAPL NVDA'}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800"
            />
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300">
                <Upload className="h-3.5 w-3.5" />
                读取 CSV
                <input type="file" accept=".csv,.txt" onChange={handleCsvFileUpload} className="hidden" />
              </label>
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Plus className="h-3.5 w-3.5" />
                批量导入
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Right Main Table */}
      <div className="lg:col-span-3">
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {activeGroup?.name || '全部关注标的'}（{items.length}）
              </h2>
              {statusMsg && <p className="mt-0.5 text-xs text-blue-600 dark:text-blue-400">{statusMsg}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleClearGroup}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-rose-600 hover:bg-rose-50 dark:border-slate-700 dark:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                一键清空
              </button>
              <button
                type="button"
                onClick={() => onSync(['HK'])}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                同步港股池
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/50 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900/40">
                  <th className="px-4 py-2.5">标的</th>
                  <th className="px-3 py-2.5 text-right">收盘价</th>
                  <th className="px-3 py-2.5 text-right">一致预期EPS</th>
                  <th className="px-3 py-2.5 text-right">PE一致预期</th>
                  <th className="px-3 py-2.5 text-right">目标空间</th>
                  <th className="px-3 py-2.5 text-right">1日变动</th>
                  <th className="px-3 py-2.5 text-right">7日变动</th>
                  <th className="px-3 py-2.5 text-right">30日变动</th>
                  <th className="px-4 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums dark:divide-slate-800/80">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-12 text-center text-slate-400">
                      当前分组为空，请在左侧批量粘贴代码、导入 CSV，或在异动雷达/个股详情页加入关注。
                    </td>
                  </tr>
                ) : (
                  items.map((it) => (
                    <tr
                      key={it.id}
                      onClick={() => onOpenStock(it.market, it.symbol)}
                      className="cursor-pointer transition hover:bg-blue-50/40 dark:hover:bg-slate-800/60"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <MarketFlag market={it.market} />
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {it.stockName || it.symbol}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">{it.symbol}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        {formatPriceByCurrency(it.latestPrice, it.priceCurrency)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        {formatEpsByCurrency(it.epsCurrent, it.epsCurrency)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-medium">
                        {it.forwardPe != null ? `${it.forwardPe.toFixed(1)}x` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right">{fmtPct(it.upsidePct)}</td>
                      <td className="px-3 py-2.5 text-right">{fmtPct(it.deltaPct1d)}</td>
                      <td className="px-3 py-2.5 text-right">{fmtPct(it.deltaPct7d)}</td>
                      <td className="px-3 py-2.5 text-right">{fmtPct(it.deltaPct30d)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRemoveItem(it.id);
                          }}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
