import { describe, expect, it } from 'vitest';
import {
  extractEastMoneyResearchers,
  mapEastMoneyRatingChange,
  parseEastMoneyAnalystRows,
  parseEastMoneyConsensusRows,
  parseEastMoneyHkOrgRatingRows,
  parseEastMoneyReportRows,
} from '../src/server/adapters/eastmoney.js';

describe('EastMoney A-share parsers', () => {
  it('parses RPT_WEB_RESPREDICT rows with actual/forecast years and target prices', () => {
    const { stocks, forecasts } = parseEastMoneyConsensusRows(
      [
        {
          SECUCODE: '600519.SH',
          SECURITY_CODE: '600519',
          SECURITY_NAME_ABBR: '贵州茅台',
          INDUSTRY_BOARD: '白酒Ⅱ',
          RATING_ORG_NUM: 43,
          RATING_BUY_NUM: 34,
          RATING_ADD_NUM: 9,
          YEAR1: 2025,
          YEAR_MARK1: 'A',
          EPS1: 65.85,
          YEAR2: 2026,
          YEAR_MARK2: 'E',
          EPS2: 66.9,
          YEAR3: 2027,
          YEAR_MARK3: 'E',
          EPS3: 70.82,
          DEC_AIMPRICEMAX: 1785.75,
          DEC_AIMPRICEMIN: 1556,
        },
      ],
      '2026-12-14'
    );

    expect(stocks).toHaveLength(1);
    expect(stocks[0].secucode).toBe('600519.SH');
    expect(stocks[0].industry).toBe('白酒Ⅱ');

    const fy2025 = forecasts.find((f) => f.fiscalYear === 2025 && f.metric === 'eps');
    const fy2026 = forecasts.find((f) => f.fiscalYear === 2026 && f.metric === 'eps');
    const tpMean = forecasts.find((f) => f.metric === 'target_price_mean');

    expect(fy2025?.isActual).toBe(true);
    expect(fy2026?.isActual).toBe(false);
    expect(fy2026?.analystCount).toBe(43);
    expect(tpMean?.value).toBeCloseTo(1670.88, 2);
  });

  it('parses EastMoney individual broker reports (Route A) and maps ratingChange enums', () => {
    expect(mapEastMoneyRatingChange(0)).toBe('initiate');
    expect(mapEastMoneyRatingChange(1)).toBe('upgrade');
    expect(mapEastMoneyRatingChange(2)).toBe('downgrade');
    expect(mapEastMoneyRatingChange(3)).toBe('maintain');

    const events = parseEastMoneyReportRows([
      {
        title: '三季度业绩创新高',
        stockName: '寒武纪',
        stockCode: '688256',
        orgSName: '国信证券',
        publishDate: '2026-12-14 00:00:00.000',
        infoCode: 'AP202612141832705997',
        predictThisYearEps: '9.01',
        predictNextYearEps: '19.82',
        predictNextTwoYearEps: '36.81',
        emRatingName: '增持',
        ratingChange: 1,
        indvAimPriceT: '850',
        attachPages: 8,
        author: ['11000214820.蔡雪昱', '11000999999.张三'],
      },
    ]);

    expect(events).toHaveLength(1);
    expect(events[0].eventUid).toBe('em:AP202612141832705997');
    expect(events[0].ratingChange).toBe('upgrade');
    expect(events[0].epsForecast).toBeCloseTo(9.01, 2);
    expect(events[0].epsFy2).toBeCloseTo(19.82, 2);
    expect(events[0].epsFy3).toBeCloseTo(36.81, 2);
    expect(events[0].targetPrice).toBe(850);
    expect(events[0].pdfUrl).toBe('https://pdf.dfcfw.com/pdf/H3_AP202612141832705997_1.pdf');
    expect(events[0].attachPages).toBe(8);
    expect(events[0].researchers).toEqual([
      { id: '11000214820', name: '蔡雪昱' },
      { id: '11000999999', name: '张三' },
    ]);
  });

  it('extracts researchers fallback from researcher + authorID fields', () => {
    const res = extractEastMoneyResearchers({
      researcher: '李明, 王芳',
      authorID: ['110001', '110002'],
    });
    expect(res).toEqual([
      { id: '110001', name: '李明' },
      { id: '110002', name: '王芳' },
    ]);
  });

  it('parses EastMoney HK mainland broker ratings (RPT_HKPCF10_INFO_ORGRATING)', () => {
    const events = parseEastMoneyHkOrgRatingRows(
      [
        {
          SECUCODE: '00700.HK',
          SECURITY_CODE: '00700',
          SECURITY_NAME_ABBR: '腾讯控股',
          ORG_CODE: '800001',
          ORG_NAME: '华源证券股份有限公司',
          RATING_NAME: '买入',
          PRE_RATING_NAME: '增持',
          TARGET_PRICE: 620.5,
          PUBLISH_DATE: '2026-12-10 00:00:00',
        },
        {
          SECUCODE: '01357.HK',
          SECURITY_CODE: '01357',
          SECURITY_NAME_ABBR: '美图公司',
          ORG_CODE: '800002',
          ORG_NAME: '国海证券股份有限公司',
          RATING_NAME: '买入',
          PRE_RATING_NAME: null,
          TARGET_PRICE: null,
          PUBLISH_DATE: '2026-12-08 00:00:00',
        },
      ],
      '00700'
    );

    expect(events).toHaveLength(2);
    expect(events[0].source).toBe('eastmoney_hk_rating');
    expect(events[0].brokerName).toBe('华源证券');
    expect(events[0].ratingChange).toBe('upgrade');
    expect(events[0].targetPrice).toBeCloseTo(620.5, 2);
    expect(events[1].symbol).toBe('01357');
    expect(events[1].brokerName).toBe('国海证券');
    expect(events[1].ratingChange).toBe('initiate');
  });

  it('parses EastMoney analyst profile & multi-year career history', () => {
    const parsed = parseEastMoneyAnalystRows([
      {
        ANALYST_CODE: '11000214820',
        ANALYST_NAME: '蔡雪昱',
        TRADE_DATE: '2026-12-14 00:00:00',
        YEAR: '2026',
        ORG_NAME: '中邮证券',
        INDUSTRY_NAME: '食品饮料',
        INDEX_VALUE: 470.33,
        YEAR_YIELD: -6.06,
        YIELD_3: -2.1,
        YIELD_6: 1.5,
        YIELD_12: -4.2,
        SECURITY_COUNT: 18,
        SECURITY_CODE: '600519',
        SECURITY_NAME_ABBR: '贵州茅台',
        NEWEST_STOCK_RATING: '买入',
      },
      {
        ANALYST_CODE: '11000214820',
        ANALYST_NAME: '蔡雪昱',
        TRADE_DATE: '2022-12-30 00:00:00',
        YEAR: '2022',
        ORG_NAME: '方正证券',
        INDUSTRY_NAME: '食品饮料',
        INDEX_VALUE: 610.5,
        YEAR_YIELD: 12.4,
        SECURITY_COUNT: 22,
      },
    ]);

    expect(parsed).not.toBeNull();
    expect(parsed!.profile.name).toBe('蔡雪昱');
    expect(parsed!.profile.orgName).toBe('中邮证券');
    expect(parsed!.profile.newestStockCode).toBe('600519');
    expect(parsed!.history).toHaveLength(2);
    expect(parsed!.history[0].year).toBe('2026');
    expect(parsed!.history[1].orgName).toBe('方正证券');
  });
});
