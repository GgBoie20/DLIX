import http from 'node:http';
import https from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { TtlLruCache, dedupeInFlight } from './cache.js';

const dohIpCache = new TtlLruCache<string>(500);

// Known Reliance Jio / ISP DNS-block sinkhole prefixes
const BLOCKED_IP_PREFIXES = ['49.44.79.', '49.40.', '2405:200:1607:2820:'];

export const DOH_TARGET_HOST_REGEX =
  /(?:^|\.)(manoda\.co|difox453rub\.com|quske451vub\.com|hetka452fer\.com|malenkihuj\.site|kitaiskipidarmot\.site|lizer123\.site|forest2white\.site|fuckhimfuckyou\.com|awsindstream\.com)$/i;

export function isBlockedIp(ip: string): boolean {
  return BLOCKED_IP_PREFIXES.some((p) => ip.startsWith(p));
}

export function shouldPreferDoH(hostname: string): boolean {
  return DOH_TARGET_HOST_REGEX.test(hostname);
}

/**
 * Resolves an IPv4 A record via Cloudflare (1.1.1.1) and Google (8.8.8.8) DoH,
 * bypassing ISP DNS poisoning (e.g., Reliance Jio 49.44.79.236 sinkholes).
 */
export async function resolveHostDoH(hostname: string): Promise<string | null> {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) || hostname === 'localhost') return null;

  const cached = dohIpCache.get(hostname);
  if (cached) return cached;

  return dedupeInFlight(`doh:${hostname}`, async () => {
    const again = dohIpCache.get(hostname);
    if (again) return again;

    const endpoints = [
      `https://1.1.1.1/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
      `https://8.8.8.8/resolve?name=${encodeURIComponent(hostname)}&type=A`,
    ];

    for (const ep of endpoints) {
      try {
        const res = await fetch(ep, {
          headers: { Accept: 'application/dns-json' },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) continue;
        const json = (await res.json()) as {
          Answer?: Array<{ type?: number; data?: string }>;
        };
        const aRecord = (json.Answer ?? []).find(
          (a) =>
            a.type === 1 &&
            typeof a.data === 'string' &&
            /^\d+\.\d+\.\d+\.\d+$/.test(a.data) &&
            !isBlockedIp(a.data),
        );
        if (aRecord?.data) {
          dohIpCache.set(hostname, aRecord.data, 15 * 60 * 1000);
          return aRecord.data;
        }
      } catch {
        // try next DoH provider
      }
    }
    return null;
  });
}

export interface DohStreamResponse {
  status: number;
  ok: boolean;
  finalUrl: string;
  headers: Record<string, string>;
  stream: Readable;
}

function normalizeNodeHeaders(raw: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
  }
  return out;
}

function decodeBodyBuffer(buf: Buffer, encoding?: string): Buffer {
  const enc = (encoding || '').toLowerCase();
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buf);
    if (enc.includes('deflate')) return zlib.inflateSync(buf);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buf);
  } catch {
    // return raw buffer if server lied about content-encoding
  }
  return buf;
}

export async function dohOpenStream(
  urlStr: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    rejectUnauthorized?: boolean;
    maxRedirects?: number;
  } = {},
): Promise<DohStreamResponse> {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 20000,
    signal,
    rejectUnauthorized = false,
    maxRedirects = 5,
  } = options;

  let currentUrl = urlStr;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = new URL(currentUrl);
    const isHttps = u.protocol === 'https:';
    const ip = await resolveHostDoH(u.hostname);

    const reqResult = await new Promise<{
      redirectUrl?: string;
      response?: DohStreamResponse;
    }>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Aborted'));
        return;
      }

      const mod = isHttps ? https : http;
      const reqHeaders: Record<string, string> = {
        Accept: '*/*',
        ...headers,
        Host: u.host,
      };
      if (body && !reqHeaders['Content-Length'] && !reqHeaders['content-length']) {
        reqHeaders['Content-Length'] = String(Buffer.byteLength(body, 'utf8'));
      }

      const reqOpts: https.RequestOptions = {
        hostname: u.hostname,
        port: u.port ? Number(u.port) : isHttps ? 443 : 80,
        path: `${u.pathname}${u.search}`,
        method: method.toUpperCase(),
        headers: reqHeaders,
        ...(isHttps ? { servername: u.hostname, rejectUnauthorized } : {}),
        ...(ip
          ? {
              lookup: ((_host: string, opts: unknown, cb: (...args: unknown[]) => void) => {
                if (typeof opts === 'function') {
                  (opts as (...args: unknown[]) => void)(null, ip, 4);
                  return;
                }
                if (opts && typeof opts === 'object' && 'all' in opts && (opts as { all?: boolean }).all) {
                  cb(null, [{ address: ip, family: 4 }]);
                  return;
                }
                cb(null, ip, 4);
              }) as https.RequestOptions['lookup'],
            }
          : {}),
      };

      const headerTimer = setTimeout(() => {
        req.destroy(new Error(`DoH header timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      const onAbort = () => {
        clearTimeout(headerTimer);
        req.destroy(new Error('Aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const req = mod.request(reqOpts, (res) => {
        clearTimeout(headerTimer);
        signal?.removeEventListener('abort', onAbort);

        const status = res.statusCode ?? 502;
        if (status >= 300 && status < 400 && res.headers.location && hop < maxRedirects) {
          const next = new URL(res.headers.location, currentUrl).toString();
          res.resume();
          resolve({ redirectUrl: next });
          return;
        }

        const normHeaders = normalizeNodeHeaders(res.headers);
        resolve({
          response: {
            status,
            ok: status >= 200 && status < 300,
            finalUrl: currentUrl,
            headers: normHeaders,
            stream: res,
          },
        });
      });

      req.on('error', (err) => {
        clearTimeout(headerTimer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });

      if (body && ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) {
        req.write(body);
      }
      req.end();
    });

    if (reqResult.redirectUrl) {
      currentUrl = reqResult.redirectUrl;
      continue;
    }
    if (reqResult.response) {
      return reqResult.response;
    }
  }

  throw new Error(`Too many redirects resolving ${urlStr}`);
}

export async function dohFetchText(
  urlStr: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  } = {},
): Promise<{
  ok: boolean;
  status: number;
  text: string;
  finalUrl: string;
  headers: Record<string, string>;
}> {
  const { timeoutMs = 25000, headers = {}, ...rest } = options;
  const res = await dohOpenStream(urlStr, {
    ...rest,
    headers: { 'Accept-Encoding': 'gzip, deflate', ...headers },
    timeoutMs,
  });

  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const bodyTimer = setTimeout(() => {
      res.stream.destroy(new Error(`DoH body timeout after ${Math.max(timeoutMs, 30000)}ms`));
    }, Math.max(timeoutMs, 30000));
    res.stream.on('data', (c: Buffer) => chunks.push(c));
    res.stream.on('end', () => {
      clearTimeout(bodyTimer);
      resolve();
    });
    res.stream.on('error', (err) => {
      clearTimeout(bodyTimer);
      reject(err);
    });
  });

  const rawBuf = Buffer.concat(chunks);
  const decoded = decodeBodyBuffer(rawBuf, res.headers['content-encoding']);
  return {
    ok: res.ok,
    status: res.status,
    text: decoded.toString('utf8'),
    finalUrl: res.finalUrl,
    headers: res.headers,
  };
}

export async function dohFetchJson<T = unknown>(
  urlStr: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  } = {},
): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
  raw: string;
  finalUrl: string;
  headers: Record<string, string>;
}> {
  const res = await dohFetchText(urlStr, options);
  if (!res.text) {
    return { ...res, data: null, raw: '' };
  }
  try {
    return { ...res, data: JSON.parse(res.text) as T, raw: res.text };
  } catch {
    return { ...res, ok: false, data: null, raw: res.text };
  }
}
