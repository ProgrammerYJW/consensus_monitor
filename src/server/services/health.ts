import type { AppConfig } from '../../shared/types.js';
import { loadConfig, updateConfig } from '../config.js';
import { httpRequest } from '../http/client.js';
import { testYahooConnectivity } from '../adapters/yahoo.js';
import { testFinnhubConnectivity } from '../adapters/finnhub.js';
import { todayDateString } from '../adapters/types.js';

export interface DoctorCheckResult {
  name: string;
  market: 'CN' | 'HK' | 'US' | 'AUX';
  status: 'ok' | 'disabled' | 'failed';
  latencyMs: number;
  message: string;
}

export async function verifyUsMarketSource(params: {
  source: 'yahoo' | 'finnhub';
  proxy?: string;
  finnhubKey?: string;
}): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  if (params.source === 'finnhub') {
    return testFinnhubConnectivity(params.finnhubKey || '', params.proxy);
  }
  return testYahooConnectivity(params.proxy);
}

/**
 * Record US sync failure/success and auto-disable US market after 3 consecutive failed days.
 */
export function recordUsHealthOutcome(ok: boolean, configOverride?: AppConfig): {
  autoDisabled: boolean;
  config: AppConfig;
} {
  const cfg = configOverride || loadConfig();
  const today = todayDateString();

  if (ok) {
    const updated = updateConfig({
      markets: {
        us: {
          verified: true,
          consecutiveFailDays: 0,
          lastFailDate: null,
          lastVerifiedAt: new Date().toISOString(),
        },
      },
    });
    return { autoDisabled: false, config: updated };
  }

  const prevFailDate = cfg.markets.us.lastFailDate;
  const nextCount =
    prevFailDate === today ? cfg.markets.us.consecutiveFailDays : cfg.markets.us.consecutiveFailDays + 1;
  const shouldDisable = nextCount >= 3;

  const updated = updateConfig({
    markets: {
      us: {
        verified: false,
        enabled: shouldDisable ? false : cfg.markets.us.enabled,
        consecutiveFailDays: nextCount,
        lastFailDate: today,
      },
    },
  });

  return { autoDisabled: shouldDisable, config: updated };
}

export async function runDoctorChecks(cfg: AppConfig = loadConfig()): Promise<DoctorCheckResult[]> {
  const results: DoctorCheckResult[] = [];

  // 1. EastMoney A-share consensus
  {
    const t0 = Date.now();
    try {
      const res = await httpRequest(
        'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_WEB_RESPREDICT&columns=SECURITY_CODE,SECURITY_NAME_ABBR,EPS2&filter=(SECURITY_CODE%3D%22600519%22)&pageNumber=1&pageSize=1&source=WEB&client=WEB',
        { headers: { Referer: 'https://data.eastmoney.com/' }, timeoutMs: 10000, retries: 1 }
      );
      results.push({
        name: '东方财富 A 股一致预期',
        market: 'CN',
        status: res.status === 200 ? 'ok' : 'failed',
        latencyMs: Date.now() - t0,
        message: res.status === 200 ? 'HTTP 200 · 连通正常' : `HTTP ${res.status}`,
      });
    } catch (err) {
      results.push({
        name: '东方财富 A 股一致预期',
        market: 'CN',
        status: 'failed',
        latencyMs: Date.now() - t0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 2. EastMoney A-share individual broker reports (Route A)
  {
    const t0 = Date.now();
    try {
      const end = todayDateString();
      const res = await httpRequest(
        `https://reportapi.eastmoney.com/report/list?industryCode=*&pageSize=2&industry=*&rating=&ratingChange=&beginTime=${end}&endTime=${end}&pageNo=1&fields=&qType=0&orgCode=&code=*&rcode=&p=1&pageNum=1&pageNumber=1`,
        { headers: { Referer: 'https://data.eastmoney.com/report/' }, timeoutMs: 10000, retries: 1 }
      );
      results.push({
        name: '东方财富 A 股研报流（路线 A）',
        market: 'CN',
        status: res.status === 200 ? 'ok' : 'failed',
        latencyMs: Date.now() - t0,
        message: res.status === 200 ? 'HTTP 200 · 连通正常' : `HTTP ${res.status}`,
      });
    } catch (err) {
      results.push({
        name: '东方财富 A 股研报流（路线 A）',
        market: 'CN',
        status: 'failed',
        latencyMs: Date.now() - t0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 3. etnet HK
  {
    const t0 = Date.now();
    try {
      const res = await httpRequest(
        'https://www.etnet.com.hk/www/sc/stocks/realtime/quote_profit.php?code=700',
        { timeoutMs: 12000, retries: 1 }
      );
      const ok = res.status === 200 && res.text('utf-8').includes('财政年度');
      results.push({
        name: 'etnet 经济通（港股一致预期）',
        market: 'HK',
        status: ok ? 'ok' : 'failed',
        latencyMs: Date.now() - t0,
        message: ok ? 'HTTP 200 · 盈利预测表结构完整' : `HTTP ${res.status} 或表格异常`,
      });
    } catch (err) {
      results.push({
        name: 'etnet 经济通（港股一致预期）',
        market: 'HK',
        status: 'failed',
        latencyMs: Date.now() - t0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 4. Tencent Quote
  {
    const t0 = Date.now();
    try {
      const res = await httpRequest('http://qt.gtimg.cn/q=sh600519,hk00700', {
        timeoutMs: 8000,
        retries: 1,
      });
      results.push({
        name: '腾讯行情与总股本 (qt.gtimg.cn)',
        market: 'AUX',
        status: res.status === 200 ? 'ok' : 'failed',
        latencyMs: Date.now() - t0,
        message: res.status === 200 ? 'HTTP 200 · 批量行情/总股本正常' : `HTTP ${res.status}`,
      });
    } catch (err) {
      results.push({
        name: '腾讯行情与总股本 (qt.gtimg.cn)',
        market: 'AUX',
        status: 'failed',
        latencyMs: Date.now() - t0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 5. US Market (opt-in)
  if (!cfg.markets.us.enabled) {
    results.push({
      name: `美股模块 (${cfg.markets.us.source})`,
      market: 'US',
      status: 'disabled',
      latencyMs: 0,
      message: '默认关闭（opt-in），请在设置中配置代理或 Finnhub Key 后启用',
    });
  } else {
    const usRes = await verifyUsMarketSource({
      source: cfg.markets.us.source,
      proxy: cfg.markets.us.proxy,
      finnhubKey: cfg.markets.us.finnhubKey,
    });
    results.push({
      name: `美股模块 (${cfg.markets.us.source})`,
      market: 'US',
      status: usRes.ok ? 'ok' : 'failed',
      latencyMs: usRes.latencyMs,
      message: usRes.message,
    });
  }

  return results;
}
