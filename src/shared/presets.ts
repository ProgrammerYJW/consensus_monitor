import type { Market } from './types.js';

export interface PresetStock {
  market: Market;
  symbol: string;
  name: string;
  industry: string;
}

/**
 * Default 30 core Hong Kong stocks (HSI / HSTECH bellwethers) so HK monitoring
 * works out-of-the-box in ~6–10 seconds without scanning all 2,600 HK listings.
 */
export const DEFAULT_HK_CORE_STOCKS: PresetStock[] = [
  { market: 'HK', symbol: '00700', name: '腾讯控股', industry: '互联网科技' },
  { market: 'HK', symbol: '09988', name: '阿里巴巴-W', industry: '互联网科技' },
  { market: 'HK', symbol: '03690', name: '美团-W', industry: '互联网科技' },
  { market: 'HK', symbol: '01810', name: '小米集团-W', industry: '消费电子' },
  { market: 'HK', symbol: '09618', name: '京东集团-SW', industry: '互联网科技' },
  { market: 'HK', symbol: '09999', name: '网易-S', industry: '互联网科技' },
  { market: 'HK', symbol: '01024', name: '快手-W', industry: '互联网科技' },
  { market: 'HK', symbol: '09888', name: '百度集团-SW', industry: '互联网科技' },
  { market: 'HK', symbol: '00981', name: '中芯国际', industry: '半导体' },
  { market: 'HK', symbol: '09961', name: '携程集团-S', industry: '在线旅游' },
  { market: 'HK', symbol: '01211', name: '比亚迪股份', industry: '新能源汽车' },
  { market: 'HK', symbol: '02015', name: '理想汽车-W', industry: '新能源汽车' },
  { market: 'HK', symbol: '09868', name: '小鹏汽车-W', industry: '新能源汽车' },
  { market: 'HK', symbol: '00175', name: '吉利汽车', industry: '汽车' },
  { market: 'HK', symbol: '00388', name: '香港交易所', industry: '金融服务' },
  { market: 'HK', symbol: '00005', name: '汇丰控股', industry: '银行' },
  { market: 'HK', symbol: '01299', name: '友邦保险', industry: '保险' },
  { market: 'HK', symbol: '02318', name: '中国平安', industry: '保险' },
  { market: 'HK', symbol: '03968', name: '招商银行', industry: '银行' },
  { market: 'HK', symbol: '00941', name: '中国移动', industry: '电信运营' },
  { market: 'HK', symbol: '00883', name: '中国海洋石油', industry: '石油石化' },
  { market: 'HK', symbol: '01088', name: '中国神华', industry: '煤炭' },
  { market: 'HK', symbol: '02899', name: '紫金矿业', industry: '有色金属' },
  { market: 'HK', symbol: '09992', name: '泡泡玛特', industry: '新消费' },
  { market: 'HK', symbol: '02020', name: '安踏体育', industry: '运动服饰' },
  { market: 'HK', symbol: '09633', name: '农夫山泉', industry: '食品饮料' },
  { market: 'HK', symbol: '06690', name: '海尔智家', industry: '家用电器' },
  { market: 'HK', symbol: '02269', name: '药明生物', industry: '医药生物' },
  { market: 'HK', symbol: '01801', name: '信达生物', industry: '医药生物' },
  { market: 'HK', symbol: '02382', name: '舜宇光学科技', industry: '光学光电' },
];

export const DEFAULT_US_SAMPLE_STOCKS: PresetStock[] = [
  { market: 'US', symbol: 'AAPL', name: 'Apple', industry: 'Technology' },
  { market: 'US', symbol: 'MSFT', name: 'Microsoft', industry: 'Technology' },
  { market: 'US', symbol: 'NVDA', name: 'NVIDIA', industry: 'Semiconductors' },
  { market: 'US', symbol: 'GOOGL', name: 'Alphabet', industry: 'Internet' },
  { market: 'US', symbol: 'AMZN', name: 'Amazon', industry: 'Internet' },
  { market: 'US', symbol: 'META', name: 'Meta Platforms', industry: 'Internet' },
  { market: 'US', symbol: 'TSLA', name: 'Tesla', industry: 'Automotive' },
];

export function normalizeSymbol(market: Market, raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/\.(SH|SZ|BJ|HK|US)$/i, '');
  if (market === 'CN') {
    const digits = cleaned.replace(/^(SH|SZ|BJ)/i, '').replace(/\D/g, '');
    return digits.padStart(6, '0');
  }
  if (market === 'HK') {
    const digits = cleaned.replace(/^HK/i, '').replace(/\D/g, '');
    return digits.padStart(5, '0');
  }
  return cleaned.replace(/[^A-Z0-9.-]/g, '');
}

export function inferMarketFromInput(raw: string): { market: Market; symbol: string } | null {
  const s = raw.trim().toUpperCase();
  if (!s) return null;
  if (/^(SH|SZ|BJ)\d{6}$/.test(s) || /^\d{6}\.(SH|SZ|BJ)$/.test(s) || /^\d{6}$/.test(s)) {
    return { market: 'CN', symbol: normalizeSymbol('CN', s) };
  }
  if (/^HK\d{1,5}$/.test(s) || /^\d{1,5}\.HK$/.test(s) || /^\d{1,5}$/.test(s)) {
    return { market: 'HK', symbol: normalizeSymbol('HK', s) };
  }
  if (/^[A-Z][A-Z0-9.-]{0,6}(\.US)?$/.test(s)) {
    return { market: 'US', symbol: normalizeSymbol('US', s) };
  }
  return null;
}
