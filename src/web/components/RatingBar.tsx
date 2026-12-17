import React from 'react';

interface Props {
  buy?: number | null;
  add?: number | null;
  neutral?: number | null;
  reduce?: number | null;
  sell?: number | null;
}

export const RatingBar: React.FC<Props> = ({ buy, add, neutral, reduce, sell }) => {
  const b = buy || 0;
  const a = add || 0;
  const n = neutral || 0;
  const r = reduce || 0;
  const s = sell || 0;
  const total = b + a + n + r + s;

  if (total === 0) {
    return <span className="text-xs text-slate-400">暂无评级分布</span>;
  }

  const pct = (v: number) => `${((v / total) * 100).toFixed(1)}%`;

  return (
    <div className="space-y-1.5">
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        {b > 0 && <div style={{ width: pct(b) }} className="bg-emerald-500" title={`买入 ${b}`} />}
        {a > 0 && <div style={{ width: pct(a) }} className="bg-sky-500" title={`增持 ${a}`} />}
        {n > 0 && <div style={{ width: pct(n) }} className="bg-amber-400" title={`中性 ${n}`} />}
        {r > 0 && <div style={{ width: pct(r) }} className="bg-orange-500" title={`减持 ${r}`} />}
        {s > 0 && <div style={{ width: pct(s) }} className="bg-rose-500" title={`卖出 ${s}`} />}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
        <span>买入 {b}</span>
        <span>增持 {a}</span>
        {n > 0 && <span>中性 {n}</span>}
        {r > 0 && <span>减持 {r}</span>}
        {s > 0 && <span>卖出 {s}</span>}
      </div>
    </div>
  );
};
