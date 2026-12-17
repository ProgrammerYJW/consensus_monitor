/**
 * Command registry: single source of truth for command names, Chinese
 * annotations, flag definitions and value labels. Used by the parser,
 * completion popup, live hint line, /help handler and docs/TUI.md.
 */

export type FlagType = 'string' | 'number' | 'enum' | 'boolean';

export interface FlagDef {
  /** flag name without leading dashes, e.g. "window" for --window */
  name: string;
  /** Chinese annotation shown in the completion popup / hint line */
  description: string;
  type: FlagType;
  /** allowed values for enum flags */
  values?: string[];
  /** Chinese label for each enum value */
  valueDescriptions?: Record<string, string>;
  /** placeholder shown in usage, e.g. <关键词> */
  placeholder?: string;
  /** default value label (documentation only; handlers apply real defaults) */
  defaultValue?: string;
}

export interface PositionalDef {
  /** e.g. "<关键词>" */
  name: string;
  description: string;
  required?: boolean;
  variadic?: boolean;
  suggestions?: Array<{ value: string; description: string }>;
}

export interface CommandDef {
  name: string;
  summary: string;
  usage: string;
  flags: FlagDef[];
  positionals?: PositionalDef[];
  examples: string[];
  group: '查询' | '数据操作' | '系统';
}

const MARKET_FLAG: FlagDef = {
  name: 'market',
  description: '市场范围',
  type: 'enum',
  values: ['ALL', 'CN', 'HK', 'US'],
  valueDescriptions: { ALL: '全部市场', CN: 'A 股（沪/深/北）', HK: '港股', US: '美股' },
  defaultValue: 'ALL',
};

const WINDOW_FLAG: FlagDef = {
  name: 'window',
  description: '一致预期变动的观察窗口',
  type: 'enum',
  values: ['1', '7', '30'],
  valueDescriptions: { '1': '今日（对比上一快照日）', '7': '近 7 日', '30': '近 30 日' },
  defaultValue: '1',
};

const SCOPE_FLAG: FlagDef = {
  name: 'scope',
  description: '统计范围（关注池标的绕过机构数/幅度门槛）',
  type: 'enum',
  values: ['all', 'watchlist'],
  valueDescriptions: { all: '全市场', watchlist: '仅关注池' },
  defaultValue: 'all',
};

const PAGE_FLAG: FlagDef = {
  name: 'page',
  description: '使用内置分页器查看结果（空格/回车翻页，q 返回输入框）',
  type: 'boolean',
};

const FY_FLAG: FlagDef = {
  name: 'fy',
  description: '预测财年，如 2026（默认当前财年）',
  type: 'number',
  placeholder: '<YYYY>',
};

export const COMMANDS: CommandDef[] = [
  {
    name: 'help',
    group: '系统',
    summary: '查看全部命令，或某条命令的详细中文用法',
    usage: '/help [命令]',
    positionals: [
      {
        name: '[命令]',
        description: '要查看详情的命令名（不带 /）',
        suggestions: [],
      },
    ],
    flags: [],
    examples: ['/help', '/help radar'],
  },
  {
    name: 'search',
    group: '查询',
    summary: '搜索股票：本地库与东财在线建议合并（代码 / 名称 / 行业 / 拼音）',
    usage: '/search <关键词> [--market ALL|CN|HK|US]',
    positionals: [
      {
        name: '<关键词>',
        description: '股票代码、名称或行业关键词，例如 600519、茅台、半导体',
        required: true,
        variadic: true,
      },
    ],
    flags: [MARKET_FLAG],
    examples: ['/search 茅台', '/search 00700 --market HK', '/search 半导体 --market CN'],
  },
  {
    name: 'stock',
    group: '查询',
    summary: '个股档案：多财年一致预期、评级分布、目标价、净利润/股价走势图（←/→ 切换）、近期变动与逐券商研报（默认全部并分页）',
    usage: '/stock <股票代码或证券简称> [--changes 5] [--events 0]',
    positionals: [
      {
        name: '<股票代码或证券简称>',
        description: '股票代码（600519、SH600519、00700、AAPL、CN:600519 等），或完整的证券简称',
        required: true,
      },
    ],
    flags: [
      {
        name: 'changes',
        description: '展示最近 N 条一致预期变动记录',
        type: 'number',
        placeholder: '<N>',
        defaultValue: '5',
      },
      {
        name: 'events',
        description:
          '券商研报 / 评级事件展示条数（默认 0=全部，自动分页；走势图有多个模式时用 Shift+←/→ 翻页，否则 ←/→ 翻页；填正整数仅显示最近 N 条）',
        type: 'number',
        placeholder: '<N>',
        defaultValue: '0',
      },
    ],
    examples: ['/stock 600519', '/stock 贵州茅台', '/stock 00700 --events 10', '/stock AAPL'],
  },
  {
    name: 'radar',
    group: '查询',
    summary: '一致预期异动榜：按一致预期 EPS 变动幅度排序（1/7/30 日窗口；首日自动显示基线总览）',
    usage:
      '/radar [--window 1|7|30] [--market ALL|CN|HK|US] [--scope all|watchlist] [--dir all|up|down] [--min-analysts 3] [--min-delta 2] [--fy YYYY] [--search 词] [--sort delta] [--limit 50] [--page]',
    flags: [
      WINDOW_FLAG,
      MARKET_FLAG,
      SCOPE_FLAG,
      {
        name: 'dir',
        description: '变动方向筛选',
        type: 'enum',
        values: ['all', 'up', 'down'],
        valueDescriptions: { all: '全部方向', up: '仅上调', down: '仅下调' },
        defaultValue: 'all',
      },
      {
        name: 'min-analysts',
        description: '覆盖机构数下限（仅作用于全市场，关注池标的无门槛）',
        type: 'number',
        placeholder: '<N>',
        defaultValue: '3',
      },
      {
        name: 'min-delta',
        description: '变动幅度下限，单位 %（仅作用于全市场）',
        type: 'number',
        placeholder: '<PCT>',
        defaultValue: '2',
      },
      FY_FLAG,
      {
        name: 'search',
        description: '在代码 / 名称 / 行业中包含指定关键词',
        type: 'string',
        placeholder: '<词>',
      },
      {
        name: 'sort',
        description: '结果排序方式',
        type: 'enum',
        values: ['delta', 'analysts', 'pe', 'upside', 'code', 'mcap'],
        valueDescriptions: {
          delta: '按变动幅度绝对值（默认）',
          analysts: '按覆盖机构数从多到少',
          pe: '按 PE一致预期 从低到高',
          upside: '按目标价空间从高到低',
          code: '按股票代码从小到大',
          mcap: '按总市值从大到小',
        },
        defaultValue: 'delta',
      },
      {
        name: 'limit',
        description: '最多展示的行数',
        type: 'number',
        placeholder: '<N>',
        defaultValue: '50',
      },
      PAGE_FLAG,
    ],
    examples: [
      '/radar',
      '/radar --window 7 --market CN --scope watchlist',
      '/radar --window 1 --dir up --min-delta 3 --sort upside',
      '/radar --fy 2027 --search 半导体 --page',
    ],
  },
  {
    name: 'events',
    group: '查询',
    summary: '券商最新动态流：评级变动、预测 EPS、目标价与研报标题（标题完整显示，可鼠标点击打开原文）',
    usage:
      '/events [--market ALL|CN|HK|US] [--scope all|watchlist] [--rating all|upgrade|downgrade|initiate|maintain] [--search 词] [--limit 30] [--page]',
    flags: [
      MARKET_FLAG,
      SCOPE_FLAG,
      {
        name: 'rating',
        description: '评级变动类型筛选',
        type: 'enum',
        values: ['all', 'upgrade', 'downgrade', 'initiate', 'maintain'],
        valueDescriptions: {
          all: '全部类型',
          upgrade: '评级上调',
          downgrade: '评级下调',
          initiate: '首次覆盖',
          maintain: '维持评级',
        },
        defaultValue: 'all',
      },
      {
        name: 'search',
        description: '在代码 / 名称 / 券商 / 标题中搜索',
        type: 'string',
        placeholder: '<词>',
      },
      {
        name: 'limit',
        description: '最多展示的行数',
        type: 'number',
        placeholder: '<N>',
        defaultValue: '30',
      },
      PAGE_FLAG,
    ],
    examples: ['/events', '/events --rating upgrade --market CN', '/events --scope watchlist --search 茅台'],
  },
  {
    name: 'watch',
    group: '数据操作',
    summary: '关注池管理：查看分组与清单、加票（add）、删票（rm）',
    usage: '/watch [list | add <代码...> [--group 名称] | rm <ID>]',
    positionals: [
      {
        name: '<子命令>',
        description: 'list 查看（默认）；add 添加股票；rm 删除关注记录',
        suggestions: [
          { value: 'list', description: '查看关注池分组与清单' },
          { value: 'add', description: '向关注池添加股票代码（可多个）' },
          { value: 'rm', description: '按关注记录 ID 删除标的' },
        ],
      },
      {
        name: '<参数>',
        description: 'add 时为股票代码（如 600519 00700 AAPL）；rm 时为记录 ID（见 /watch 输出）',
        variadic: true,
      },
    ],
    flags: [
      {
        name: 'group',
        description: 'add 时的目标分组名（默认写入第一个分组）',
        type: 'string',
        placeholder: '<名称>',
      },
    ],
    examples: ['/watch', '/watch add 600519 00700 --group 重点跟踪', '/watch rm 12'],
  },
  {
    name: 'sync',
    group: '数据操作',
    summary: '触发一次一致预期同步（复用 Web 端同步引擎），实时显示阶段与进度',
    usage: '/sync [--market all | cn,hk,us]',
    flags: [
      {
        name: 'market',
        description: '要同步的市场：all 按配置启用市场，或逗号分隔 cn,hk,us',
        type: 'string',
        placeholder: '<all|cn,hk,us>',
        defaultValue: 'all',
      },
    ],
    examples: ['/sync', '/sync --market cn', '/sync --market cn,hk'],
  },
  {
    name: 'export',
    group: '数据操作',
    summary: '将异动榜与研报动态导出为本地文件（CSV / Markdown / JSON）',
    usage:
      '/export [--format md|csv|json] [--window 1|7|30] [--market ALL|CN|HK|US] [--scope all|watchlist] [--fy YYYY] [--out 路径]',
    flags: [
      {
        name: 'format',
        description: '导出文件格式',
        type: 'enum',
        values: ['md', 'csv', 'json'],
        valueDescriptions: { md: 'Markdown 日报', csv: 'CSV 表格（带 BOM，可直接用 Excel 打开）', json: 'JSON 完整数据' },
        defaultValue: 'md',
      },
      WINDOW_FLAG,
      MARKET_FLAG,
      SCOPE_FLAG,
      FY_FLAG,
      {
        name: 'out',
        description: '输出文件路径（默认写入 exports/ 目录并按日期自动命名）',
        type: 'string',
        placeholder: '<路径>',
      },
    ],
    examples: ['/export', '/export --format csv --window 7', '/export --format md --out exports/today.md'],
  },
  {
    name: 'index',
    group: '查询',
    summary: '查询项目内置核心指数的当前成分股与权重（20 个 A股 / 港股 / 美股指数；长表自动分页）',
    usage: '/index [指数名称] [--market CN|HK|US] [--sort weight|code|name] [--limit N]',
    positionals: [
      {
        name: '[指数名称]',
        description: '指数名称（可省略查看全部，如 沪深300、恒生科技指数、标普500）',
        suggestions: [
          { value: '上证50', description: 'A股 · 上证50 成分股与权重' },
          { value: '沪深300', description: 'A股 · 沪深300 成分股与权重' },
          { value: '中证500', description: 'A股 · 中证500 成分股与权重' },
          { value: '中证1000', description: 'A股 · 中证1000 成分股与权重' },
          { value: '科创50', description: 'A股 · 科创50 成分股与权重' },
          { value: '科创100', description: 'A股 · 科创100 成分股与权重' },
          { value: '科创综指', description: 'A股 · 科创综指 成分股与权重' },
          { value: '创业板指', description: 'A股 · 创业板指 成分股与权重' },
          { value: '深证100', description: 'A股 · 深证100 成分股与权重' },
          { value: '北证50', description: 'A股 · 北证50 成分股与权重' },
          { value: '深证成指', description: 'A股 · 深证成指 成分股与权重' },
          { value: '上证指数', description: 'A股 · 上证指数 成分股与权重' },
          { value: '恒生指数', description: '港股 · 恒生指数 成分股与权重' },
          { value: '恒生科技指数', description: '港股 · 恒生科技指数 成分股与权重' },
          { value: '恒生中国企业指数', description: '港股 · 恒生中国企业指数 成分股与权重' },
          { value: '恒生生物医药指数', description: '港股 · 恒生生物医药指数 成分股与权重' },
          { value: '道指', description: '美股 · 道指 成分股与权重' },
          { value: '标普500', description: '美股 · 标普500 成分股与权重' },
          { value: '纳斯达克100指数', description: '美股 · 纳斯达克100指数 成分股与权重' },
          { value: '纳指', description: '美股 · 纳指成分股（暂无公开逐股权重）' },
        ],
      },
    ],
    flags: [
      {
        name: 'market',
        description: '限定市场（可选，默认全部市场）',
        type: 'enum',
        values: ['CN', 'HK', 'US'],
        valueDescriptions: { CN: 'A 股', HK: '港股', US: '美股' },
      },
      {
        name: 'sort',
        description: '成分股排序方式',
        type: 'enum',
        values: ['weight', 'code', 'name'],
        valueDescriptions: { weight: '按权重从高到低（默认）', code: '按代码升序', name: '按名称排序' },
        defaultValue: 'weight',
      },
      { name: 'limit', description: '最多展示的成分股行数（默认全部，超过一页自动分页）', type: 'number', placeholder: '<N>' },
    ],
    examples: ['/index', '/index 沪深300', '/index 中证500 --limit 30', '/index 标普500 --sort weight'],
  },
  {
    name: 'financial',
    group: '查询',
    summary: '公司财务报表：利润表 / 资产负债表 / 现金流量表（先选表 → 选报告期 → 利润表/现金流量表可选累计或单期）',
    usage: '/financial <股票代码或证券简称> [--statement income|balance|cashflow] [--period YYYY-MM-DD] [--view cumulative|single]',
    positionals: [
      {
        name: '<股票代码或证券简称>',
        description: '股票代码（600519、00700 等）或完整的证券简称',
        required: true,
      },
    ],
    flags: [
      {
        name: 'statement',
        description: '报表类型（省略则进入交互选择）',
        type: 'enum',
        values: ['income', 'balance', 'cashflow'],
        valueDescriptions: { income: '利润表', balance: '资产负债表', cashflow: '现金流量表' },
      },
      {
        name: 'period',
        description: '报告期截止日（省略则进入交互选择）',
        type: 'string',
        placeholder: '<YYYY-MM-DD>',
      },
      {
        name: 'view',
        description: '口径（仅利润表 / 现金流量表有效）',
        type: 'enum',
        values: ['cumulative', 'single'],
        valueDescriptions: {
          cumulative: '本财年截止这一期（累计）',
          single: '单独看这一期（按披露频率自动推算）',
        },
        defaultValue: 'cumulative',
      },
    ],
    examples: [
      '/financial 00700',
      '/financial 贵州茅台',
      '/financial 600519 --statement income --period 2025-12-31',
      '/financial 00700 --statement cashflow --period 2025-12-31 --view single',
    ],
  },
  {
    name: 'doctor',
    group: '系统',
    summary: '检测各市场数据源连通性（东财 / etnet / 腾讯行情 / 美股模块）',
    usage: '/doctor',
    flags: [],
    examples: ['/doctor'],
  },
  {
    name: 'analyst',
    group: '查询',
    summary: '卖方分析师档案：历年业绩、分析师指数与近期研报',
    usage: '/analyst <姓名或分析师编号>',
    positionals: [
      {
        name: '<姓名或编号>',
        description: '分析师姓名（如 刘畅）或东财分析师编号（纯数字）',
        required: true,
        variadic: true,
      },
    ],
    flags: [],
    examples: ['/analyst 刘畅', '/analyst 10456789'],
  },
  {
    name: 'config',
    group: '系统',
    summary: '只读查看当前配置：调度、过滤阈值、市场开关、Webhook 与界面设置',
    usage: '/config',
    flags: [],
    examples: ['/config'],
  },
  {
    name: 'clear',
    group: '系统',
    summary: '清空当前会话的输出区',
    usage: '/clear',
    flags: [],
    examples: ['/clear'],
  },
  {
    name: 'quit',
    group: '系统',
    summary: '退出 TUI（等价于 Ctrl+C）',
    usage: '/quit',
    flags: [],
    examples: ['/quit'],
  },
];

export function getCommand(name: string): CommandDef | undefined {
  const clean = name.trim().replace(/^\//, '').toLowerCase();
  return COMMANDS.find((c) => c.name === clean);
}

export function getFlag(def: CommandDef, name: string): FlagDef | undefined {
  return def.flags.find((f) => f.name === name);
}

export function formatFlagValues(flag: FlagDef): string {
  if (!flag.values) return '';
  return flag.values
    .map((v) => (flag.valueDescriptions?.[v] ? `${v}=${flag.valueDescriptions[v]}` : v))
    .join(' · ');
}

export function describeFlag(flag: FlagDef): string {
  const parts = [flag.description];
  if (flag.values) parts.push(`可选：${flag.values.join(' | ')}`);
  if (flag.defaultValue) parts.push(`默认 ${flag.defaultValue}`);
  return parts.join('；');
}
