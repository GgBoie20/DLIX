import type { Request, Response } from 'express';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import zlib from 'node:zlib';
import type {
  PlaybackErrorCategory,
  PlaybackProviderId,
  StructuredPlaybackError,
} from '../../shared/types.js';
import { dohOpenStream, shouldPreferDoH } from './doh.js';
import { convertSubtitleToVtt } from './subtitles.js';
import { fetchWithTimeout } from './http.js';

export const EXPOSED_PROXY_HEADERS =
  'Content-Length, Content-Range, Accept-Ranges, Content-Type, X-DLIX-Upstream-Status';

/** HTTP 200, 206 Partial Content, and 304 Not Modified are valid media responses. */
export function isValidMediaHttpStatus(status: number): boolean {
  return status === 200 || status === 206 || status === 304;
}

/**
 * Extracts signed URL expiry timestamp (in epoch milliseconds) from query params
 * (`t`, `expires`, `Expires`, `exp`) or signed cookie headers (`Edge-Cache-Cookie`, `__hdnea__`).
 */
export function parseSignedUrlExpiry(
  rawUrl: string,
  headers?: Record<string, string>,
): number | undefined {
  const candidatesMs: number[] = [];

  const pushEpoch = (rawNum: number) => {
    if (!Number.isFinite(rawNum) || rawNum <= 1_000_000_000) return;
    candidatesMs.push(rawNum >= 1_000_000_000_000 ? rawNum : rawNum * 1000);
  };

  try {
    const parsed = new URL(rawUrl);
    for (const key of ['t', 'expires', 'Expires', 'exp']) {
      const val = parsed.searchParams.get(key);
      if (val && /^\d{9,14}$/.test(val.trim())) {
        pushEpoch(Number(val.trim()));
      }
    }
    const hdnea = parsed.searchParams.get('__hdnea__');
    if (hdnea) {
      const m = hdnea.match(/(?:^|~)exp=(\d{9,14})/);
      if (m) pushEpoch(Number(m[1]));
    }
  } catch {
    // ignore malformed URL
  }

  if (headers) {
    for (const [k, v] of Object.entries(headers)) {
      if (!v) continue;
      if (/^(edge-cache-cookie|cookie|x-mb-token)$/i.test(k)) {
        const expMatch = v.match(/(?:^|[;~&\s])(?:exp|Expires|expires)=(\d{9,14})/);
        if (expMatch) pushEpoch(Number(expMatch[1]));
      }
    }
  }

  if (candidatesMs.length === 0) return undefined;
  return Math.min(...candidatesMs);
}

export function isSignedUrlExpired(
  expiresAt?: number,
  nowMs: number = Date.now(),
  skewMs: number = 5000,
): boolean {
  return typeof expiresAt === 'number' && expiresAt > 0 && nowMs + skewMs >= expiresAt;
}

export function mapHttpStatusToPlaybackError(
  status: number,
  ctx: {
    provider?: PlaybackProviderId;
    expired?: boolean;
    detail?: string;
  } = {},
): StructuredPlaybackError {
  const providerName =
    ctx.provider === 'moviebox'
      ? 'MovieBox'
      : ctx.provider === 'castle'
        ? 'Castle'
        : ctx.provider === 'pikashow'
          ? 'PikaShow'
          : ctx.provider === 'anifam'
            ? 'AniFam'
            : ctx.provider === 'mxplayer'
              ? 'MX Player'
              : ctx.provider === 'livetv'
                ? 'Live TV'
                : 'Provider';

  if (status === 426 || status === 427) {
    const codeDesc =
      status === 427
        ? 'HTTP 427 (non-standard upstream edge rejection)'
        : 'HTTP 426 (upstream network restriction)';
    return {
      category: 'provider_access_restricted',
      title: `${providerName} Stream Restricted in Cloud`,
      message: `${providerName}'s media CDN rejected this cloud server request with ${codeDesc}. Title metadata remains available — switch to Castle, PikaShow, or another working source.`,
      httpStatus: status,
      provider: ctx.provider,
      retryable: false,
      suggestSwitchProvider: true,
      technicalDetail: ctx.detail,
    };
  }

  if (status === 403 && ctx.expired) {
    return {
      category: 'expired_signed_url',
      title: 'Signed Stream Link Expired',
      message: `This ${providerName} signed media link has expired (HTTP 403). Reload stream sources to obtain a fresh link.`,
      httpStatus: 403,
      provider: ctx.provider,
      retryable: true,
      suggestSwitchProvider: true,
      technicalDetail: ctx.detail,
    };
  }

  if (status === 401 || status === 403) {
    return {
      category: 'auth_failed',
      title: `${providerName} Authorization Rejected`,
      message: `${providerName}'s CDN refused this playback request (HTTP ${status}). Try another source or provider.`,
      httpStatus: status,
      provider: ctx.provider,
      retryable: false,
      suggestSwitchProvider: true,
      technicalDetail: ctx.detail,
    };
  }

  if (status === 429) {
    return {
      category: 'rate_limited',
      title: `${providerName} Rate Limited`,
      message: `${providerName}'s CDN rate-limited this request (HTTP 429). Wait briefly or switch to another provider.`,
      httpStatus: 429,
      provider: ctx.provider,
      retryable: true,
      suggestSwitchProvider: true,
      technicalDetail: ctx.detail,
    };
  }

  if (status === 404 || status === 410) {
    return {
      category: 'invalid_manifest',
      title: 'Stream Resource Unavailable',
      message: `The requested ${providerName} media manifest or segment returned HTTP ${status}.`,
      httpStatus: status,
      provider: ctx.provider,
      retryable: false,
      suggestSwitchProvider: true,
      technicalDetail: ctx.detail,
    };
  }

  if (status >= 500) {
    return {
      category: 'backend_unavailable',
      title: 'Upstream Media Server Error',
      message: `${providerName}'s media server returned HTTP ${status}. Try again shortly or switch source.`,
      httpStatus: status,
      provider: ctx.provider,
      retryable: true,
      suggestSwitchProvider: true,
      technicalDetail: ctx.detail,
    };
  }

  const category: PlaybackErrorCategory = 'unknown';
  return {
    category,
    title: 'Playback Error',
    message: `${providerName} playback failed (HTTP ${status}). Try switching source.`,
    httpStatus: status,
    provider: ctx.provider,
    retryable: true,
    suggestSwitchProvider: true,
    technicalDetail: ctx.detail,
  };
}

export interface ProxyMeta {
  headers?: Record<string, string>;
  hdnea?: string;
  mime?: string;
  base?: string;
}

export type VirtualM3u8Resolver = (url: string) => string | null;

const virtualResolvers: VirtualM3u8Resolver[] = [];

export function registerVirtualM3u8Resolver(resolver: VirtualM3u8Resolver): void {
  if (!virtualResolvers.includes(resolver)) {
    virtualResolvers.push(resolver);
  }
}

function resolveVirtualM3u8(url: string): string | null {
  for (const resolver of virtualResolvers) {
    const found = resolver(url);
    if (found) return found;
  }
  return null;
}

export function hasVirtualM3u8(url: string): boolean {
  return resolveVirtualM3u8(url) !== null;
}

export function encodeMeta(meta: ProxyMeta): string {
  return Buffer.from(JSON.stringify(meta), 'utf8').toString('base64url');
}

export function decodeMeta(raw?: string): ProxyMeta {
  if (!raw) return {};
  try {
    return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as ProxyMeta;
  } catch {
    return {};
  }
}

export function parseCookieHeaderToHeaders(cookieStr?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!cookieStr) return headers;

  const trimmed = cookieStr.trim();
  if (!trimmed) return headers;

  // Original Android app packed User-Agent / Referer / Origin / Cookie into a semicolon-separated string
  const parts = trimmed.split(';').map((p) => p.trim()).filter(Boolean);
  const remainingCookies: string[] = [];

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    const lower = key.toLowerCase();
    if (lower === 'user-agent') {
      headers['User-Agent'] = val;
    } else if (lower === 'referer') {
      headers['Referer'] = val;
    } else if (lower === 'origin') {
      headers['Origin'] = val;
    } else {
      remainingCookies.push(`${key}=${val}`);
    }
  }

  if (remainingCookies.length > 0) {
    headers['Cookie'] = remainingCookies.join('; ');
  }
  return headers;
}

export function buildStreamProxyUrl(
  targetUrl: string,
  meta: ProxyMeta = {},
): string {
  if (!targetUrl) return '';
  if (targetUrl.startsWith('/api/proxy/')) return targetUrl;
  const params = new URLSearchParams();
  params.set('u', targetUrl);
  const hasMeta =
    (meta.headers && Object.keys(meta.headers).length > 0) ||
    Boolean(meta.hdnea) ||
    Boolean(meta.mime);
  if (hasMeta) {
    params.set('m', encodeMeta(meta));
  }
  const lower = targetUrl.toLowerCase();
  const ext = lower.includes('.m3u8')
    ? '.m3u8'
    : lower.includes('.mpd')
      ? '.mpd'
      : lower.includes('.mp4')
        ? '.mp4'
        : '';
  return `/api/proxy/stream${ext}?${params.toString()}`;
}

export function appendHdneaToken(rawUrl: string, hdnea?: string): string {
  if (!hdnea) return rawUrl;
  const cleanToken = hdnea.replace(/^__hdnea__=/, '').trim();
  if (!cleanToken) return rawUrl;
  if (rawUrl.includes('__hdnea__=')) return rawUrl;
  const sep = rawUrl.includes('?') ? '&' : '?';
  return `${rawUrl}${sep}__hdnea__=${cleanToken}`;
}

function resolveRelativeUrl(uri: string, base: string): string {
  try {
    return new URL(uri, base).toString();
  } catch {
    return uri;
  }
}

export function rewriteM3u8Content(
  manifestText: string,
  baseUrl: string,
  meta: ProxyMeta,
): string {
  const lines = manifestText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      out.push(rawLine);
      continue;
    }

    if (line.startsWith('#')) {
      // Rewrite URI="..." attributes inside #EXT-X-KEY, #EXT-X-MEDIA, #EXT-X-MAP, #EXT-X-I-FRAME-STREAM-INF
      const rewrittenTag = rawLine.replace(/URI="([^"]+)"/g, (_match, uriValue: string) => {
        const resolved = appendHdneaToken(resolveRelativeUrl(uriValue, baseUrl), meta.hdnea);
        const proxied = buildStreamProxyUrl(resolved, meta);
        return `URI="${proxied}"`;
      });
      out.push(rewrittenTag);
      continue;
    }

    // Segment or variant playlist URI
    const resolved = appendHdneaToken(resolveRelativeUrl(line, baseUrl), meta.hdnea);
    const lowerRes = resolved.toLowerCase();
    const isSubPlaylist =
      lowerRes.includes('.m3u8') ||
      /\.txt(\?|$)/i.test(lowerRes) ||
      lowerRes.includes('/getstream/') ||
      lowerRes.includes('/getm3u8/') ||
      lowerRes.includes('/playlist/');
    const isJpgSegment = /\.(jpg|jpeg)(\?.*)?$/i.test(resolved);
    const childMeta: ProxyMeta = {
      ...meta,
      mime: isSubPlaylist ? undefined : isJpgSegment ? 'video/mp2t' : meta.mime,
    };
    out.push(buildStreamProxyUrl(resolved, childMeta));
  }

  return out.join('\n');
}

export function normalizeDashBaseUrl(resolved: string): string {
  try {
    const parsed = new URL(resolved);
    if (!parsed.pathname.endsWith('/')) {
      parsed.pathname = `${parsed.pathname}/`;
    }
    return parsed.toString();
  } catch {
    return resolved.endsWith('/') ? resolved : `${resolved}/`;
  }
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function escapeXmlUrlAttr(url: string): string {
  return url.replace(/&/g, '&amp;');
}

export function rewriteMpdContent(mpdText: string, finalUrl: string, meta: ProxyMeta): string {
  const baseDirUrl = (() => {
    try {
      const parsed = new URL(finalUrl);
      const slashIdx = parsed.pathname.lastIndexOf('/');
      parsed.pathname = parsed.pathname.slice(0, slashIdx + 1);
      return parsed.toString();
    } catch {
      return finalUrl.substring(0, finalUrl.lastIndexOf('/') + 1);
    }
  })();
  const proxyDashBase = `/api/proxy/dash/${encodeMeta({ ...meta, base: baseDirUrl })}/`;

  // Rewrite explicit <BaseURL> tags without corrupting XML-escaped or signed query strings
  let updated = mpdText.replace(/<BaseURL>([^<]+)<\/BaseURL>/gi, (_m, inner: string) => {
    const cleanInner = decodeXmlEntities(inner.trim());
    const resolved = appendHdneaToken(resolveRelativeUrl(cleanInner, finalUrl), meta.hdnea);
    const normalizedBase = normalizeDashBaseUrl(resolved);
    return `<BaseURL>/api/proxy/dash/${encodeMeta({ ...meta, base: normalizedBase })}/</BaseURL>`;
  });

  // If no <BaseURL> existed, inject one inside <MPD ...>
  if (!/<BaseURL>/i.test(updated)) {
    updated = updated.replace(/<MPD\b([^>]*)>/i, `<MPD$1>\n  <BaseURL>${proxyDashBase}</BaseURL>`);
  }

  // Rewrite absolute URLs in initialization="..." or media="..."
  updated = updated.replace(
    /(initialization|media)="(https?:\/\/[^"]+)"/gi,
    (_m, attr: string, absUrl: string) => {
      const cleanUrl = decodeXmlEntities(absUrl);
      return `${attr}="${escapeXmlUrlAttr(buildStreamProxyUrl(appendHdneaToken(cleanUrl, meta.hdnea), meta))}"`;
    },
  );

  return updated;
}

function buildUpstreamHeaders(req: Request, meta: ProxyMeta, includeRange = true): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent':
      meta.headers?.['User-Agent'] ??
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: '*/*',
    ...(meta.headers ?? {}),
  };

  if (includeRange && typeof req.headers.range === 'string') {
    headers['Range'] = req.headers.range;
  }

  return headers;
}

async function readReadableAsText(stream: Readable, encoding?: string): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of stream) {
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  }
  let buf = Buffer.concat(chunks);
  const enc = (encoding || '').toLowerCase();
  try {
    if (enc.includes('gzip')) buf = zlib.gunzipSync(buf);
    else if (enc.includes('deflate')) buf = zlib.inflateSync(buf);
    else if (enc.includes('br')) buf = zlib.brotliDecompressSync(buf);
  } catch {
    // use raw text
  }
  return buf.toString('utf8');
}

async function pipeUpstreamStream(
  targetUrl: string,
  meta: ProxyMeta,
  req: Request,
  res: Response,
): Promise<void> {
  const finalTarget = appendHdneaToken(targetUrl, meta.hdnea);
  const controller = new AbortController();
  const onClose = () => controller.abort();
  req.on('close', onClose);
  // Connection/header timeout only — cleared as soon as headers arrive so long MP4 streams never abort after 25s!
  const headerTimer = setTimeout(() => controller.abort(), 25000);

  try {
    // Check registered virtual expanded playlists first (Castle preview + PikaShow POST-only M3U8)
    const virtualM3u8 = resolveVirtualM3u8(finalTarget);
    if (virtualM3u8) {
      clearTimeout(headerTimer);
      const rewritten = rewriteM3u8Content(virtualM3u8, finalTarget, meta);
      res.status(200);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', EXPOSED_PROXY_HEADERS);
      res.setHeader('X-DLIX-Upstream-Status', '200');
      res.send(rewritten);
      return;
    }

    const reqHeaders = buildUpstreamHeaders(req, meta);
    const hostname = (() => {
      try {
        return new URL(finalTarget).hostname;
      } catch {
        return '';
      }
    })();

    let statusCode = 502;
    let upstreamOk = false;
    let finalUrl = finalTarget;
    let headerMap: Record<string, string> = {};
    let nodeBody: Readable | null = null;

    if (!shouldPreferDoH(hostname)) {
      try {
        const upstream = await fetch(finalTarget, {
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          signal: controller.signal,
          headers: reqHeaders,
          redirect: 'follow',
        });
        statusCode = upstream.status;
        upstreamOk = isValidMediaHttpStatus(upstream.status);
        finalUrl = upstream.url || finalTarget;
        upstream.headers.forEach((v, k) => {
          headerMap[k.toLowerCase()] = v;
        });
        if (upstream.body && req.method !== 'HEAD') {
          nodeBody = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
        }
      } catch (err) {
        if (controller.signal.aborted) throw err;
        // Fallback to DoH if native fetch failed due to DNS/connection block
        const dohRes = await dohOpenStream(finalTarget, {
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: reqHeaders,
          timeoutMs: 25000,
          signal: controller.signal,
        });
        statusCode = dohRes.status;
        upstreamOk = isValidMediaHttpStatus(dohRes.status);
        finalUrl = dohRes.finalUrl;
        headerMap = dohRes.headers;
        nodeBody = req.method === 'HEAD' ? null : dohRes.stream;
      }
    } else {
      const dohRes = await dohOpenStream(finalTarget, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: reqHeaders,
        timeoutMs: 25000,
        signal: controller.signal,
      });
      statusCode = dohRes.status;
      upstreamOk = isValidMediaHttpStatus(dohRes.status);
      finalUrl = dohRes.finalUrl;
      headerMap = dohRes.headers;
      nodeBody = req.method === 'HEAD' ? null : dohRes.stream;
    }
    clearTimeout(headerTimer);

    const contentType = headerMap['content-type'] || '';
    const lowerUrl = finalUrl.toLowerCase();
    const lowerCt = contentType.toLowerCase();
    const contentLen = Number(headerMap['content-length'] ?? 0);

    const maybeTextPlaylist =
      lowerUrl.includes('.m3u8') ||
      lowerCt.includes('mpegurl') ||
      lowerCt.includes('x-mpegurl') ||
      (/(\.txt)(\?|$)/i.test(lowerUrl) && (contentLen === 0 || contentLen < 4 * 1024 * 1024)) ||
      ((lowerUrl.includes('/getstream/') ||
        lowerUrl.includes('/getm3u8/') ||
        lowerUrl.includes('/stream2/') ||
        lowerUrl.includes('/playlist/')) &&
        (contentLen === 0 || contentLen < 4 * 1024 * 1024));
    const isMpd = lowerUrl.includes('.mpd') || lowerCt.includes('dash+xml');

    if (maybeTextPlaylist && upstreamOk && req.method !== 'HEAD' && nodeBody) {
      const text = await readReadableAsText(nodeBody, headerMap['content-encoding']);
      if (text.trimStart().startsWith('#EXTM3U')) {
        const rewritten = rewriteM3u8Content(text, finalUrl, meta);
        res.status(statusCode);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Expose-Headers', EXPOSED_PROXY_HEADERS);
        res.setHeader('X-DLIX-Upstream-Status', String(statusCode));
        res.send(rewritten);
        return;
      }
      res.status(statusCode);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', EXPOSED_PROXY_HEADERS);
      res.setHeader('X-DLIX-Upstream-Status', String(statusCode));
      res.setHeader('Content-Type', contentType || 'text/plain');
      res.send(text);
      return;
    }

    if (isMpd && upstreamOk && req.method !== 'HEAD' && nodeBody) {
      const text = await readReadableAsText(nodeBody, headerMap['content-encoding']);
      const rewritten = rewriteMpdContent(text, finalUrl, meta);
      res.status(statusCode);
      res.setHeader('Content-Type', 'application/dash+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', EXPOSED_PROXY_HEADERS);
      res.setHeader('X-DLIX-Upstream-Status', String(statusCode));
      res.send(rewritten);
      return;
    }

    res.status(statusCode);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', EXPOSED_PROXY_HEADERS);
    res.setHeader('X-DLIX-Upstream-Status', String(statusCode));

    const looksObfuscatedTs =
      lowerCt.includes('font/') ||
      lowerCt.includes('image/svg') ||
      lowerCt.includes('application/xml') ||
      (/\.(jpg|jpeg)(\?.*)?$/i.test(lowerUrl) && lowerCt.includes('image'));
    const overrideMime = meta.mime || (looksObfuscatedTs ? 'video/mp2t' : '');
    if (overrideMime) {
      res.setHeader('Content-Type', overrideMime);
    } else if (contentType) {
      res.setHeader('Content-Type', contentType);
    }

    const passHeaders = ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];
    for (const h of passHeaders) {
      const val = headerMap[h];
      if (val) res.setHeader(h, val);
    }
    if (!headerMap['accept-ranges']) {
      res.setHeader('Accept-Ranges', 'bytes');
    }

    if (req.method === 'HEAD' || !nodeBody) {
      res.end();
      return;
    }

    nodeBody.on('error', () => {
      if (!res.headersSent) res.status(502);
      res.end();
    });
    nodeBody.pipe(res);
  } catch (err) {
    if (!controller.signal.aborted && !res.headersSent) {
      res.status(502).json({
        error: 'Stream proxy upstream failure',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    clearTimeout(headerTimer);
    req.off('close', onClose);
  }
}

export async function handleStreamProxy(req: Request, res: Response): Promise<void> {
  const targetUrl = typeof req.query.u === 'string' ? req.query.u : '';
  if (!targetUrl || (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://'))) {
    res.status(400).json({ error: 'Invalid or missing upstream URL' });
    return;
  }
  const meta = decodeMeta(typeof req.query.m === 'string' ? req.query.m : undefined);
  await pipeUpstreamStream(targetUrl, meta, req, res);
}

export async function handleDashPathProxy(req: Request, res: Response): Promise<void> {
  const rawMeta = req.params.meta;
  const subPath = req.params[0] || '';
  const meta = decodeMeta(rawMeta);
  if (!meta.base) {
    res.status(400).json({ error: 'Missing DASH base metadata' });
    return;
  }
  const queryIndex = req.originalUrl.indexOf('?');
  const segQuery = queryIndex !== -1 ? req.originalUrl.slice(queryIndex) : '';
  // Preserve signed query params from meta.base while allowing segment-level overrides
  let targetUrl: string;
  try {
    const baseParsed = new URL(meta.base);
    const baseParams = new URLSearchParams(baseParsed.search);
    baseParsed.search = '';
    const resolved = new URL(subPath, baseParsed);
    const incomingParams = new URLSearchParams(segQuery);
    incomingParams.forEach((v, k) => resolved.searchParams.set(k, v));
    baseParams.forEach((v, k) => {
      if (!resolved.searchParams.has(k)) resolved.searchParams.set(k, v);
    });
    targetUrl = resolved.toString();
  } catch {
    targetUrl = resolveRelativeUrl(`${subPath}${segQuery}`, meta.base);
  }
  await pipeUpstreamStream(targetUrl, meta, req, res);
}

export async function handleSubtitleProxy(req: Request, res: Response): Promise<void> {
  const targetUrl = typeof req.query.u === 'string' ? req.query.u : '';
  if (!targetUrl || (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://'))) {
    res.status(400).json({ error: 'Invalid subtitle URL' });
    return;
  }
  const meta = decodeMeta(typeof req.query.m === 'string' ? req.query.m : undefined);

  try {
    const upstream = await fetchWithTimeout(targetUrl, {
      timeoutMs: 10000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        ...(meta.headers ?? {}),
      },
    });
    if (!upstream.ok) {
      res.status(upstream.status).send('');
      return;
    }
    const raw = await upstream.text();
    const vtt = convertSubtitleToVtt(raw);
    res.status(200);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(vtt);
  } catch {
    res.status(502).send('');
  }
}

export async function handleImageProxy(req: Request, res: Response): Promise<void> {
  const targetUrl = typeof req.query.u === 'string' ? req.query.u : '';
  if (!targetUrl || (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://'))) {
    res.status(400).end();
    return;
  }
  try {
    const upstream = await fetchWithTimeout(targetUrl, {
      timeoutMs: 8000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });
    if (!upstream.ok || !upstream.body) {
      res.status(upstream.status || 502).end();
      return;
    }
    const ct = upstream.headers.get('content-type') || 'image/jpeg';
    res.status(200);
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');
    Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream).pipe(res);
  } catch {
    res.status(502).end();
  }
}
