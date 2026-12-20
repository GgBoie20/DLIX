/**
 * Zero-buffer Cloudflare Worker media relay for DLIX.
 *
 * Supports both Render server relay mode (`?u=...&h=...`) and direct browser
 * proxy mode (`?u=...&m=...`, plus `/dash/<meta>/<subPath>` for DASH MPD segments).
 *
 * Deploy free on Cloudflare Workers:
 *   1. Workers & Pages -> Create -> Create Worker -> Edit code -> paste this file.
 *   2. Optionally set STREAM_RELAY_SECRET in Worker Variables (if also using Render relay).
 *   3. Paste the Worker URL into DLIX Settings -> Cloudflare Stream Relay URL
 *      OR set STREAM_RELAY_BASE on Render.
 */

const ALLOWED_HOST_REGEX = /(?:^|\.)(?:hakunaymatata|aoneroom|mzfi|themoviebox|moviebox|123movienow)\.(?:com|me|xyz|ph|cc)$/i;
const ALLOWED_FORWARD_HEADERS = new Set(['referer', 'origin', 'user-agent', 'x-mb-token', 'cookie', 'accept']);

function encodeBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function appendHdneaToken(rawUrl, hdnea) {
  if (!hdnea) return rawUrl;
  const cleanToken = String(hdnea).replace(/^__hdnea__=/, '').trim();
  if (!cleanToken || rawUrl.includes('__hdnea__=')) return rawUrl;
  const sep = rawUrl.includes('?') ? '&' : '?';
  return `${rawUrl}${sep}__hdnea__=${cleanToken}`;
}

function extractHeadersFromParams(reqUrl) {
  const out = {};
  let metaObj = {};

  const mEncoded = reqUrl.searchParams.get('m');
  if (mEncoded) {
    try {
      metaObj = JSON.parse(decodeBase64Url(mEncoded)) || {};
    } catch {
      metaObj = {};
    }
  }

  const headerMap = metaObj.headers && typeof metaObj.headers === 'object' ? metaObj.headers : null;
  if (headerMap) {
    for (const [k, v] of Object.entries(headerMap)) {
      if (typeof v === 'string' && ALLOWED_FORWARD_HEADERS.has(k.toLowerCase())) {
        out[k] = v;
      }
    }
  }

  const hEncoded = reqUrl.searchParams.get('h');
  if (hEncoded) {
    try {
      const parsed = JSON.parse(decodeBase64Url(hEncoded));
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && ALLOWED_FORWARD_HEADERS.has(k.toLowerCase())) {
          out[k] = v;
        }
      }
    } catch {
      // ignore invalid header JSON
    }
  }

  return { headers: out, metaObj };
}

function buildWorkerUrl(workerOrigin, targetUrl, metaObj) {
  const params = new URLSearchParams();
  params.set('u', targetUrl);
  if (metaObj && Object.keys(metaObj).length > 0) {
    params.set('m', encodeBase64Url(JSON.stringify(metaObj)));
  }
  return `${workerOrigin}/?${params.toString()}`;
}

function rewriteMpdForWorker(mpdText, finalUrl, workerOrigin, metaObj) {
  const baseDir = finalUrl.substring(0, finalUrl.lastIndexOf('/') + 1);
  const proxyDashBase = `${workerOrigin}/dash/${encodeBase64Url(JSON.stringify({ ...metaObj, base: baseDir }))}/`;

  let updated = mpdText.replace(/<BaseURL>([^<]+)<\/BaseURL>/gi, (_m, inner) => {
    try {
      const resolved = new URL(inner.trim(), finalUrl).toString();
      const normalized = resolved.endsWith('/') ? resolved : `${resolved}/`;
      const encoded = encodeBase64Url(JSON.stringify({ ...metaObj, base: normalized }));
      return `<BaseURL>${workerOrigin}/dash/${encoded}/</BaseURL>`;
    } catch {
      return `<BaseURL>${proxyDashBase}</BaseURL>`;
    }
  });

  if (!/<BaseURL>/i.test(updated)) {
    updated = updated.replace(/<MPD\b([^>]*)>/i, `<MPD$1>\n  <BaseURL>${proxyDashBase}</BaseURL>`);
  }

  updated = updated.replace(/(initialization|media)="(https?:\/\/[^"]+)"/gi, (_m, attr, absUrl) => {
    const withToken = appendHdneaToken(absUrl, metaObj?.hdnea);
    return `${attr}="${buildWorkerUrl(workerOrigin, withToken, metaObj)}"`;
  });

  return updated;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
        },
      });
    }

    if (env?.STREAM_RELAY_SECRET && request.headers.get('X-Relay-Secret') !== env.STREAM_RELAY_SECRET) {
      return new Response('Unauthorized', {
        status: 401,
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    }

    const reqUrl = new URL(request.url);
    const targetRaw = reqUrl.searchParams.get('u') || '';

    // Health check endpoint
    if (!targetRaw && (reqUrl.pathname === '/' || reqUrl.pathname === '/health')) {
      return new Response('DLIX Stream Relay OK', {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    let finalTarget = targetRaw;
    let headersMap = {};
    let metaObj = {};

    // Support path-based DASH sub-segment proxy (/dash/<base64urlMeta>/<subPath>)
    const dashMatch = reqUrl.pathname.match(/^\/dash\/([^/]+)\/(.+)$/);
    if (dashMatch) {
      try {
        metaObj = JSON.parse(decodeBase64Url(dashMatch[1])) || {};
      } catch {
        return new Response('Invalid DASH metadata', { status: 400 });
      }
      if (!metaObj.base) {
        return new Response('Missing DASH base URL', { status: 400 });
      }
      try {
        finalTarget = new URL(`${dashMatch[2]}${reqUrl.search}`, metaObj.base).toString();
      } catch {
        return new Response('Invalid DASH target', { status: 400 });
      }
      if (metaObj.headers && typeof metaObj.headers === 'object') {
        for (const [k, v] of Object.entries(metaObj.headers)) {
          if (typeof v === 'string' && ALLOWED_FORWARD_HEADERS.has(k.toLowerCase())) {
            headersMap[k] = v;
          }
        }
      }
    } else {
      const extracted = extractHeadersFromParams(reqUrl);
      headersMap = extracted.headers;
      metaObj = extracted.metaObj;
    }

    let targetUrl;
    try {
      targetUrl = new URL(appendHdneaToken(finalTarget, metaObj?.hdnea));
    } catch {
      return new Response('Invalid upstream URL', {
        status: 400,
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    }

    if (targetUrl.protocol !== 'https:' || !ALLOWED_HOST_REGEX.test(targetUrl.hostname)) {
      return new Response('Host not allowed', {
        status: 403,
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    }

    const headers = new Headers(headersMap);
    const range = request.headers.get('Range');
    if (range) headers.set('Range', range);

    const upstream = await fetch(targetUrl.toString(), {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      redirect: 'follow',
    });

    const ct = (upstream.headers.get('content-type') || '').toLowerCase();
    const isDirectMpd =
      upstream.ok &&
      request.method !== 'HEAD' &&
      !dashMatch &&
      (targetUrl.pathname.toLowerCase().includes('.mpd') || ct.includes('dash+xml'));

    if (isDirectMpd) {
      const mpdText = await upstream.text();
      const rewritten = rewriteMpdForWorker(mpdText, upstream.url || targetUrl.toString(), reqUrl.origin, metaObj);
      return new Response(rewritten, {
        status: 200,
        headers: {
          'Content-Type': 'application/dash+xml; charset=utf-8',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    const respHeaders = new Headers(upstream.headers);
    if (respHeaders.has('content-encoding')) {
      respHeaders.delete('content-encoding');
      respHeaders.delete('content-length');
    }
    respHeaders.set('Access-Control-Allow-Origin', '*');
    respHeaders.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    return new Response(upstream.body, {
      status: upstream.status,
      headers: respHeaders,
    });
  },
};
