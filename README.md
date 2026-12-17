# consensus_monitor

> 本地优先、开源（MIT）的 **A 股 / 港股 / 美股** 机构一致预期（Analyst Consensus）变动监控系统。
> 同时提供 **Web 看板**、**全屏终端界面（TUI）** 与 **命令行（CLI）**，三端共用同一个本地 SQLite 数据库与同一套筛选口径。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6)

---

## 目录

- [核心特性](#核心特性)
- [技术栈](#技术栈)
- [快速开始](#快速开始)
- [使用指南](#使用指南)
- [数据源与口径](#数据源与口径)
- [配置说明](#配置说明)
- [Docker 部署](#docker-部署)
- [项目结构](#项目结构)
- [开发与测试](#开发与测试)
- [合规与免责声明](#合规与免责声明)
- [License](#license)

---

## 核心特性

### 三市场一致预期监控

- **A 股**：东方财富数据中心全市场一致预期（约 2,300+ 家有机构覆盖个股）+ 东方财富个股研报动态流；个股详情按需补采近一年**同花顺机构评级**（补充华创、中信建投、浙商、国泰海通等机构，含评级变化与目标价）。
- **港股**：etnet 经济通综合一致预期（纯利 / EPS / 派息）与逐券商明细；结合东方财富港股 F10 与同花顺港股评级补充机构覆盖。内置 30 只核心港股默认池，开箱即可监控；搜索任意港股进入详情页支持按需抓取。
- **美股（可选）**：默认关闭，可在 Web 设置页确认风险后开启（支持 Yahoo Finance / 代理与 Finnhub Key 备用）；连续探测失败自动降级关闭。

### 异动雷达与降噪

- 支持 **今日 / 近 7 日 / 近 30 日** 变动窗口，按一致预期 EPS 变动幅度排序。
- 全市场默认过滤 `覆盖机构数 ≥ 3` 且 `变动幅度 ≥ 2%`，关注池标的绕过门槛全部展示；阈值可在设置页调整。
- 支持按市场、变动方向、覆盖机构数、变动幅度、预测财年、关键词、排序字段筛选。

### 个股档案与可视化

- 多财年一致预期表：一致预期 EPS、净利润、每股派息、PE 一致预期、覆盖机构数、评级分布与目标价空间。
- 走势图：滚动一致预期归母净利润（TTM）vs 日频收盘价；可切换固定财年或港股收盘价 vs 机构目标价 / 评级节点。
- 打开详情时向腾讯行情抓取一次最新价与昨收价（不轮询），并联动刷新总市值、流通市值、PE 一致预期与目标价上涨空间。
- 逐机构盈利预测与研报动态表：评级变动、预测 EPS / 净利润、目标价、研报标题（可点击打开 PDF 原文），按每页 10 条自动分页。
- 卖方分析师档案抽屉与全指数成分 / 权重查询。

### 公司财务报表

- **A 股**：东方财富 F10 结构化接口，按通用 / 银行 / 保险 / 证券四套模板还原科目顺序、层级与上期/本期列。
- **港股**：解析港交所披露易（HKEXnews）官方年报 / 中报 / 业绩公告 PDF 中的合并利润表、资产负债表、现金流量表（保留原始科目结构、繁简转换、附注编号与「经调整净利润及计算过程」调节表）。
- 利润表 / 现金流量表支持「本财年截止这一期（累计）」与「单独看这一期」两种口径（单期由累计差额推算，不伪造缺失数据）。
- 财报结果缓存于本地 SQLite；解析器升级时按 `parser_version` 自动失效重抓；报表顶部附公司公告原文链接。

### 其他

- **定时调度 + 智能补采**：默认工作日 10:00 / 15:00 / 18:00 自动同步；启动时自动检查漏采时段并补齐。
- **消费闭环**：CSV / JSON / Markdown 日报导出；飞书 / 企业微信 / 钉钉 / Telegram / 通用 Webhook 推送。
- **极简部署**：单进程 Node.js + 本地 SQLite，无需外部数据库；默认只监听 `127.0.0.1`。

---

## 技术栈

| 层次 | 技术 |
|---|---|
| 运行时 | Node.js ≥ 22.5（原生 `node:sqlite`，WAL 模式） |
| 语言 | TypeScript 5（ESM） |
| 后端 | Hono + `@hono/node-server`、Commander、node-cron、undici |
| Web 前端 | React 19、Vite 6、Tailwind CSS 4、ECharts 5、lucide-react |
| 终端界面 | 自研全屏 TUI 渲染与输入解析（无第三方 UI 框架），支持鼠标点击 / 滚轮 / 滚动条拖拽 |
| 文档解析 | `pdfjs-dist`（港股公告 PDF 文本提取）、`opencc-js`（繁简转换）、Cheerio |
| 测试 | Vitest |
| 数据源 | 东方财富、同花顺、etnet 经济通、港交所披露易、腾讯行情、Yahoo Finance / Finnhub（可选） |

---

## 快速开始

### 环境要求

- **Node.js ≥ 22.5**（项目依赖内置 `node:sqlite`）
- 无需安装任何数据库或 Python 环境

### 安装与首次启动

```bash
git clone <your-repo-url>
cd consensus_monitor

npm install
npm run build

# 1. 检测本机网络与数据源连通性
npm run cli -- doctor

# 2. 首次同步（A股全市场 + 港股默认核心池；预计 10~30 秒，视网络情况而定）
npm run cli -- sync --market cn,hk

# 3. 启动 Web 看板 + 定时调度（默认 http://127.0.0.1:18688）
npm start
```

浏览器打开 <http://127.0.0.1:18688> 即可看到 Web 看板。
数据与配置默认保存在项目根目录的 `data/`（`consensus.db` 与 `config.yaml`，均已 gitignore）。

### 启动 TUI

```bash
npm run tui
# 或：npm run cli -- tui
```

也可以 `npm link` 后全局使用：

```bash
npm link
cmon        # 启动 Web 看板 + 定时调度
cmon tui    # 启动全屏终端界面
cmon sync --market cn,hk
```

TUI 完整按键、命令与示例见 **[docs/TUI.md](./docs/TUI.md)**。

### 开发模式

```bash
# 终端 1：后端（自动重载）
npm run dev:server

# 终端 2：前端（Vite 默认 http://127.0.0.1:5173，/api 代理到 18688）
npm run dev:web
```

---

## 使用指南

### Web 看板

| 页面 | 说明 |
|---|---|
| 异动雷达 | 一致预期变动榜，支持时间窗口 / 市场 / 范围 / 方向 / 机构数 / 幅度 / 排序筛选，一键同步与实时进度条 |
| 自选关注 | 分组管理关注池，支持批量添加股票代码、查看一致预期与估值摘要 |
| 个股详情 | 多财年一致预期、评级分布、目标价空间、走势图、机构研报动态、公司财务报表卡片、导出 MD |
| 指数成分 | 20 个 A 股 / 港股 / 美股核心指数当前成分股与权重，支持排序与分页 |
| 设置 | 定时调度时段、过滤阈值、市场开关、Webhook 通知、数据源自检、同步历史与美股模块开启 |

### TUI 常用命令

| 命令 | 说明 |
|---|---|
| `/search <关键词>` | 搜索股票（代码 / 名称 / 行业 / 拼音） |
| `/stock <股票代码或证券简称>` | 个股档案：多财年预期、评级、目标价、走势图、机构研报（支持鼠标点击标题打开 PDF） |
| `/financial <股票代码或证券简称>` | 公司三大财务报表，交互选择报表 → 报告期 → 累计/单期 |
| `/radar` | 一致预期异动榜（`--window 1\|7\|30`、`--market`、`--scope` 等） |
| `/events` | 券商最新动态流（评级变动、EPS、目标价、研报标题） |
| `/analyst <姓名或编号>` | 卖方分析师档案与近期研报 |
| `/index [指数名称]` | 核心指数成分股与权重 |
| `/watch` | 关注池管理（`list` / `add` / `rm`） |
| `/sync` | 触发同步，终端实时显示进度 |
| `/export` | 导出 CSV / MD / JSON 报告 |
| `/doctor` | 数据源连通性自检 |
| `/help` | 查看全部命令中文速查表；`/help <命令>` 查看详细参数与示例 |

### CLI 命令

```bash
npm run cli -- doctor                                   # 检测数据源连通性与本地数据库状态
npm run cli -- sync --market all                        # 同步所有已启用市场（cn / hk / us）
npm run cli -- sync --market cn                         # 仅同步 A 股
npm run cli -- export --format md --window 7            # 导出近 7 日 Markdown 日报
npm run cli -- export --format csv --scope watchlist    # 导出关注池 CSV
npm run cli -- watchlist list                           # 查看关注池
npm run cli -- watchlist add 600519 00700 --group 重点  # 批量添加关注标的
npm run cli -- watchlist remove 12                      # 按记录 ID 删除
npm run cli -- serve --host 127.0.0.1 --port 18688      # 指定地址与端口启动 Web 看板
```

`serve` 支持 `-H/--host`、`-p/--port`；`sync` 支持 `-m/--market`；`export` 支持 `-f/--format`、`-w/--window`、`-m/--market`、`-s/--scope`、`-o/--out`。

---

## 数据源与口径

| 市场 | 一致预期 | 逐机构评级 / 研报 | 行情 | 财务报表 |
|---|---|---|---|---|
| A 股 | 东方财富数据中心 | 东方财富研报动态流 + 同花顺机构评级 | 腾讯批量行情（东财公告链接） | 东方财富 F10 结构化接口 |
| 港股 | etnet 经济通 + 东方财富港股 F10 | etnet + 东财港股 F10 + 同花顺港股评级 | 腾讯批量行情 + 内置 2026 日频收盘价/评级包 | 港交所披露易公告 PDF 解析 |
| 美股（可选） | Yahoo Finance / Finnhub | Yahoo Finance | 腾讯行情 / Yahoo / Finnhub | — |

口径说明：

- 一致预期 EPS / 净利润的货币单位与公司财报记账本位币一致；当记账本位币与交易货币不同时（如港股中资股），PE 一致预期与目标价空间会按实时/兜底汇率自动换算对齐。
- A 股部分一致预期净利润为「一致预期 EPS × 总股本」估算值，界面会以 `*` 标注。
- 个股详情页的最新价、昨收价仅在打开页面时抓取一次（不轮询、默认不落库）；抓取失败或离线时回退本地缓存的最新收盘价。
- 财报数值统一换算为基础货币单位：绝对值 ≥ 1 亿显示为「亿」、不足 1 亿显示为「万」，保留两位小数；每股类科目保留原值。
- 项目内置 2026 年历史走势、港股行情/评级与指数成分种子数据（`assets/*.json.gz`），因此图表与指数页在首次同步后即可使用。

---

## 配置说明

首次启动会自动生成 `data/config.yaml`（也可在 Web「设置」页可视化修改），主要配置项：

```yaml
server:
  host: 127.0.0.1
  port: 18688
schedule:
  enabled: true
  weekdaysOnly: true
  slots: ["10:00", "15:00", "18:00"]
  catchupOnStartup: true
filters:
  minAnalystCount: 3
  minDeltaPct: 0.02
markets:
  cn:
    enabled: true
    enableReports: true
  hk:
    enabled: true
    fullScan: false
    concurrency: 3
  us:
    enabled: false            # 默认关闭；Web 设置页确认后开启
    verified: false
    source: yahoo             # yahoo | finnhub
    proxy: ""
    finnhubKey: ""
webhook:
  enabled: false
  provider: feishu            # feishu | wecom | dingtalk | telegram | generic
  url: ""
  telegramChatId: ""
  onlyWatchlist: false
ui:
  theme: light                # light | dark
  colorScheme: cn             # cn=红涨绿跌 | us=绿涨红跌
```

自定义数据目录：设置环境变量 `CMON_DATA_DIR=/path/to/data`（Docker 镜像默认使用 `/app/data`）。

---

## Docker 部署

```bash
docker compose up -d --build
```

- 默认只映射到宿主机 `127.0.0.1:18688`，如需局域网访问请自行调整 `docker-compose.yml` 端口映射。
- 数据与配置持久化在 `./data/`。
- 容器启动即运行 Web 看板与定时调度；首次使用请先在本地同步或执行一次容器内同步：

```bash
docker compose exec consensus_monitor node --no-warnings=ExperimentalWarning dist/server/server/cli.js sync --market cn,hk
```

---

## 项目结构

```text
consensus_monitor/
├── src/
│   ├── server/                 # 后端服务
│   │   ├── adapters/           # 数据源适配器：东财 / 同花顺 / etnet / 披露易 / 腾讯行情 / Yahoo / Finnhub
│   │   ├── api/                # Hono REST API 与 SSE 同步进度
│   │   ├── db/                 # SQLite Schema、连接与仓储
│   │   ├── services/           # 同步、差值计算、调度、财报解析、导出、通知、健康检查
│   │   ├── cli.ts              # cmon 命令行入口
│   │   ├── config.ts           # data/config.yaml 读写与默认值
│   │   └── index.ts            # HTTP 服务启动
│   ├── web/                    # React Web 看板（页面 / 组件 / API Client）
│   ├── tui/                    # 全屏终端界面（输入解析、布局渲染、图表、鼠标支持、命令实现）
│   └── shared/                 # 前后端共享类型、估值与格式化、市场预设
├── assets/                     # 内置种子数据（2026 历史走势、港股行情/评级、指数成分）
├── docs/TUI.md                 # TUI 完整使用手册
├── tests/                      # Vitest 单元测试
├── Dockerfile
├── docker-compose.yml
└── package.json
```

---

## 开发与测试

```bash
npm run typecheck     # 前后端 TypeScript 类型检查
npm test              # 运行全部 Vitest 测试
npm run build         # 构建 Web 静态产物（dist/web）与服务端（dist/server）
```

提交前请确保 `typecheck`、`test`、`build` 全部通过。`data/`、`dist/`、`node_modules/` 与本地配置均已加入 `.gitignore`，不会被提交。

---

## 合规与免责声明

1. 本项目**仅用于个人投资研究与学习**，严禁用于商业分发或对外提供二次数据服务。
2. 所有数据均来自公开可访问的财经页面与接口（东方财富、同花顺、etnet 经济通、腾讯行情、港交所披露易 HKEXnews、Yahoo Finance / Finnhub）；程序不内置任何私有接口或第三方 API Key，港股财报解析使用纯 JS 的 `pdfjs-dist` 与 `opencc-js`，无需本机 Python。
3. 请克制请求频率（内置串行节流、并发上限与本地缓存），尊重源站服务承载能力；如遇限频或接口变更，可稍后重试或查看 `/doctor` 自检结果。
4. 页面展示的指标（含 A 股由 `EPS × 总股本` 估算的净利润、跨币种换算 PE、最新价抓取结果等）可能与正式披露口径存在差异，**不构成任何投资建议**。

---

## License

[MIT](./LICENSE)
