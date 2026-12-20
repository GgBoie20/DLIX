/**
 * Optional zero-buffer Cloudflare Worker media relay for DLIX.
 *
 * When DLIX's Render backend receives HTTP 426 from upstream MovieBox CDNs
 * (*.hakunaymatata.com) due to datacenter IP rules, deploying this Worker on
 * Cloudflare Workers free tier and setting STREAM_RELAY_BASE in Render routes
 * those CDN requests through Cloudflare's edge instead.
 *
 * Deploy:
 *   1. Create a Worker in Cloudflare Dashboard and paste this file, or deploy with Wrangler.
 *   2. Optionally set Worker secret STREAM_RELAY_SECRET and matching env var on Render.
 *   3. Set STREAM_RELAY_BASE=https://<your-worker>.<subdomain>.workers.dev on Render.
 */

const ALLOWED_HOST_REGEX = /(?:^|\.)(?:hakunaymatata|aoneroom|mzfi|themoviebox)\.(?:com|me|xyz)$/i;
const ALLOWED_FORWARD_HEADERS = new Set(['referer', 'origin', 'user-agent', 'x-mb-token', 'cookie', 'accept']);

function decodeBase64Url(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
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
        },
      });
    }

    if (env?.STREAM_RELAY_SECRET && request.headers.get('X-Relay-Secret') !== env.STREAM_RELAY_SECRET) {
      return new Response('Unauthorized', { status: 401 });
    }

    const reqUrl = new URL(request.url);
    const targetRaw = reqUrl.searchParams.get('u') || '';
    let targetUrl;
    try {
      targetUrl = new URL(targetRaw);
    } catch {
      return new Response('Invalid upstream URL', { status: 400 });
    }

    if (targetUrl.protocol !== 'https:' || !ALLOWED_HOST_REGEX.test(targetUrl.hostname)) {
      return new Response('Host not allowed', { status: 403 });
    }

    const headers = new Headers();
    const hEncoded = reqUrl.searchParams.get('h');
    if (hEncoded) {
      try {
        const parsed = JSON.parse(decodeBase64Url(hEncoded));
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string' && ALLOWED_FORWARD_HEADERS.has(k.toLowerCase())) {
            headers.set(k, v);
          }
        }
      } catch {
        // ignore invalid metadata
      }
    }

    const range = request.headers.get('Range');
    if (range) headers.set('Range', range);

    const upstream = await fetch(targetUrl.toString(), {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      redirect: 'follow',
    });

    const respHeaders = new Headers(upstream.headers);
    respHeaders.set('Access-Control-Allow-Origin', '*');
    respHeaders.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    return new Response(upstream.body, {
      status: upstream.status,
      headers: respHeaders,
    });
  },
};
