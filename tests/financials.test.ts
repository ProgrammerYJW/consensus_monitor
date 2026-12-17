import { describe, expect, it } from 'vitest';
import { createDatabase } from '../src/server/db/client.js';
import {
  getCachedFinancialReport,
  listCachedFinancialReports,
  saveFinancialReport,
} from '../src/server/db/repositories.js';
import { cnNumber, parseHkTitlePeriodEnd } from '../src/server/adapters/hkexnews.js';
import { cnSecucode, parseF10Templates } from '../src/server/services/financialsF10.js';
import { filterPeriodsByListingDate, scaleRowsForDisplay, subtractCumulativeRows } from '../src/server/services/financials.js';
import { parseAdjustedReconciliation, parseStatementPages } from '../src/server/services/financialsPdf.js';
import { toSimplified } from '../src/server/services/chinese.js';
import type { FinancialStatementRow } from '../src/shared/financials.js';

describe('HKEXnews title parsing', () => {
  it('parses Chinese-numeral and Arabic period ends', () => {
    expect(cnNumber('二零二六')).toBe(2026);
    expect(cnNumber('九')).toBe(9);
    expect(cnNumber('三十')).toBe(30);
    expect(cnNumber('三十一')).toBe(31);
    expect(parseHkTitlePeriodEnd('截至二零二六年九月三十日止三個月及九個月業績公佈')).toBe('2026-09-30');
    expect(parseHkTitlePeriodEnd('截至2025年12月31日止年度全年業績公佈')).toBe('2025-12-31');
    expect(parseHkTitlePeriodEnd('INTERIM RESULTS FOR THE SIX MONTHS ENDED 30 JUNE 2026')).toBe(
      '2026-06-30'
    );
    expect(parseHkTitlePeriodEnd('2025 年報')).toBeNull();
  });
});

describe('A-share F10 helpers', () => {
  it('maps stock codes to EastMoney secucodes', () => {
    expect(cnSecucode('600519')).toBe('600519.SH');
    expect(cnSecucode('000001')).toBe('000001.SZ');
    expect(cnSecucode('300750')).toBe('300750.SZ');
    expect(cnSecucode('830799')).toBe('830799.BJ');
    expect(cnSecucode('920002')).toBe('920002.BJ');
    expect(cnSecucode('600519.SH')).toBe('600519.SH');
  });

  it('filters out report periods that ended before the listing date', () => {
    const mk = (periodEnd: string) => ({
      periodEnd,
      periodType: 'annual' as const,
      periodLabel: `${periodEnd.slice(0, 4)}年报`,
      fiscalYear: Number(periodEnd.slice(0, 4)),
      currency: 'HKD',
      unitLabel: '百万元',
      announcementTitle: null,
      announcementUrl: null,
      pdfUrl: null,
      cached: false,
      source: 'eastmoney_hk_f10',
    });
    const periods = [mk('2026-06-30'), mk('2025-12-31'), mk('2024-12-31'), mk('2023-12-31')];
    expect(filterPeriodsByListingDate(periods, '2025-03-03').map((p) => p.periodEnd)).toEqual([
      '2026-06-30',
      '2025-12-31',
    ]);
    expect(filterPeriodsByListingDate(periods, '2025-12-31').map((p) => p.periodEnd)).toEqual([
      '2026-06-30',
      '2025-12-31',
    ]);
    // Unknown listing date keeps every period untouched.
    expect(filterPeriodsByListingDate(periods, null)).toHaveLength(4);
    expect(filterPeriodsByListingDate(periods, '')).toHaveLength(4);
  });

  it('extracts ordered Chinese line items and fields from F10 templates', () => {
    const html = `
      <script type="text/template" id="lrb_qy">
        <table><tbody>
          <tr><td class="tips-fieldname-Left font-bold"><span>营业总收入</span></td><td><span>{{formatMoney(value.TOTAL_OPERATE_INCOME)}}</span></td></tr>
          <tr><td class="tips-fieldname-Left pl20"><span>营业收入</span></td><td><span>{{formatMoney(value.OPERATE_INCOME)}}</span></td></tr>
        </tbody></table>
      </script>
      <script type="text/template" id="zcfzb_qy">
        <table><tbody>
          <tr><td class="tips-fieldname-Left pl20"><span>货币资金</span></td><td><span>{{formatMoney(value.MONETARYFUNDS)}}</span></td></tr>
        </tbody></table>
      </script>`;
    const tpl = parseF10Templates(html);
    expect(tpl.income.map((r) => [r.label, r.field, r.indent, r.kind])).toEqual([
      ['营业总收入', 'TOTAL_OPERATE_INCOME', 0, 'subtotal'],
      ['营业收入', 'OPERATE_INCOME', 1, 'item'],
    ]);
    expect(tpl.balance[0]).toMatchObject({ label: '货币资金', field: 'MONETARYFUNDS', indent: 1 });
    expect(tpl.cashflow).toEqual([]);
  });
});

describe('HK statement page geometry and heading handling', () => {
  function fakePage(number: number, lines: Array<{ y: number; tokens: Array<[string, number, number]> }>): any {
    const parsed = lines.map(({ y, tokens }) => {
      const toks = tokens.map(([str, x, w]) => ({ str, x, y, w }));
      return { page: number, y, tokens: toks, text: tokens.map(([s]) => s).join(' '), x0: tokens[0]?.[1] ?? 0 };
    });
    return { number, width: 600, height: 800, lines: parsed };
  }

  it('detects per-page shifted value columns (e.g. continuation pages with a narrower table)', () => {
    const p1 = fakePage(1, [
      { y: 100, tokens: [['简明综合收益表', 50, 70]] },
      { y: 90, tokens: [['2026', 430, 20], ['年', 450, 9], ['2025', 510, 20], ['年', 530, 9]] },
      { y: 80, tokens: [['收入', 40, 20], ['100', 425, 15], ['90', 505, 15]] },
      { y: 70, tokens: [['成本', 40, 20], ['80', 425, 15], ['70', 505, 15]] },
    ]);
    const p2 = fakePage(2, [
      { y: 90, tokens: [['2026', 410, 20], ['年', 430, 9], ['2025', 490, 20], ['年', 510, 9]] },
      { y: 80, tokens: [['利润', 40, 20], ['50', 405, 15], ['40', 485, 15]] },
      { y: 70, tokens: [['其他', 40, 20], ['30', 405, 15], ['20', 485, 15]] },
    ]);
    const rows = parseStatementPages([p1, p2], 'income');
    expect(rows.filter((r) => r.current != null).map((r) => [r.label, r.current, r.prior])).toEqual([
      ['收入', 100, 90],
      ['成本', 80, 70],
      ['利润', 50, 40],
      ['其他', 30, 20],
    ]);
  });

  it('extracts consolidated columns from PRC GAAP 合并及公司 tables (cols 0/2 of 4)', () => {
    const page = fakePage(1, [
      { y: 100, tokens: [['合并及公司利润表', 50, 120]] },
      { y: 90, tokens: [['项目合并公司合并公司合并公司', 40, 260]] },
      { y: 80, tokens: [['收入', 40, 20], ['100', 285, 15], ['20', 365, 15], ['90', 445, 15], ['10', 525, 15]] },
      { y: 70, tokens: [['成本', 40, 20], ['80', 285, 15], ['15', 365, 15], ['70', 445, 15], ['8', 525, 15]] },
    ]);
    const rows = parseStatementPages([page], 'income');
    expect(rows.find((r) => r.label === '收入')).toMatchObject({ current: 100, prior: 90 });
    expect(rows.find((r) => r.label === '成本')).toMatchObject({ current: 80, prior: 70 });
  });
});

describe('single-period derivation', () => {
  const cur: FinancialStatementRow[] = [
    { label: '收入', noteRef: null, current: 100, prior: 90, indent: 0, kind: 'subtotal' },
    { label: '', noteRef: '2', current: 30, prior: 25, indent: 0, kind: 'subtotal' },
    { label: '新增科目', noteRef: null, current: 5, prior: 4, indent: 1, kind: 'item' },
    { label: '非流动资产', noteRef: null, current: null, prior: null, indent: 0, kind: 'heading' },
  ];
  const prev: FinancialStatementRow[] = [
    { label: '收入', noteRef: null, current: 60, prior: 50, indent: 0, kind: 'subtotal' },
    { label: '', noteRef: '2', current: 10, prior: 8, indent: 0, kind: 'subtotal' },
  ];

  it('subtracts cumulative values and never fabricates missing lines', () => {
    const { rows, missing } = subtractCumulativeRows(cur, prev);
    expect(rows[0]).toMatchObject({ current: 40, prior: 40 });
    // blank-label rows pair by occurrence order, not last-wins
    expect(rows[1]).toMatchObject({ current: 20, prior: 17 });
    expect(rows[2]).toMatchObject({ current: null, prior: null });
    expect(rows[3].kind).toBe('heading');
    expect(missing).toBe(1);
  });
});

describe('display scaling (base currency units)', () => {
  it('scales monetary rows, keeps per-share and share-count rows raw', () => {
    const rows: FinancialStatementRow[] = [
      { label: '收入', noteRef: null, current: 751766, prior: 660257, indent: 0, kind: 'subtotal' },
      { label: '股份數目', noteRef: null, current: 9200, prior: 9100, indent: 0, kind: 'item' },
      {
        label: '本公司權益持有人應佔每股盈利（每股人民幣元）',
        noteRef: null,
        current: null,
        prior: null,
        indent: 0,
        kind: 'heading',
      },
      { label: '－基本', noteRef: '13(a)', current: 24.749, prior: 20.938, indent: 1, kind: 'item' },
    ];
    const scaled = scaleRowsForDisplay(rows, 1e6);
    expect(scaled[0]).toMatchObject({ current: 751766000000, prior: 660257000000, isPerShare: false });
    expect(scaled[1]).toMatchObject({ current: 9200, prior: 9100, isCount: true });
    expect(scaled[3]).toMatchObject({ current: 24.749, prior: 20.938, isPerShare: true });
  });
});

describe('traditional → simplified conversion', () => {
  it('converts HK Traditional line items to Simplified', () => {
    expect(toSimplified('經營活動所得現金流量淨額')).toBe('经营活动所得现金流量净额');
    expect(toSimplified('物業、廠房及設備')).toBe('物业、厂房及设备');
    expect(toSimplified('經調整期內淨虧損（非國際財務報告準則計量）')).toBe(
      '经调整期内净亏损（非国际财务报告准则计量）'
    );
    expect(toSimplified('Revenue 1,234')).toBe('Revenue 1,234');
  });
});

describe('adjusted net profit reconciliation extraction', () => {
  function line(text: string, tokens: Array<[string, number]>): any {
    return {
      page: 1,
      y: 0,
      x0: tokens[0]?.[1] ?? 0,
      text,
      tokens: tokens.map(([str, x]) => ({ str, x, y: 0, w: str.length * 5 })),
    };
  }

  it('reads the reconciliation block from reported loss to adjusted net loss', () => {
    const page = {
      number: 1,
      width: 595,
      height: 842,
      lines: [
        line('非國際財務報告準則計量', [['非國際財務報告準則計量', 57]]),
        line('2026年 2025年', [
          ['2026年', 400],
          ['2025年', 490],
        ]),
        line('期內虧損 (2,071,992) (2,357,852)', [
          ['期內虧損', 57],
          ['(2,071,992)', 400],
          ['(2,357,852)', 490],
        ]),
        line('加：', [['加：', 57]]),
        line('－以權益結算以股份為基礎的薪酬開支 85,764 158,852', [
          ['－以權益結算以股份為基礎的薪酬開支', 57],
          ['85,764', 400],
          ['158,852', 490],
        ]),
        line('經調整期內淨虧損（非國際財務報告準則計量） (1,964,138) (1,751,974)', [
          ['經調整期內淨虧損（非國際財務報告準則計量）', 57],
          ['(1,964,138)', 400],
          ['(1,751,974)', 490],
        ]),
        line('財務狀況主要項目分析', [['財務狀況主要項目分析', 57]]),
      ],
    };
    const { rows, found } = parseAdjustedReconciliation([page as never]);
    expect(found).toBe(true);
    const labels = rows.map((r) => r.label);
    expect(labels).toContain('期內虧損');
    expect(labels).toContain('加：');
    expect(labels.some((l) => l.includes('經調整期內淨虧損'))).toBe(true);
    const total = rows.find((r) => r.label.includes('經調整期內淨虧損'))!;
    expect(total.current).toBe(-1964138);
    expect(total.prior).toBe(-1751974);
    expect(total.kind).toBe('subtotal');
    // next section must not leak into the block
    expect(labels.some((l) => l.includes('財務狀況'))).toBe(false);
  });

  it('ignores single-line summary mentions without a calculation process', () => {
    const page = {
      number: 1,
      width: 595,
      height: 842,
      lines: [
        line('非國際財務報告準則本公司權益', [['非國際財務報告準則本公司權益', 57]]),
        line('持有人應佔盈利 123,788 115,649', [
          ['持有人應佔盈利', 57],
          ['123,788', 400],
          ['115,649', 490],
        ]),
      ],
    };
    expect(parseAdjustedReconciliation([page as never])).toEqual({ rows: [], found: false });
  });
});

describe('financial statement cache', () => {
  it('stores and reads back reports with rows', () => {
    const db = createDatabase(':memory:', true);
    saveFinancialReport(
      db,
      {
        market: 'HK',
        symbol: '00700',
        fiscalYear: 2025,
        periodEnd: '2025-12-31',
        periodType: 'annual',
        periodLabel: '2025年报',
        currency: 'CNY',
        unitLabel: '人民幣百萬元',
        unitScale: 1e6,
        currentLabel: '2025年',
        priorLabel: '2024年',
        announcementTitle: '2025 年報',
        announcementUrl: 'https://www1.hkexnews.hk/x.pdf',
        pdfUrl: 'https://www1.hkexnews.hk/x.pdf',
        publishedAt: '2026-04-09',
        source: 'hkexnews_pdf',
        fetchedAt: new Date().toISOString(),
      },
      [
        {
          statement: 'income',
          rowOrder: 0,
          rowKind: 'subtotal',
          indent: 0,
          label: '收入',
          noteRef: null,
          current: 751766,
          prior: 660257,
        },
      ]
    );
    const got = getCachedFinancialReport(db, 'HK', '00700', '2025-12-31', 'annual');
    expect(got?.announcementUrl).toBe('https://www1.hkexnews.hk/x.pdf');
    expect(got?.rows).toHaveLength(1);
    expect(got?.rows[0]).toMatchObject({ statement: 'income', label: '收入', current: 751766 });
    expect(listCachedFinancialReports(db, 'HK', '00700')).toHaveLength(1);

    // upsert replaces rows
    saveFinancialReport(
      db,
      {
        ...(got as NonNullable<typeof got>),
        fetchedAt: new Date().toISOString(),
      },
      []
    );
    expect(getCachedFinancialReport(db, 'HK', '00700', '2025-12-31', 'annual')?.rows).toHaveLength(0);
  });
});
