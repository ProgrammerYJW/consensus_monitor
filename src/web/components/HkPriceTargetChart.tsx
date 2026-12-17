import React, { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { getCurrencyUnitZh } from '../../shared/valuation.js';

export interface HkPricePoint {
  date: string;
  price: number;
  currency: string;
}

export interface HkTargetEvent {
  date: string;
  brokerName: string;
  rating: string | null;
  targetPrice: number | null;
  currency: string;
  source: string;
}

interface Props {
  prices: HkPricePoint[];
  events: HkTargetEvent[];
  consensusTargetPrice?: number | null;
  priceCurrency: string;
  theme: 'light' | 'dark';
  colorScheme: 'cn' | 'us';
}

function snapToTradingDate(targetDate: string, tradingDates: string[]): string | null {
  if (tradingDates.length === 0) return null;
  const first = tradingDates[0];
  const last = tradingDates[tradingDates.length - 1];
  if (targetDate < first || targetDate > last) {
    // Allow snapping within 5 calendar days before first or after last
    const tMs = new Date(`${targetDate}T00:00:00`).getTime();
    if (targetDate < first) {
      const fMs = new Date(`${first}T00:00:00`).getTime();
      return (fMs - tMs) / 86400000 <= 5 ? first : null;
    }
    const lMs = new Date(`${last}T00:00:00`).getTime();
    return (tMs - lMs) / 86400000 <= 5 ? last : null;
  }
  // Exact match or first trading date >= targetDate
  let lo = 0;
  let hi = tradingDates.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tradingDates[mid] < targetDate) lo = mid + 1;
    else hi = mid;
  }
  return tradingDates[lo];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const HkPriceTargetChart: React.FC<Props> = ({
  prices,
  events,
  consensusTargetPrice,
  priceCurrency,
  theme,
  colorScheme,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const sortedPrices = [...prices]
      .filter((p) => Number.isFinite(p.price) && p.price > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    const chart = echarts.init(containerRef.current);
    const isDark = theme === 'dark';
    const textColor = isDark ? '#cbd5e1' : '#475569';
    const gridColor = isDark ? '#1e293b' : '#e2e8f0';
    const unitZh = getCurrencyUnitZh(priceCurrency || 'HKD');
    const upHex = colorScheme === 'cn' ? '#e11d48' : '#059669';
    const downHex = colorScheme === 'cn' ? '#059669' : '#e11d48';

    if (sortedPrices.length === 0) {
      chart.setOption({
        title: {
          text: '暂无 2026 年港股历史行情数据',
          left: 'center',
          top: 'center',
          textStyle: { color: textColor, fontSize: 13, fontWeight: 'normal' },
        },
      });
    } else {
      const tradingDates = sortedPrices.map((p) => p.date);
      const priceByDate = new Map(sortedPrices.map((p) => [p.date, p.price]));

      const eventsBySnappedDate = new Map<string, HkTargetEvent[]>();
      const targetScatterData: Array<[string, number]> = [];
      const ratingOnlyScatterData: Array<[string, number]> = [];

      for (const ev of events) {
        const snapped = snapToTradingDate(ev.date, tradingDates);
        if (!snapped) continue;
        let bucket = eventsBySnappedDate.get(snapped);
        if (!bucket) {
          bucket = [];
          eventsBySnappedDate.set(snapped, bucket);
        }
        bucket.push(ev);

        if (ev.targetPrice != null && Number.isFinite(ev.targetPrice) && ev.targetPrice > 0) {
          targetScatterData.push([snapped, Number(ev.targetPrice.toFixed(2))]);
        } else {
          const px = priceByDate.get(snapped);
          if (px != null) {
            ratingOnlyScatterData.push([snapped, px]);
          }
        }
      }

      const showZoom = sortedPrices.length > 25;

      const markLineData =
        consensusTargetPrice != null && consensusTargetPrice > 0
          ? [
              {
                yAxis: Number(consensusTargetPrice.toFixed(2)),
                name: '一致预期目标价',
                label: {
                  formatter: `一致预期目标价 ${consensusTargetPrice.toFixed(2)} ${unitZh}`,
                  position: 'insideEndTop',
                  color: '#2563eb',
                  fontSize: 11,
                },
                lineStyle: { color: '#2563eb', type: 'dashed', width: 1.3 },
              },
            ]
          : [];

      chart.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'cross', lineStyle: { color: '#94a3b8', type: 'dashed' } },
          backgroundColor: isDark ? '#0f172a' : '#ffffff',
          borderColor: gridColor,
          textStyle: { color: isDark ? '#f1f5f9' : '#0f172a', fontSize: 12 },
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? params : [];
            if (list.length === 0) return '';
            const axisVal = String((list[0] as { axisValue?: string }).axisValue || '');
            const closePx = priceByDate.get(axisVal);
            const rows: string[] = [
              `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(axisVal)}</div>`,
            ];
            if (closePx != null) {
              rows.push(
                `<div><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f59e0b;margin-right:6px"></span>日频收盘价：<b>${closePx.toFixed(
                  closePx < 10 ? 3 : 2
                )} ${unitZh}</b></div>`
              );
            }
            const dayEvents = eventsBySnappedDate.get(axisVal) || [];
            if (dayEvents.length > 0) {
              rows.push(
                `<div style="margin-top:6px;padding-top:5px;border-top:1px solid ${gridColor};font-size:11px;color:#64748b">当日机构目标价 / 评级节点（${dayEvents.length}）</div>`
              );
              for (const ev of dayEvents.slice(0, 8)) {
                const dotColor = ev.targetPrice != null ? '#2563eb' : '#10b981';
                const ratingTag = ev.rating ? ` [${escapeHtml(ev.rating)}]` : '';
                const dateNote = ev.date !== axisVal ? ` <span style="color:#94a3b8">(${ev.date})</span>` : '';
                let tpStr = '';
                if (ev.targetPrice != null) {
                  let upsideHtml = '';
                  if (closePx != null && closePx > 0) {
                    const up = (ev.targetPrice / closePx - 1) * 100;
                    const color = up >= 0 ? upHex : downHex;
                    upsideHtml = ` <span style="color:${color};font-weight:600">(${up >= 0 ? '+' : ''}${up.toFixed(1)}%)</span>`;
                  }
                  tpStr = ` · 目标价 <b>${ev.targetPrice.toFixed(2)} ${unitZh}</b>${upsideHtml}`;
                }
                rows.push(
                  `<div style="margin-top:2px;font-size:11px"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${dotColor};margin-right:5px"></span><b>${escapeHtml(
                    ev.brokerName
                  )}</b>${ratingTag}${tpStr}${dateNote}</div>`
                );
              }
              if (dayEvents.length > 8) {
                rows.push(`<div style="color:#94a3b8;font-size:10px">…另有 ${dayEvents.length - 8} 条机构记录</div>`);
              }
            }
            return rows.join('');
          },
        },
        legend: {
          top: 4,
          textStyle: { color: textColor, fontSize: 12 },
        },
        grid: { left: 64, right: 28, top: 44, bottom: showZoom ? 60 : 36 },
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
          data: tradingDates,
          axisLine: { lineStyle: { color: gridColor } },
          axisLabel: { color: textColor, fontSize: 11 },
        },
        yAxis: {
          type: 'value',
          name: `股价 / 目标价 (${unitZh})`,
          scale: true,
          nameTextStyle: { color: textColor, fontSize: 11 },
          axisLabel: { color: textColor, fontSize: 11 },
          splitLine: { lineStyle: { color: gridColor, type: 'dashed' } },
        },
        series: [
          {
            name: '日频收盘价',
            type: 'line',
            smooth: false,
            showSymbol: false,
            lineStyle: { width: 2.2, color: '#f59e0b' },
            itemStyle: { color: '#f59e0b' },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: 'rgba(245, 158, 11, 0.20)' },
                { offset: 1, color: 'rgba(245, 158, 11, 0.01)' },
              ]),
            },
            markLine:
              markLineData.length > 0
                ? {
                    silent: true,
                    symbol: ['none', 'none'],
                    data: markLineData,
                  }
                : undefined,
            data: sortedPrices.map((p) => p.price),
          },
          {
            name: '机构目标价',
            type: 'scatter',
            symbol: 'circle',
            symbolSize: 9,
            itemStyle: {
              color: '#2563eb',
              borderColor: isDark ? '#0f172a' : '#ffffff',
              borderWidth: 1.5,
            },
            z: 5,
            data: targetScatterData,
          },
          {
            name: '评级发布（无目标价）',
            type: 'scatter',
            symbol: 'diamond',
            symbolSize: 8,
            itemStyle: {
              color: '#10b981',
              borderColor: isDark ? '#0f172a' : '#ffffff',
              borderWidth: 1.2,
            },
            z: 4,
            data: ratingOnlyScatterData,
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
  }, [prices, events, consensusTargetPrice, priceCurrency, theme, colorScheme]);

  return (
    <div className="relative">
      <div ref={containerRef} className="h-80 w-full" />
    </div>
  );
};
