import type { ForecastRecord, StockRecord } from '../../shared/types.js';
import { normalizeSymbol } from '../../shared/presets.js';
import { httpRequest, randomDelay } from '../http/client.js';
import { todayDateString, type AdapterSyncResult } from './types.js';

const FINNHUB_BASE = 'https://finnhub.io/api/v1';

export async function testFinnhubConnectivity(
  apiKey: string,
  proxy?: string
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const t0 = Date.now();
  if (!apiKey.trim()) {
    return { ok: false, latencyMs: 0, message: '请填写 Finnhub API Key' };
  }
  try {
    const res = await httpRequest(
      `${FINNHUB_BASE}/quote?symbol=AAPL&token=${encodeURIComponent(apiKey.trim())}`,
      { proxy: proxy || undefined, timeoutMs: 15000, retries: 1 }
    );
    if (res.status === 401 || res.status === 403) {
      return { ok: false, latencyMs: Date.now() - t0, message: 'Finnhub API Key 无效或无权限' };
    }
    if (res.status !== 200) {
      return { ok: false, latencyMs: Date.now() - t0, message: `Finnhub HTTP ${res.status}` };
    }
    const data = res.json<{ c?: number }>();
    if (typeof data?.c !== 'number') {
      return { ok: false, latencyMs: Date.now() - t0, message: 'Finnhub 返回结构异常' };
    }
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      message: 'Finnhub 连通正常（注：免费 Key 提供行情/评级分布与历史季度业绩；完整前瞻 EPS 建议用 Yahoo 代理）',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function syncFinnhubUS(
  symbols: string[],
  apiKey: string,
  proxy?: string,
  onProgress?: (done: number, total: number, current: string) => void
): Promise<AdapterSyncResult> {
  const unique = Array.from(new Set(symbols.map((s) => normalizeSymbol('US', s))));
  const stocks: StockRecord[] = [];
  const forecasts: ForecastRecord[] = [];
  const warnings: string[] = [];
  const snapshotDate = todayDateString();
  const now = new Date().toISOString();
  const token = apiKey.trim();

  if (!token) {
    return { stocks, forecasts, brokerEvents: [], warnings: ['Finnhub Key 为空，跳过美股同步'] };
  }

  for (let i = 0; i < unique.length; i++) {
    const sym = unique[i];
    try {
      const [quoteRes, recRes, epsEstRes] = await Promise.all([
        httpRequest(`${FINNHUB_BASE}/quote?symbol=${encodeURIComponent(sym)}&token=${encodeURIComponent(token)}`, {
          proxy: proxy || undefined,
          timeoutMs: 15000,
          retries: 1,
        }),
        httpRequest(
          `${FINNHUB_BASE}/stock/recommendation?symbol=${encodeURIComponent(sym)}&token=${encodeURIComponent(token)}`,
          { proxy: proxy || undefined, timeoutMs: 15000, retries: 1 }
        ),
        httpRequest(
          `${FINNHUB_BASE}/stock/eps-estimate?symbol=${encodeURIComponent(sym)}&freq=annual&token=${encodeURIComponent(token)}`,
          { proxy: proxy || undefined, timeoutMs: 15000, retries: 0 }
        ),
      ]);

      const q = quoteRes.status === 200 ? quoteRes.json<{ c?: number; pc?: number }>() : {};
      stocks.push({
        market: 'US',
        symbol: sym,
        secucode: `${sym}.US`,
        name: sym,
        priceCurrency: 'USD',
        latestPrice: typeof q.c === 'number' && q.c > 0 ? q.c : null,
        prevClose: typeof q.pc === 'number' && q.pc > 0 ? q.pc : null,
        priceDate: snapshotDate,
        updatedAt: now,
      });

      let rBuy: number | null = null;
      let rAdd: number | null = null;
      let rHold: number | null = null;
      let rSell: number | null = null;
      let rStrongSell: number | null = null;
      if (recRes.status === 200) {
        const recs = recRes.json<
          Array<{ strongBuy?: number; buy?: number; hold?: number; sell?: number; strongSell?: number }>
        >();
        if (Array.isArray(recs) && recs.length > 0) {
          rBuy = recs[0].strongBuy ?? 0;
          rAdd = recs[0].buy ?? 0;
          rHold = recs[0].hold ?? 0;
          rSell = recs[0].sell ?? 0;
          rStrongSell = recs[0].strongSell ?? 0;
        }
      }

      if (epsEstRes.status === 200) {
        const estPayload = epsEstRes.json<{
          data?: Array<{ period?: string; epsAvg?: number; numberAnalysts?: number }>;
        }>();
        for (const item of estPayload?.data || []) {
          if (typeof item.epsAvg !== 'number' || !item.period) continue;
          const fy = Number(item.period.slice(0, 4));
          if (!fy) continue;
          forecasts.push({
            market: 'US',
            symbol: sym,
            fiscalYear: fy,
            periodEnd: item.period,
            isActual: false,
            metric: 'eps',
            value: Number(item.epsAvg.toFixed(4)),
            currency: 'USD',
            analystCount: item.numberAnalysts ?? null,
            ratingBuy: rBuy,
            ratingAdd: rAdd,
            ratingNeutral: rHold,
            ratingReduce: rSell,
            ratingSell: rStrongSell,
            source: 'finnhub',
            snapshotDate,
            updatedAt: now,
          });
        }
      } else if (epsEstRes.status === 403 && i === 0) {
        warnings.push(
          'Finnhub 免费套餐未开放前瞻 EPS 端点（HTTP 403），已降级仅更新股价与评级分布；如需美股前瞻 EPS 请改用 Yahoo + 代理。'
        );
      }
    } catch (err) {
      warnings.push(`美股 ${sym} (Finnhub) 采集失败：${err instanceof Error ? err.message : String(err)}`);
    }
    onProgress?.(i + 1, unique.length, sym);
    if (i + 1 < unique.length) {
      await randomDelay(350, 650);
    }
  }

  return { stocks, forecasts, brokerEvents: [], warnings };
}
