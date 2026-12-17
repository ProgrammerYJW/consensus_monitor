import { describe, expect, it } from 'vitest';
import { parseEtnetProfitHtml } from '../src/server/adapters/etnet.js';

const SAMPLE_ETNET_HTML = `
<!doctype html>
<html>
<head><title>腾讯控股 (00700) - 盈利预测 - etnet</title></head>
<body>
  <div id="QuoteNameA">腾讯控股 (00700.HK)</div>
  <table>
    <tr>
      <th>财政年度</th>
      <th>纯利/(亏损) (百万元人民币)</th>
      <th>每股盈利/ (亏损)(分)</th>
      <th>每股派息 (分)</th>
      <th>每股资产净值 (人民币元)</th>
      <th>最高 (百万元人民币)</th>
      <th>最低 (百万元人民币)</th>
    </tr>
    <tr>
      <td>2026</td>
      <td>226,795.00</td>
      <td>2,493.55</td>
      <td>479.00</td>
      <td>--</td>
      <td>265,300.00</td>
      <td>206,235.00</td>
    </tr>
    <tr>
      <td>2027</td>
      <td>245,784.00</td>
      <td>2,648.00</td>
      <td>497.50</td>
      <td>--</td>
      <td>299,900.00</td>
      <td>187,607.00</td>
    </tr>
  </table>
  <table>
    <tr>
      <th>财政年度</th>
      <th>纯利/(亏损) (百万元人民币)</th>
      <th>每股盈利*/ (亏损) (分)</th>
      <th>每股派息* (分)</th>
      <th>证券商</th>
      <th>评级</th>
      <th>目标价* (港元)</th>
      <th>更新日期</th>
    </tr>
    <tr>
      <td>2026</td>
      <td>224,083.00</td>
      <td>2,844.00</td>
      <td>472.00</td>
      <td>美银</td>
      <td>买入</td>
      <td>700.00</td>
      <td></td>
      <td>23/11/2026</td>
    </tr>
    <tr>
      <td>2026</td>
      <td>236,418.00</td>
      <td>2,872.00</td>
      <td>--</td>
      <td>招银国际证券</td>
      <td>买入</td>
      <td>670.00</td>
      <td></td>
      <td>19/11/2026</td>
    </tr>
  </table>
</body>
</html>
`;

describe('etnet HK HTML parser', () => {
  it('normalizes millions/cents units, currency, spacer columns, and DD/MM/YYYY dates', () => {
    const out = parseEtnetProfitHtml('700', SAMPLE_ETNET_HTML, '2026-12-14');
    expect(out.stockName).toBe('腾讯控股');

    const eps2026 = out.forecasts.find((f) => f.fiscalYear === 2026 && f.metric === 'eps');
    expect(eps2026).toBeDefined();
    expect(eps2026!.value).toBeCloseTo(24.9355, 4);
    expect(eps2026!.currency).toBe('CNY');
    expect(eps2026!.analystCount).toBe(2);

    const np2026 = out.forecasts.find((f) => f.fiscalYear === 2026 && f.metric === 'net_profit');
    expect(np2026!.value).toBeCloseTo(226795000000, 0);
    expect(np2026!.currency).toBe('CNY');

    const tpMean = out.forecasts.find((f) => f.metric === 'target_price_mean');
    expect(tpMean!.value).toBeCloseTo(685, 2);
    expect(tpMean!.currency).toBe('HKD');

    expect(out.brokerEvents).toHaveLength(2);
    expect(out.brokerEvents[0].brokerName).toBe('美银');
    expect(out.brokerEvents[0].publishDate).toBe('2026-11-23');
    expect(out.brokerEvents[0].targetPrice).toBe(700);
    expect(out.brokerEvents[0].epsForecast).toBeCloseTo(28.44, 2);
  });
});
