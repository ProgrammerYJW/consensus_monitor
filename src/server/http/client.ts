import { fetch as undiciFetch, ProxyAgent, type Dispatcher } from 'undici';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  proxy?: string;
  cacheTtlMs?: number;
}

interface CacheEntry {
  expiresAt: number;
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

const responseCache = new Map<string, CacheEntry>();
const proxyAgentCache = new Map<string, ProxyAgent>();

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomDelay(minMs: number, maxMs: number): Promise<void> {
  const ms = Math.floor(minMs + Math.random() * (maxMs - minMs));
  return sleep(ms);
}

export function clearHttpCache(): void {
  responseCache.clear();
}

function getProxyAgent(proxyUrl: string): Dispatcher {
  const raw = proxyUrl.trim();
  const normalized = /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`;
  let agent = proxyAgentCache.get(normalized);
  if (!agent) {
    agent = new ProxyAgent(normalized);
    proxyAgentCache.set(normalized, agent);
  }
  return agent;
}

export interface HttpResponseData {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  text(encoding?: string): string;
  json<T = unknown>(): T;
}

export async function httpRequest(
  url: string,
  options: HttpRequestOptions = {}
): Promise<HttpResponseData> {
  const method = options.method || 'GET';
  const retries = options.retries ?? 3;
  const retryDelayMs = options.retryDelayMs ?? 600;
  const timeoutMs = options.timeoutMs ?? 15000;
  const cacheKey = options.cacheTtlMs && method === 'GET' ? `${options.proxy || ''}::${url}` : null;

  if (cacheKey) {
    const cached = responseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return wrapResponse(cached.status, cached.headers, cached.body);
    }
  }

  const headers: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: 'application/json, text/html, */*',
    ...options.headers,
  };

  let lastError: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const dispatcher = options.proxy ? getProxyAgent(options.proxy) : undefined;
      const res = await undiciFetch(url, {
        method,
        headers,
        body: options.body,
        signal: controller.signal,
        dispatcher,
      });
      clearTimeout(timer);

      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      const resHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        resHeaders[k.toLowerCase()] = v;
      });

      // Retry on 429 or 5xx
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        const backoff = retryDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
        await sleep(backoff);
        continue;
      }

      if (cacheKey && res.status >= 200 && res.status < 300 && options.cacheTtlMs) {
        responseCache.set(cacheKey, {
          expiresAt: Date.now() + options.cacheTtlMs,
          status: res.status,
          headers: resHeaders,
          body: buf,
        });
      }

      return wrapResponse(res.status, resHeaders, buf);
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < retries) {
        const backoff = retryDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
        await sleep(backoff);
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`HTTP request failed: ${String(lastError)}`);
}

function wrapResponse(status: number, headers: Record<string, string>, body: Buffer): HttpResponseData {
  return {
    status,
    headers,
    body,
    text(encoding = 'utf-8') {
      return new TextDecoder(encoding).decode(body);
    },
    json<T = unknown>() {
      return JSON.parse(new TextDecoder('utf-8').decode(body)) as T;
    },
  };
}
