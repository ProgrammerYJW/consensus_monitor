import { describe, expect, it } from 'vitest';
import { createDatabase } from '../src/server/db/client.js';
import {
  filterNewBrokerEventsByDateBroker,
  upsertBrokerEvents,
} from '../src/server/db/repositories.js';
import {
  mapThsCnRatingChange,
  parseThsCnRatingHtml,
  parseThsCnTotalPages,
  parseThsHkRatingHtml,
  thsCnRatingUrl,
  thsHkCode,
  thsHkRatingUrl,
} from '../src/server/adapters/ths.js';

const FIXTURE_HTML = `
<html><body>
<table class="m_table">
  <thead><tr><th>日期</th><th>机构名称</th><th>最新评级</th><th>同机构前次评级</th><th>目标价(港元)</th><th>较上期变化</th></tr></thead>
  <tbody>
    <tr><td>2026-08-29</td><td>华泰证券</td><td>买入</td><td>增持</td><td>13.28</td><td>上升</td></tr>
    <tr><td>2026-08-29</td><td>华泰金融(HK)</td><td>买入</td><td>买入</td><td>12.83</td><td>不变</td></tr>
    <tr><td>2026-03-31</td><td>浙商证券</td><td>买入</td><td>--</td><td>--</td><td>--</td></tr>
    <tr><td>bad-date</td><td>无效行</td><td>买入</td><td>买入</td><td>1.00</td><td>--</td></tr>
    <tr><td>2026-08-29</td><td></td><td>买入</td><td>买入</td><td>1.00</td><td>--</td></tr>
  </tbody>
</table>
<table><tr><th>无关表</th></tr><tr><td>2026-01-01</td></tr></table>
</body></html>`;

describe('同花顺港股 F10 投资评级适配器', () => {
  it('maps HK symbols to 同花顺 4-digit page codes', () => {
    expect(thsHkCode('01357')).toBe('1357');
    expect(thsHkCode('00700')).toBe('0700');
    expect(thsHkCode('700')).toBe('0700');
    expect(thsHkRatingUrl('01357')).toBe('https://basic.10jqka.com.cn/HK1357/rating.html');
  });

  it('parses the HTML rating table into broker events with rating-change inference', () => {
    const events = parseThsHkRatingHtml('01357', FIXTURE_HTML);
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.source === 'thsc' && e.market === 'HK' && e.symbol === '01357')).toBe(true);

    const ht = events.find((e) => e.brokerName === '华泰证券')!;
    expect(ht.publishDate).toBe('2026-08-29');
    expect(ht.rating).toBe('买入');
    expect(ht.ratingChange).toBe('upgrade');
    expect(ht.targetPrice).toBe(13.28);
    expect(ht.title).toContain('目标价 13.28 港元');
    expect(ht.eventUid).toMatch(/^thsc:01357:/);
    expect(ht.reportUrl).toBe('https://basic.10jqka.com.cn/HK1357/rating.html');
    expect(ht.pdfUrl).toBeNull();

    const hk = events.find((e) => e.brokerName === '华泰金融(HK)')!;
    expect(hk.ratingChange).toBe('maintain');
    expect(hk.targetPrice).toBe(12.83);

    const zs = events.find((e) => e.brokerName === '浙商证券')!;
    expect(zs.ratingChange).toBe('initiate');
    expect(zs.targetPrice).toBeNull();
    expect(zs.title).toContain('港股机构评级：买入');
  });

  it('dedupes supplementary rating events on same date + normalised broker name', () => {
    const db = createDatabase(':memory:', true);
    const thsEvents = parseThsHkRatingHtml('01357', FIXTURE_HTML);
    upsertBrokerEvents(db, [
      {
        eventUid: 'emhk:01357:test:2026-08-29',
        market: 'HK',
        symbol: '01357',
        stockName: '美图公司',
        brokerName: '华泰证券股份有限公司',
        publishDate: '2026-08-29',
        title: '东财港股评级：买入',
        rating: '买入',
        ratingChange: 'upgrade',
        targetPrice: 13.28,
        currency: 'HKD',
        source: 'eastmoney_hk_rating',
      },
    ]);
    const fresh = filterNewBrokerEventsByDateBroker(db, thsEvents);
    expect(fresh.map((e) => e.brokerName)).toEqual(['华泰金融(HK)', '浙商证券']);
    // duplicates within the same batch are dropped too
    const withBatchDup = [...fresh, fresh[0]];
    expect(filterNewBrokerEventsByDateBroker(db, withBatchDup)).toHaveLength(2);
  });
});

const CN_FIXTURE_HTML = `
<html><body>
<table class="mod_table">
  <thead><tr>
    <th>评级时间</th><th>股票代码</th><th>股票名称</th><th>最新评级</th><th>评级变化</th>
    <th>机构名称</th><th>现价</th><th>目标价</th><th>上涨空间</th><th>研究报告</th>
  </tr></thead>
  <tbody>
    <tr>
      <td>11月30日</td><td>600519</td><td>贵州茅台</td><td>强推</td><td>维持</td>
      <td>华创证券</td><td>1514.02</td><td>2030.00</td><td>34%</td>
      <td><a class="viewzy" href="/free/viewzy/index/seq/8684880/stockCode/600519">查看</a></td>
    </tr>
    <tr class="detailbox"><td colspan="10"></td></tr>
    <tr class="even">
      <td>11月19日</td><td>600519</td><td>贵州茅台</td><td>买入</td><td>--</td>
      <td>中邮证券</td><td>1514.02</td><td>--</td><td>--</td>
      <td><a class="viewzy" href="/free/viewzy/index/seq/8661260/stockCode/600519">查看</a></td>
    </tr>
    <tr>
      <td>11月02日</td><td>600519</td><td>贵州茅台</td><td>增持</td><td>调高</td>
      <td>群益证券(香港)</td><td>1514.02</td><td>1,610.00</td><td>6%</td>
      <td><a class="viewzy" href="/free/viewzy/index/seq/8650000/stockCode/600519">查看</a></td>
    </tr>
    <tr>
      <td>12月30日</td><td>600519</td><td>贵州茅台</td><td>跑赢行业</td><td>首次</td>
      <td>中金公司</td><td>1514.02</td><td>--</td><td>--</td>
      <td></td>
    </tr>
    <tr>
      <td>11月30日</td><td>600519</td><td>贵州茅台</td><td>强推</td><td>维持</td>
      <td>华创证券</td><td>1514.02</td><td>2030.00</td><td>34%</td>
      <td></td>
    </tr>
    <tr><td>bad-date</td><td>600519</td><td>贵州茅台</td><td>买入</td><td>维持</td><td>无效机构</td><td>1</td><td>--</td><td>--</td><td></td></tr>
  </tbody>
</table>
<div class="page"><a href="/free/jgpj/index/stockCode/600519/ctime/-12/pageNum/9/curPage/1">1</a><a href="/free/jgpj/index/stockCode/600519/ctime/-12/pageNum/9/curPage/2">2</a></div>
</body></html>`;

describe('同花顺A股机构评级适配器', () => {
  it('builds URL and reads total pages from pagination links', () => {
    expect(thsCnRatingUrl('SH600519')).toBe('https://vis.10jqka.com.cn/free/jgpj/index/stockCode/600519');
    expect(parseThsCnTotalPages(CN_FIXTURE_HTML)).toBe(9);
    expect(parseThsCnTotalPages('<html></html>')).toBe(1);
    expect(mapThsCnRatingChange('维持')).toBe('maintain');
    expect(mapThsCnRatingChange('调高')).toBe('upgrade');
    expect(mapThsCnRatingChange('调低')).toBe('downgrade');
    expect(mapThsCnRatingChange('首次')).toBe('initiate');
    expect(mapThsCnRatingChange('--')).toBe('unknown');
  });

  it('parses CN rating rows with year inference, target price and stable event ids', () => {
    const events = parseThsCnRatingHtml('600519', CN_FIXTURE_HTML, new Date('2026-12-16T12:00:00+08:00'));
    expect(events).toHaveLength(4);
    expect(events.every((e) => e.source === 'thsc' && e.market === 'CN' && e.symbol === '600519' && e.currency === 'CNY')).toBe(true);

    const hc = events.find((e) => e.brokerName === '华创证券')!;
    expect(hc.publishDate).toBe('2026-11-30');
    expect(hc.rating).toBe('强推');
    expect(hc.ratingChange).toBe('maintain');
    expect(hc.targetPrice).toBe(2030);
    expect(hc.title).toContain('A股机构评级：强推（维持）');
    expect(hc.title).toContain('目标价 2030.00 元');
    expect(hc.reportUrl).toBe('https://vis.10jqka.com.cn/free/viewzy/index/seq/8684880/stockCode/600519');
    expect(hc.pdfUrl).toBeNull();
    expect(hc.eventUid).toMatch(/^thsc:600519:[0-9a-f]{12}$/);

    const zy = events.find((e) => e.brokerName === '中邮证券')!;
    expect(zy.publishDate).toBe('2026-11-19');
    expect(zy.ratingChange).toBe('unknown');
    expect(zy.targetPrice).toBeNull();

    const qy = events.find((e) => e.brokerName === '群益证券(香港)')!;
    expect(qy.ratingChange).toBe('upgrade');
    expect(qy.targetPrice).toBe(1610);

    // 12月30日 is later than 2026-12-16 → belongs to the previous year within the 1-year window
    const zj = events.find((e) => e.brokerName === '中金公司')!;
    expect(zj.publishDate).toBe('2025-12-30');
    expect(zj.ratingChange).toBe('initiate');
    expect(zj.reportUrl).toBe('https://vis.10jqka.com.cn/free/jgpj/index/stockCode/600519');
  });

  it('dedupes CN THS ratings against existing EastMoney report rows including (香港) suffix', () => {
    const db = createDatabase(':memory:', true);
    const events = parseThsCnRatingHtml('600519', CN_FIXTURE_HTML, new Date('2026-12-16T12:00:00+08:00'));
    upsertBrokerEvents(db, [
      {
        eventUid: 'em:600519:hc:2026-11-30',
        market: 'CN',
        symbol: '600519',
        brokerName: '华创证券股份有限公司',
        publishDate: '2026-11-30',
        title: '东财研报',
        rating: '强推',
        ratingChange: 'maintain',
        targetPrice: 2030,
        currency: 'CNY',
        source: 'eastmoney_report',
      },
      {
        eventUid: 'em:600519:qy:2026-11-02',
        market: 'CN',
        symbol: '600519',
        brokerName: '群益证券',
        publishDate: '2026-11-02',
        title: '东财研报',
        rating: '增持',
        ratingChange: 'maintain',
        currency: 'CNY',
        source: 'eastmoney_report',
      },
    ]);
    const fresh = filterNewBrokerEventsByDateBroker(db, events);
    expect(new Set(fresh.map((e) => e.brokerName))).toEqual(new Set(['中金公司', '中邮证券']));
  });
});
