import type { AppConfig, BrokerEventRecord, RadarRow } from '../../shared/types.js';
import { httpRequest } from '../http/client.js';

export function buildDigestMarkdown(params: {
  date: string;
  watchlistMovers: RadarRow[];
  topUp: RadarRow[];
  topDown: RadarRow[];
  highlights: BrokerEventRecord[];
}): string {
  const lines: string[] = [];
  lines.push(`## 一致预期异动日报 (${params.date})`);
  lines.push('');

  if (params.watchlistMovers.length > 0) {
    lines.push('### ★ 关注池异动');
    for (const r of params.watchlistMovers.slice(0, 10)) {
      const pct = r.deltaPct != null ? `${r.deltaPct > 0 ? '+' : ''}${(r.deltaPct * 100).toFixed(2)}%` : '—';
      const pe = r.forwardPe != null ? ` | Fwd PE ${r.forwardPe}x` : '';
      lines.push(`- **${r.name}** (${r.market}:${r.symbol}) FY${r.fiscalYear} EPS: ${r.oldValue ?? '—'} → ${r.newValue} (${pct})${pe}`);
    }
    lines.push('');
  }

  if (params.topUp.length > 0) {
    lines.push('### ▲ 全市场一致预期上调 Top');
    for (const r of params.topUp.slice(0, 5)) {
      const pct = r.deltaPct != null ? `+${(r.deltaPct * 100).toFixed(2)}%` : '—';
      lines.push(`- ${r.name} (${r.market}:${r.symbol}) FY${r.fiscalYear} EPS ${pct}（${r.analystCount ?? '-'}家机构）`);
    }
    lines.push('');
  }

  if (params.topDown.length > 0) {
    lines.push('### ▼ 全市场一致预期下调 Top');
    for (const r of params.topDown.slice(0, 5)) {
      const pct = r.deltaPct != null ? `${(r.deltaPct * 100).toFixed(2)}%` : '—';
      lines.push(`- ${r.name} (${r.market}:${r.symbol}) FY${r.fiscalYear} EPS ${pct}（${r.analystCount ?? '-'}家机构）`);
    }
    lines.push('');
  }

  if (params.highlights.length > 0) {
    lines.push('### 最新券商评级/盈利预测动态');
    for (const e of params.highlights.slice(0, 8)) {
      const tag =
        e.ratingChange === 'upgrade'
          ? '[上调]'
          : e.ratingChange === 'downgrade'
          ? '[下调]'
          : e.ratingChange === 'initiate'
          ? '[首次]'
          : '';
      lines.push(`- ${e.publishDate} ${tag} **${e.stockName || e.symbol}** · ${e.brokerName}（${e.rating || '覆盖'}）`);
    }
    lines.push('');
  }

  lines.push('> 数据来源：东方财富 / etnet 经济通 / Yahoo Finance（仅供个人研究参考）');
  return lines.join('\n');
}

export async function sendWebhookNotification(
  webhook: AppConfig['webhook'],
  title: string,
  markdownContent: string
): Promise<{ ok: boolean; status: number; message: string }> {
  const url = webhook.url.trim();
  if (!url) {
    return { ok: false, status: 0, message: 'Webhook URL 为空' };
  }

  let body: Record<string, unknown>;
  switch (webhook.provider) {
    case 'feishu':
      body = {
        msg_type: 'interactive',
        card: {
          header: {
            title: { tag: 'plain_text', content: title },
            template: 'blue',
          },
          elements: [{ tag: 'markdown', content: markdownContent }],
        },
      };
      break;
    case 'wecom':
      body = {
        msgtype: 'markdown',
        markdown: { content: markdownContent },
      };
      break;
    case 'dingtalk':
      body = {
        msgtype: 'markdown',
        markdown: { title, text: markdownContent },
      };
      break;
    case 'telegram':
      body = {
        chat_id: webhook.telegramChatId || '',
        text: `${title}\n\n${markdownContent}`,
        parse_mode: 'Markdown',
      };
      break;
    default:
      body = {
        title,
        markdown: markdownContent,
        timestamp: new Date().toISOString(),
      };
      break;
  }

  try {
    const res = await httpRequest(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs: 10000,
      retries: 1,
    });
    const ok = res.status >= 200 && res.status < 300;
    return {
      ok,
      status: res.status,
      message: ok ? '推送成功' : `HTTP ${res.status}: ${res.text('utf-8').slice(0, 200)}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
