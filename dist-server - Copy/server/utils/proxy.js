import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { TtlLruCache } from './cache.js';
import { dohOpenStream, shouldPreferDoH } from './doh.js';
import { convertSubtitleToVtt } from './subtitles.js';
import { fetchWithTimeout } from './http.js';
const STREAM_RELAY_BASE = (process.env.STREAM_RELAY_BASE || '').trim().replace(/\/+$/, '');
const STREAM_RELAY_SECRET = (process.env.STREAM_RELAY_SECRET || '').trim();
const hostReachabilityCache = new TtlLruCache(300);
function shouldUseRelayForHost(hostname) {
    if (!STREAM_RELAY_BASE || !hostname)
        return false;
    return /(?:^|\.)hakunaymatata\.com$/i.test(hostname);
}
async function openViaStreamRelay(targetUrl, reqHeaders, method, signal) {
    const relayUrl = new URL(STREAM_RELAY_BASE);
    relayUrl.searchParams.set('u', targetUrl);
    relayUrl.searchParams.set('h', Buffer.from(JSON.stringify(reqHeaders), 'utf8').toString('base64url'));
    const headers = {};
    if (typeof reqHeaders.Range === 'string')
        headers.Range = reqHeaders.Range;
    if (STREAM_RELAY_SECRET)
        headers['X-Relay-Secret'] = STREAM_RELAY_SECRET;
    return fetch(relayUrl.toString(), {
        method,
        headers,
        signal,
        redirect: 'follow',
    });
}
export async function filterReachableStreams(streams) {
    if (streams.length === 0)
        return streams;
    const hostStatus = new Map();
    const hostsToProbe = new Map();
    for (const st of streams) {
        let host = '';
        try {
            host = new URL(st.rawUrl || st.url).hostname.toLowerCase();
        }
        catch {
            continue;
        }
        if (!host)
            continue;
        const cached = hostReachabilityCache.get(host);
        if (cached) {
            hostStatus.set(host, cached);
        }
        else if (!hostsToProbe.has(host)) {
            hostsToProbe.set(host, st);
        }
    }
    if (hostsToProbe.size > 0) {
        await Promise.all(Array.from(hostsToProbe.entries()).map(async ([host, sample]) => {
            const probeTarget = sample.rawUrl || sample.url;
            if (!probeTarget.startsWith('http')) {
                hostStatus.set(host, 'ok');
                return;
            }
            try {
                const ac = new AbortController();
                const timer = setTimeout(() => ac.abort(), 3500);
                const probeHeaders = {
                    'User-Agent': sample.headers?.['User-Agent'] ??
                        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                    ...(sample.headers ?? {}),
                    Range: 'bytes=0-0',
                };
                try {
                    const res = shouldUseRelayForHost(host)
                        ? await openViaStreamRelay(probeTarget, probeHeaders, 'GET', ac.signal)
                        : await fetch(probeTarget, {
                            method: 'GET',
                            headers: probeHeaders,
                            signal: ac.signal,
                            redirect: 'follow',
                        });
                    await res.body?.cancel().catch(() => { });
                    const state = res.status === 426 || res.status === 427 || res.status === 403 ? 'blocked' : 'ok';
                    hostReachabilityCache.set(host, state, state === 'blocked' ? 10 * 60 * 1000 : 15 * 60 * 1000);
                    hostStatus.set(host, state);
                }
                finally {
                    clearTimeout(timer);
                }
            }
            catch {
                // Do not cache transient network timeouts as permanently blocked
                hostStatus.set(host, 'ok');
            }
        }));
    }
    return streams.filter((st) => {
        try {
            const host = new URL(st.rawUrl || st.url).hostname.toLowerCase();
            return hostStatus.get(host) !== 'blocked';
        }
        catch {
            return true;
        }
    });
}
const virtualResolvers = [];
export function registerVirtualM3u8Resolver(resolver) {
    if (!virtualResolvers.includes(resolver)) {
        virtualResolvers.push(resolver);
    }
}
function resolveVirtualM3u8(url) {
    for (const resolver of virtualResolvers) {
        const found = resolver(url);
        if (found)
            return found;
    }
    return null;
}
export function encodeMeta(meta) {
    return Buffer.from(JSON.stringify(meta), 'utf8').toString('base64url');
}
export function decodeMeta(raw) {
    if (!raw)
        return {};
    try {
        return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    }
    catch {
        return {};
    }
}
export function parseCookieHeaderToHeaders(cookieStr) {
    const headers = {};
    if (!cookieStr)
        return headers;
    const trimmed = cookieStr.trim();
    if (!trimmed)
        return headers;
    // Original Android app packed User-Agent / Referer / Origin / Cookie into a semicolon-separated string
    const parts = trimmed.split(';').map((p) => p.trim()).filter(Boolean);
    const remainingCookies = [];
    for (const part of parts) {
        const eqIdx = part.indexOf('=');
        if (eqIdx === -1)
            continue;
        const key = part.slice(0, eqIdx).trim();
        const val = part.slice(eqIdx + 1).trim();
        const lower = key.toLowerCase();
        if (lower === 'user-agent') {
            headers['User-Agent'] = val;
        }
        else if (lower === 'referer') {
            headers['Referer'] = val;
        }
        else if (lower === 'origin') {
            headers['Origin'] = val;
        }
        else {
            remainingCookies.push(`${key}=${val}`);
        }
    }
    if (remainingCookies.length > 0) {
        headers['Cookie'] = remainingCookies.join('; ');
    }
    return headers;
}
export function buildStreamProxyUrl(targetUrl, meta = {}) {
    if (!targetUrl)
        return '';
    if (targetUrl.startsWith('/api/proxy/'))
        return targetUrl;
    const params = new URLSearchParams();
    params.set('u', targetUrl);
    const hasMeta = (meta.headers && Object.keys(meta.headers).length > 0) ||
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
export function appendHdneaToken(rawUrl, hdnea) {
    if (!hdnea)
        return rawUrl;
    const cleanToken = hdnea.replace(/^__hdnea__=/, '').trim();
    if (!cleanToken)
        return rawUrl;
    if (rawUrl.includes('__hdnea__='))
        return rawUrl;
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}__hdnea__=${cleanToken}`;
}
function resolveRelativeUrl(uri, base) {
    try {
        return new URL(uri, base).toString();
    }
    catch {
        return uri;
    }
}
export function rewriteM3u8Content(manifestText, baseUrl, meta) {
    const lines = manifestText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const out = [];
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
            out.push(rawLine);
            continue;
        }
        if (line.startsWith('#')) {
            // Rewrite URI="..." attributes inside #EXT-X-KEY, #EXT-X-MEDIA, #EXT-X-MAP, #EXT-X-I-FRAME-STREAM-INF
            const rewrittenTag = rawLine.replace(/URI="([^"]+)"/g, (_match, uriValue) => {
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
        const isSubPlaylist = lowerRes.includes('.m3u8') ||
            /\.txt(\?|$)/i.test(lowerRes) ||
            lowerRes.includes('/getstream/') ||
            lowerRes.includes('/getm3u8/') ||
            lowerRes.includes('/playlist/');
        const isJpgSegment = /\.(jpg|jpeg)(\?.*)?$/i.test(resolved);
        const childMeta = {
            ...meta,
            mime: isSubPlaylist ? undefined : isJpgSegment ? 'video/mp2t' : meta.mime,
        };
        out.push(buildStreamProxyUrl(resolved, childMeta));
    }
    return out.join('\n');
}
function rewriteMpdContent(mpdText, finalUrl, meta) {
    const baseDir = finalUrl.substring(0, finalUrl.lastIndexOf('/') + 1);
    const proxyDashBase = `/api/proxy/dash/${encodeMeta({ ...meta, base: baseDir })}/`;
    // Rewrite explicit <BaseURL> tags
    let updated = mpdText.replace(/<BaseURL>([^<]+)<\/BaseURL>/gi, (_m, inner) => {
        const resolved = resolveRelativeUrl(inner.trim(), finalUrl);
        const normalizedBase = resolved.endsWith('/') ? resolved : `${resolved}/`;
        return `<BaseURL>/api/proxy/dash/${encodeMeta({ ...meta, base: normalizedBase })}/</BaseURL>`;
    });
    // If no <BaseURL> existed, inject one inside <MPD ...>
    if (!/<BaseURL>/i.test(updated)) {
        updated = updated.replace(/<MPD\b([^>]*)>/i, `<MPD$1>\n  <BaseURL>${proxyDashBase}</BaseURL>`);
    }
    // Rewrite absolute URLs in initialization="..." or media="..."
    updated = updated.replace(/(initialization|media)="(https?:\/\/[^"]+)"/gi, (_m, attr, absUrl) => {
        return `${attr}="${buildStreamProxyUrl(appendHdneaToken(absUrl, meta.hdnea), meta)}"`;
    });
    return updated;
}
function buildUpstreamHeaders(req, meta, includeRange = true) {
    const headers = {
        'User-Agent': meta.headers?.['User-Agent'] ??
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: '*/*',
        ...(meta.headers ?? {}),
    };
    if (includeRange && typeof req.headers.range === 'string') {
        headers['Range'] = req.headers.range;
    }
    return headers;
}
async function readReadableAsText(stream, encoding) {
    const chunks = [];
    for await (const c of stream) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    }
    let buf = Buffer.concat(chunks);
    const enc = (encoding || '').toLowerCase();
    try {
        if (enc.includes('gzip'))
            buf = zlib.gunzipSync(buf);
        else if (enc.includes('deflate'))
            buf = zlib.inflateSync(buf);
        else if (enc.includes('br'))
            buf = zlib.brotliDecompressSync(buf);
    }
    catch {
        // use raw text
    }
    return buf.toString('utf8');
}
async function pipeUpstreamStream(targetUrl, meta, req, res) {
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
            res.send(rewritten);
            return;
        }
        const reqHeaders = buildUpstreamHeaders(req, meta);
        const hostname = (() => {
            try {
                return new URL(finalTarget).hostname;
            }
            catch {
                return '';
            }
        })();
        let statusCode = 502;
        let upstreamOk = false;
        let finalUrl = finalTarget;
        let headerMap = {};
        let nodeBody = null;
        if (shouldUseRelayForHost(hostname)) {
            const relayed = await openViaStreamRelay(finalTarget, reqHeaders, req.method === 'HEAD' ? 'HEAD' : 'GET', controller.signal);
            statusCode = relayed.status;
            upstreamOk = relayed.ok;
            finalUrl = finalTarget;
            relayed.headers.forEach((v, k) => {
                headerMap[k.toLowerCase()] = v;
            });
            if (relayed.body && req.method !== 'HEAD') {
                nodeBody = Readable.fromWeb(relayed.body);
            }
        }
        else if (!shouldPreferDoH(hostname)) {
            try {
                let upstream = await fetch(finalTarget, {
                    method: req.method === 'HEAD' ? 'HEAD' : 'GET',
                    signal: controller.signal,
                    headers: reqHeaders,
                    redirect: 'follow',
                });
                if ((upstream.status === 426 || upstream.status === 403) && STREAM_RELAY_BASE) {
                    await upstream.body?.cancel().catch(() => { });
                    upstream = await openViaStreamRelay(finalTarget, reqHeaders, req.method === 'HEAD' ? 'HEAD' : 'GET', controller.signal);
                }
                statusCode = upstream.status;
                upstreamOk = upstream.ok;
                finalUrl = upstream.url || finalTarget;
                upstream.headers.forEach((v, k) => {
                    headerMap[k.toLowerCase()] = v;
                });
                if (upstream.body && req.method !== 'HEAD') {
                    nodeBody = Readable.fromWeb(upstream.body);
                }
            }
            catch (err) {
                if (controller.signal.aborted)
                    throw err;
                // Fallback to DoH if native fetch failed due to ISP DNS block/timeout
                const dohRes = await dohOpenStream(finalTarget, {
                    method: req.method === 'HEAD' ? 'HEAD' : 'GET',
                    headers: reqHeaders,
                    timeoutMs: 25000,
                    signal: controller.signal,
                });
                statusCode = dohRes.status;
                upstreamOk = dohRes.ok;
                finalUrl = dohRes.finalUrl;
                headerMap = dohRes.headers;
                nodeBody = req.method === 'HEAD' ? null : dohRes.stream;
            }
        }
        else {
            const dohRes = await dohOpenStream(finalTarget, {
                method: req.method === 'HEAD' ? 'HEAD' : 'GET',
                headers: reqHeaders,
                timeoutMs: 25000,
                signal: controller.signal,
            });
            statusCode = dohRes.status;
            upstreamOk = dohRes.ok;
            finalUrl = dohRes.finalUrl;
            headerMap = dohRes.headers;
            nodeBody = req.method === 'HEAD' ? null : dohRes.stream;
        }
        clearTimeout(headerTimer);
        const contentType = headerMap['content-type'] || '';
        const lowerUrl = finalUrl.toLowerCase();
        const lowerCt = contentType.toLowerCase();
        const contentLen = Number(headerMap['content-length'] ?? 0);
        const maybeTextPlaylist = lowerUrl.includes('.m3u8') ||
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
                res.status(200);
                res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
                res.setHeader('Cache-Control', 'no-store');
                res.setHeader('Access-Control-Allow-Origin', '*');
                res.send(rewritten);
                return;
            }
            res.status(statusCode).setHeader('Content-Type', contentType || 'text/plain').send(text);
            return;
        }
        if (isMpd && upstreamOk && req.method !== 'HEAD' && nodeBody) {
            const text = await readReadableAsText(nodeBody, headerMap['content-encoding']);
            const rewritten = rewriteMpdContent(text, finalUrl, meta);
            res.status(200);
            res.setHeader('Content-Type', 'application/dash+xml; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.send(rewritten);
            return;
        }
        res.status(statusCode);
        res.setHeader('Access-Control-Allow-Origin', '*');
        const looksObfuscatedTs = lowerCt.includes('font/') ||
            lowerCt.includes('image/svg') ||
            lowerCt.includes('application/xml') ||
            (/\.(jpg|jpeg)(\?.*)?$/i.test(lowerUrl) && lowerCt.includes('image'));
        const overrideMime = meta.mime || (looksObfuscatedTs ? 'video/mp2t' : '');
        if (overrideMime) {
            res.setHeader('Content-Type', overrideMime);
        }
        else if (contentType) {
            res.setHeader('Content-Type', contentType);
        }
        const passHeaders = ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];
        for (const h of passHeaders) {
            const val = headerMap[h];
            if (val)
                res.setHeader(h, val);
        }
        if (!headerMap['accept-ranges']) {
            res.setHeader('Accept-Ranges', 'bytes');
        }
        if (req.method === 'HEAD' || !nodeBody) {
            res.end();
            return;
        }
        nodeBody.on('error', () => {
            if (!res.headersSent)
                res.status(502);
            res.end();
        });
        nodeBody.pipe(res);
    }
    catch (err) {
        if (!controller.signal.aborted && !res.headersSent) {
            res.status(502).json({
                error: 'Stream proxy upstream failure',
                detail: err instanceof Error ? err.message : String(err),
            });
        }
    }
    finally {
        clearTimeout(headerTimer);
        req.off('close', onClose);
    }
}
export async function handleStreamProxy(req, res) {
    const targetUrl = typeof req.query.u === 'string' ? req.query.u : '';
    if (!targetUrl || (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://'))) {
        res.status(400).json({ error: 'Invalid or missing upstream URL' });
        return;
    }
    const meta = decodeMeta(typeof req.query.m === 'string' ? req.query.m : undefined);
    await pipeUpstreamStream(targetUrl, meta, req, res);
}
export async function handleDashPathProxy(req, res) {
    const rawMeta = req.params.meta;
    const subPath = req.params[0] || '';
    const meta = decodeMeta(rawMeta);
    if (!meta.base) {
        res.status(400).json({ error: 'Missing DASH base metadata' });
        return;
    }
    const queryIndex = req.originalUrl.indexOf('?');
    const qs = queryIndex !== -1 ? req.originalUrl.slice(queryIndex) : '';
    const targetUrl = resolveRelativeUrl(`${subPath}${qs}`, meta.base);
    await pipeUpstreamStream(targetUrl, meta, req, res);
}
export async function handleSubtitleProxy(req, res) {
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
    }
    catch {
        res.status(502).send('');
    }
}
export async function handleImageProxy(req, res) {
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
        Readable.fromWeb(upstream.body).pipe(res);
    }
    catch {
        res.status(502).end();
    }
}
