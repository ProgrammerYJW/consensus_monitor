import React, { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { formatNetProfitByCurrency, getCurrencyUnitZh } from '../../shared/valuation.js';

export interface ChartPoint {
  date: string;
  netProfit: number | null; // in base currency units (e.g. CNY yuan)
  price: number | null;
}

interface Props {
  points: ChartPoint[];
  seriesLabel: string;
  profitCurrency: string;
  priceCurrency: string;
  theme: 'light' | 'dark';
}

export const ConsensusChart: React.FC<Props> = ({
  points,
  seriesLabel,
  profitCurrency,
  priceCurrency,
  theme,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const sorted = [...points]
      .filter((p) => p.netProfit !== null || p.price !== null)
      .sort((a, b) => a.date.localeCompare(b.date));

    const chart = echarts.init(containerRef.current);
    const isDark = theme === 'dark';
    const textColor = isDark ? '#cbd5e1' : '#475569';
    const gridColor = isDark ? '#1e293b' : '#e2e8f0';

    const profitUnitZh = getCurrencyUnitZh(profitCurrency);
    const priceUnitZh = getCurrencyUnitZh(priceCurrency);

    const maxAbsProfit = sorted.reduce((acc, p) => {
      if (p.netProfit == null) return acc;
      return Math.max(acc, Math.abs(p.netProfit));
    }, 0);

    // Use 亿 when peak >= 1e8, otherwise 万
    const useYi = maxAbsProfit >= 1e8;
    const scaleDivisor = useYi ? 1e8 : 1e4;
    const profitAxisUnit = useYi ? `亿${profitUnitZh}` : `万${profitUnitZh}`;

    if (sorted.length === 0) {
      chart.setOption({
        title: {
          text: `${seriesLabel} 暂无历史走势数据`,
          left: 'center',
          top: 'center',
          textStyle: { color: textColor, fontSize: 13, fontWeight: 'normal' },
        },
      });
    } else {
      const showSymbol = sorted.length <= 15;
      const showZoom = sorted.length > 25;

      chart.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'axis',
          backgroundColor: isDark ? '#0f172a' : '#ffffff',
          borderColor: gridColor,
          textStyle: { color: isDark ? '#f1f5f9' : '#0f172a', fontSize: 12 },
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? params : [];
            if (list.length === 0) return '';
            const idx = (list[0] as { dataIndex?: number }).dataIndex ?? 0;
            const pt = sorted[idx];
            if (!pt) return '';
            const rows = [`<div style="font-weight:600;margin-bottom:4px">${pt.date}</div>`];
            if (pt.netProfit != null) {
              rows.push(
                `<div><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#2563eb;margin-right:6px"></span>${seriesLabel}：<b>${formatNetProfitByCurrency(
                  pt.netProfit,
                  profitCurrency
                )}</b></div>`
              );
            }
            if (pt.price != null) {
              rows.push(
                `<div><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f59e0b;margin-right:6px"></span>日频收盘价：<b>${pt.price.toFixed(
                  2
                )} ${priceUnitZh}</b></div>`
              );
            }
            return rows.join('');
          },
        },
        legend: {
          top: 4,
          textStyle: { color: textColor, fontSize: 12 },
        },
        grid: { left: 68, right: 64, top: 42, bottom: showZoom ? 60 : 36 },
        dataZoom: showZoom
          ? [
              { type: 'inside', start: 0, end: 100 },
              {
                type: 'slider',
                height: 20,
                bottom: 8,
                borderColor: gridColor,
                textStyle: { color: textColor, fontSize: 10 },
              },
            ]
          : undefined,
        xAxis: {
          type: 'category',
          data: sorted.map((d) => d.date),
          axisLine: { lineStyle: { color: gridColor } },
          axisLabel: { color: textColor, fontSize: 11 },
        },
        yAxis: [
          {
            type: 'value',
            name: `一致预期净利润 (${profitAxisUnit})`,
            scale: true,
            nameTextStyle: { color: textColor, fontSize: 11 },
            axisLabel: {
              color: textColor,
              fontSize: 11,
              formatter: (v: number) => `${Number(v).toFixed(useYi ? 1 : 0)}`,
            },
            splitLine: { lineStyle: { color: gridColor, type: 'dashed' } },
          },
          {
            type: 'value',
            name: `收盘价 (${priceUnitZh})`,
            scale: true,
            nameTextStyle: { color: textColor, fontSize: 11 },
            axisLabel: { color: textColor, fontSize: 11 },
            splitLine: { show: false },
          },
        ],
        series: [
          {
            name: seriesLabel,
            type: 'line',
            yAxisIndex: 0,
            smooth: false,
            showSymbol,
            symbolSize: 6,
            connectNulls: true,
            lineStyle: { width: 2.2, color: '#2563eb' },
            itemStyle: { color: '#2563eb' },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: 'rgba(37, 99, 235, 0.18)' },
                { offset: 1, color: 'rgba(37, 99, 235, 0.01)' },
              ]),
            },
            data: sorted.map((d) =>
              d.netProfit != null ? Number((d.netProfit / scaleDivisor).toFixed(2)) : null
            ),
          },
          {
            name: '日频收盘价',
            type: 'line',
            yAxisIndex: 1,
            smooth: false,
            showSymbol,
            symbolSize: 5,
            connectNulls: true,
            lineStyle: { width: 1.8, type: 'dashed', color: '#f59e0b' },
            itemStyle: { color: '#f59e0b' },
            data: sorted.map((d) => d.price),
          },
        ],
      });
    }

    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
    };
  }, [points, seriesLabel, profitCurrency, priceCurrency, theme]);

  return (
    <div className="relative">
      <div ref={containerRef} className="h-80 w-full" />
      {points.length <= 1 && (
        <p className="mt-1 text-center text-xs text-slate-400">
          提示：当前该口径仅积累 {points.length} 个交易日快照，持续每日同步后将自动绘出连续走势曲线。
        </p>
      )}
    </div>
  );
};
