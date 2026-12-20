import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import express from 'express';
import type { PlayInfo, StreamItem } from '../shared/types.js';
import {
  handleDashPathProxy,
  handleStreamProxy,
  isSignedUrlExpired,
  isValidMediaHttpStatus,
  mapHttpStatusToPlaybackError,
  normalizeDashBaseUrl,
  parseSignedUrlExpiry,
  rewriteMpdContent,
} from '../server/utils/proxy.js';
import {
  resolvePlayableStreams,
  resolvePlayWithProviderFallback,
  verifyStreamCandidate,
} from '../server/utils/playbackResolver.js';
import {
  classifyCorsPlaybackError,
  classifyHlsPlaybackError,
  classifyHttpPlaybackError,
  classifyNativeMediaError,
  classifyShakaPlaybackError,
  selectPlaybackPlan,
  shouldBlockPlayerFallback,
} from '../src/lib/playbackErrors.js';
import type { CodecCapabilities } from '../src/lib/playerCapabilities.js';
import { getApiBase } from '../src/lib/api.js';

const ROOT_DIR = process.cwd();

const CAPS_NO_HEVC: CodecCapabilities = {
  mse: true,
  nativeHls: false,
  eme: true,
  video: {
    h264: true,
    hevc: false,
    hevcWasm: false,
    av1: true,
    vp9: true,
  },
  audio: {
    aac: true,
    opus: true,
    ac3: false,
    eac3: false,
  },
  details: {
    hevcHardware: false,
    hevcWasm: false,
    emeKeySystems: ['com.widevine.alpha'],
  },
};

function listenServer(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo | null;
      if (!addr) reject(new Error('Failed to bind ephemeral port'));
      else resolve(addr.port);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function runTests(): Promise<void> {
  const results: Array<{ name: string; pass: boolean }> = [];
  const runCase = async (name: string, fn: () => Promise<void> | void) => {
    try {
      await fn();
      results.push({ name, pass: true });
      console.log(`PASS  ${name}`);
    } catch (err) {
      console.error(`FAIL  ${name}`);
      throw err;
    }
  };

  // Start a mock upstream CDN + DLIX proxy Express server on localhost (for test harness only)
  const upstreamServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (reqUrl.pathname === '/video.mp4') {
      const payload = Buffer.from('0123456789ABCDEFGHIJ');
      const range = req.headers.range;
      if (range === 'bytes=0-4') {
        const slice = payload.subarray(0, 5);
        res.writeHead(206, {
          'Content-Type': 'video/mp4',
          'Content-Length': String(slice.length),
          'Content-Range': `bytes 0-4/${payload.length}`,
          'Accept-Ranges': 'bytes',
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': String(payload.length),
        'Accept-Ranges': 'bytes',
      });
      res.end(payload);
      return;
    }

    if (reqUrl.pathname === '/blocked-426.mp4') {
      res.writeHead(426, { 'Content-Type': 'text/plain' });
      res.end('Upgrade/Network restricted');
      return;
    }

    if (reqUrl.pathname === '/blocked-427.mp4') {
      res.writeHead(427, { 'Content-Type': 'text/plain' });
      res.end('Edge rejected');
      return;
    }

    if (reqUrl.pathname === '/castle/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:6.0,\nseg0.jpg?token=ok\n');
      return;
    }

    if (reqUrl.pathname === '/castle/seg0.jpg') {
      assert.equal(reqUrl.searchParams.get('token'), 'ok');
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': '4' });
      res.end(Buffer.from([0x47, 0x40, 0x00, 0x10]));
      return;
    }

    if (reqUrl.pathname === '/dash/manifest.mpd') {
      res.writeHead(200, { 'Content-Type': 'application/dash+xml' });
      res.end(
        '<?xml version="1.0"?><MPD><Period><AdaptationSet><Representation><BaseURL>media/?sign=s1&amp;t=1999999999</BaseURL></Representation></AdaptationSet></Period></MPD>',
      );
      return;
    }

    if (reqUrl.pathname === '/dash/media/init.mp4') {
      assert.equal(reqUrl.searchParams.get('sign'), 's1');
      assert.equal(reqUrl.searchParams.get('t'), '1999999999');
      res.writeHead(206, {
        'Content-Type': 'video/mp4',
        'Content-Range': 'bytes 0-3/100',
        'Content-Length': '4',
        'Accept-Ranges': 'bytes',
      });
      res.end(Buffer.from('ftyp'));
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  const proxyApp = express();
  proxyApp.get(['/api/proxy/stream', '/api/proxy/stream.m3u8', '/api/proxy/stream.mpd', '/api/proxy/stream.mp4'], handleStreamProxy);
  proxyApp.get('/api/proxy/dash/:meta/*', handleDashPathProxy);
  const proxyHttp = http.createServer(proxyApp);

  const upstreamPort = await listenServer(upstreamServer);
  const proxyPort = await listenServer(proxyHttp);
  const upstreamBase = `http://127.0.0.1:${upstreamPort}`;
  const proxyBase = `http://127.0.0.1:${proxyPort}`;

  try {
    // 1. HTTP 206 Range response handling
    await runCase('1. HTTP 206 Range response handling', async () => {
      assert.equal(isValidMediaHttpStatus(200), true);
      assert.equal(isValidMediaHttpStatus(206), true);
      assert.equal(isValidMediaHttpStatus(304), true);
      assert.equal(isValidMediaHttpStatus(403), false);
      assert.equal(isValidMediaHttpStatus(426), false);
      assert.equal(isValidMediaHttpStatus(427), false);

      const proxiedUrl = `${proxyBase}/api/proxy/stream.mp4?u=${encodeURIComponent(`${upstreamBase}/video.mp4`)}`;
      const res = await fetch(proxiedUrl, { headers: { Range: 'bytes=0-4' } });
      const body = await res.text();
      assert.equal(res.status, 206);
      assert.equal(body, '01234');
      assert.equal(res.headers.get('content-range'), 'bytes 0-4/20');
      assert.equal(res.headers.get('accept-ranges'), 'bytes');
      assert.equal(res.headers.get('x-dlix-upstream-status'), '206');
      assert.match(res.headers.get('access-control-expose-headers') || '', /Content-Range/i);

      const candidateVerdict = await verifyStreamCandidate(
        {
          quality: '1080p',
          rawUrl: `${upstreamBase}/video.mp4`,
          url: '/api/proxy/stream.mp4',
          format: 'mp4',
          provider: 'moviebox',
          playbackMode: 'proxied',
        },
        {
          probe: async () => ({ status: 206, headers: { 'content-range': 'bytes 0-0/20' } }),
        },
      );
      assert.equal(candidateVerdict.ok, true);
      assert.equal(candidateVerdict.status, 206);
    });

    // 2. HTTP 426 and 427 upstream rejection handling
    await runCase('2. HTTP 426 and 427 upstream rejection handling', async () => {
      const err426 = mapHttpStatusToPlaybackError(426, { provider: 'moviebox' });
      const err427 = mapHttpStatusToPlaybackError(427, { provider: 'moviebox' });
      assert.equal(err426.category, 'provider_access_restricted');
      assert.equal(err426.httpStatus, 426);
      assert.equal(err427.category, 'provider_access_restricted');
      assert.equal(err427.httpStatus, 427);
      assert.match(err427.message, /non-standard upstream edge rejection/i);

      // Proxy forwards exact upstream rejection status + header
      const r426 = await fetch(
        `${proxyBase}/api/proxy/stream.mp4?u=${encodeURIComponent(`${upstreamBase}/blocked-426.mp4`)}`,
      );
      assert.equal(r426.status, 426);
      assert.equal(r426.headers.get('x-dlix-upstream-status'), '426');
      await r426.body?.cancel();

      const r427 = await fetch(
        `${proxyBase}/api/proxy/stream.mp4?u=${encodeURIComponent(`${upstreamBase}/blocked-427.mp4`)}`,
      );
      assert.equal(r427.status, 427);
      assert.equal(r427.headers.get('x-dlix-upstream-status'), '427');
      await r427.body?.cancel();

      // Shaka HEVC error triggered by upstream 426 MUST NOT mislabel as HEVC unsupported
      const hevcDashStream: StreamItem = {
        quality: '1080p (DASH HEVC)',
        url: '/api/proxy/stream.mpd?u=https://sbcdnw.hakunaymatata.com/test.mpd',
        rawUrl: 'https://sbcdnw.hakunaymatata.com/v/h265/test.mpd',
        format: 'dash',
        provider: 'moviebox',
        playbackMode: 'proxied',
      };
      const shaka426 = classifyShakaPlaybackError(
        { code: 1001, data: [hevcDashStream.url, 426] },
        hevcDashStream,
        CAPS_NO_HEVC,
      );
      assert.equal(shaka426.category, 'provider_access_restricted');
      assert.equal(shaka426.httpStatus, 426);
      assert.doesNotMatch(shaka426.message, /HEVC.*not supported/i);
      assert.equal(shouldBlockPlayerFallback(shaka426.category), true);
    });

    // 3. Expired signed URLs & isolation (no hostname poisoning)
    await runCase('3. Expired signed URLs and isolated resource handling', async () => {
      const nowMs = 1_800_000_000_000;
      const expiredSec = Math.floor((nowMs - 60_000) / 1000);
      const validSec = Math.floor((nowMs + 3_600_000) / 1000);

      const expiredUrl = `https://cdn.example.com/movie_1080.mp4?sign=dead&t=${expiredSec}`;
      const validUrlSameHost = `https://cdn.example.com/movie_720.mp4?sign=live&t=${validSec}`;

      assert.equal(parseSignedUrlExpiry(expiredUrl), expiredSec * 1000);
      assert.equal(isSignedUrlExpired(expiredSec * 1000, nowMs), true);
      assert.equal(isSignedUrlExpired(validSec * 1000, nowMs), false);

      // Client playback plan fails fast on expired signed URL without initializing player loop
      const expiredPlan = selectPlaybackPlan(
        {
          quality: '1080p',
          rawUrl: expiredUrl,
          url: `/api/proxy/stream.mp4?u=${encodeURIComponent(expiredUrl)}`,
          format: 'mp4',
          provider: 'moviebox',
          playbackMode: 'proxied',
          expiresAt: expiredSec * 1000,
        },
        CAPS_NO_HEVC,
        false,
        nowMs,
      );
      assert.equal(expiredPlan.precheckError?.category, 'expired_signed_url');

      // Server resolver keeps valid resource on SAME host when another resource returns 403/expired
      const mixedHostResolution = await resolvePlayableStreams(
        {
          provider: 'moviebox',
          streamList: [
            {
              quality: '1080p',
              rawUrl: 'https://cdn.example.com/expired-resource.mp4',
              url: '/api/proxy/stream.mp4?u=expired',
              format: 'mp4',
            },
            {
              quality: '720p',
              rawUrl: validUrlSameHost,
              url: '/api/proxy/stream.mp4?u=valid',
              format: 'mp4',
            },
          ],
          subTitleList: [],
        },
        {
          nowMs,
          probe: async (url) =>
            url.includes('expired-resource') ? { status: 403 } : { status: 206 },
        },
      );
      assert.equal(mixedHostResolution.availability, 'playable');
      assert.equal(mixedHostResolution.streamList.length, 1);
      assert.equal(mixedHostResolution.streamList[0].quality, '720p');
    });

    // 4. Browser CORS failures
    await runCase('4. Browser CORS failure classification and no retry storm', () => {
      const directHlsStream: StreamItem = {
        quality: '1080p',
        rawUrl: 'https://origin-blocked.example.com/master.m3u8',
        url: '/api/proxy/stream.m3u8?u=https%3A%2F%2Forigin-blocked.example.com%2Fmaster.m3u8',
        format: 'hls',
        provider: 'castle',
        playbackMode: 'direct',
        requiresCustomHeaders: false,
      };
      const plan = selectPlaybackPlan(directHlsStream, CAPS_NO_HEVC, false);
      assert.equal(plan.targetUrl, directHlsStream.rawUrl);
      assert.equal(plan.playbackMode, 'direct');

      const shakaCors = classifyShakaPlaybackError(
        { code: 1001, data: [directHlsStream.rawUrl, 0] },
        directHlsStream,
        CAPS_NO_HEVC,
      );
      assert.equal(shakaCors.category, 'cors_restricted');
      assert.equal(shouldBlockPlayerFallback(shakaCors.category), true);

      const hlsCors = classifyHlsPlaybackError(
        { type: 'networkError', details: 'manifestLoadError', response: { code: 0 }, fatal: true },
        directHlsStream,
      );
      assert.equal(hlsCors.category, 'cors_restricted');

      const nativeCors = classifyNativeMediaError({
        probeCorsOrNetwork: true,
        stream: { ...directHlsStream, format: 'mp4' },
      });
      assert.equal(nativeCors.category, 'cors_restricted');

      const explicitCors = classifyCorsPlaybackError('No Access-Control-Allow-Origin', 'moviebox');
      assert.equal(explicitCors.category, 'cors_restricted');
    });

    // 5. Valid HLS playback (planning + proxy rewriting + obfuscated .jpg TS MIME fix)
    await runCase('5. Valid HLS playback and Castle .jpg TS proxy', async () => {
      const hlsStream: StreamItem = {
        quality: '1080p',
        rawUrl: `${upstreamBase}/castle/master.m3u8`,
        url: `/api/proxy/stream.m3u8?u=${encodeURIComponent(`${upstreamBase}/castle/master.m3u8`)}`,
        format: 'hls',
        provider: 'castle',
        playbackMode: 'proxied',
        requiresCustomHeaders: true,
      };
      const plan = selectPlaybackPlan(hlsStream, CAPS_NO_HEVC, false);
      assert.equal(plan.preferredEngine, 'shaka');
      assert.equal(plan.allowHlsJsFallback, true);
      assert.equal(plan.targetUrl, hlsStream.url);

      const m3u8Res = await fetch(`${proxyBase}${hlsStream.url}`);
      const m3u8Text = await m3u8Res.text();
      assert.equal(m3u8Res.status, 200);
      assert.match(m3u8Text, /^#EXTM3U/);
      const segLine = m3u8Text.split('\n').find((l) => l.startsWith('/api/proxy/stream'));
      assert.ok(segLine, 'Expected rewritten proxy segment line in M3U8');

      const segRes = await fetch(`${proxyBase}${segLine}`);
      const segBuf = Buffer.from(await segRes.arrayBuffer());
      assert.equal(segRes.status, 200);
      assert.equal(segRes.headers.get('content-type'), 'video/mp2t');
      assert.equal(segBuf[0], 0x47); // MPEG-TS sync byte preserved
    });

    // 6. Valid DASH playback & signed MPD <BaseURL> preservation
    await runCase('6. Valid DASH playback and MPD BaseURL signed query handling', async () => {
      const dashStream: StreamItem = {
        quality: '1080p',
        rawUrl: `${upstreamBase}/dash/manifest.mpd`,
        url: `/api/proxy/stream.mpd?u=${encodeURIComponent(`${upstreamBase}/dash/manifest.mpd`)}`,
        format: 'dash',
        provider: 'mxplayer',
        playbackMode: 'proxied',
      };
      const plan = selectPlaybackPlan(dashStream, CAPS_NO_HEVC, false);
      assert.equal(plan.preferredEngine, 'shaka');
      assert.equal(plan.allowHlsJsFallback, false);

      const normalized = normalizeDashBaseUrl('https://cdn.example.com/v/dir?sign=abc&t=1999999999');
      assert.equal(normalized, 'https://cdn.example.com/v/dir/?sign=abc&t=1999999999');

      const rawMpd = '<MPD><Period><BaseURL>media/?sign=s1&t=1999999999</BaseURL></Period></MPD>';
      const rewrittenMpd = rewriteMpdContent(rawMpd, `${upstreamBase}/dash/manifest.mpd`, {});
      assert.doesNotMatch(rewrittenMpd, /t=1999999999\//);

      const mpdRes = await fetch(`${proxyBase}${dashStream.url}`);
      const mpdBody = await mpdRes.text();
      assert.equal(mpdRes.status, 200);
      assert.match(mpdRes.headers.get('content-type') || '', /application\/dash\+xml/);
      const baseMatch = mpdBody.match(/<BaseURL>([^<]+)<\/BaseURL>/i);
      assert.ok(baseMatch?.[1], 'Expected rewritten <BaseURL> in MPD');

      const segRes = await fetch(`${proxyBase}${baseMatch![1]}init.mp4`, {
        headers: { Range: 'bytes=0-3' },
      });
      assert.equal(segRes.status, 206);
      assert.equal(await segRes.text(), 'ftyp');
    });

    // 7. Progressive MP4 playback
    await runCase('7. Progressive MP4 playback plan & direct vs proxied selection', () => {
      const directMp4: StreamItem = {
        quality: '720p',
        rawUrl: `${upstreamBase}/video.mp4`,
        url: `/api/proxy/stream.mp4?u=${encodeURIComponent(`${upstreamBase}/video.mp4`)}`,
        format: 'mp4',
        playbackMode: 'direct',
        requiresCustomHeaders: false,
      };
      const directPlan = selectPlaybackPlan(directMp4, CAPS_NO_HEVC, false);
      assert.equal(directPlan.preferredEngine, 'native');
      assert.equal(directPlan.targetUrl, directMp4.rawUrl);
      assert.equal(directPlan.allowHlsJsFallback, false);

      const proxiedMp4: StreamItem = {
        ...directMp4,
        provider: 'moviebox',
        playbackMode: 'proxied',
        requiresCustomHeaders: true,
        headers: { Referer: 'https://mzfi.me/' },
      };
      const proxiedPlan = selectPlaybackPlan(proxiedMp4, CAPS_NO_HEVC, false);
      assert.equal(proxiedPlan.preferredEngine, 'native');
      assert.equal(proxiedPlan.targetUrl, proxiedMp4.url);
    });

    // 8. DRM error handling
    await runCase('8. Authorized DRM configuration & DRM error handling', () => {
      const drmMp4: StreamItem = {
        quality: '1080p',
        url: '/api/proxy/stream.mpd?u=https://licensed.example.com/stream.mpd',
        format: 'mp4',
        drm: { licenseServers: { 'com.widevine.alpha': 'https://license.example.com/wv' } },
      };
      const plan = selectPlaybackPlan(drmMp4, CAPS_NO_HEVC, true);
      assert.equal(plan.preferredEngine, 'shaka');

      const drmErr = classifyShakaPlaybackError({ code: 6007, message: 'License status 403' }, drmMp4, CAPS_NO_HEVC);
      assert.equal(drmErr.category, 'drm_failed');
      assert.equal(shouldBlockPlayerFallback(drmErr.category), true);
      assert.match(drmErr.message, /DRM license/i);
    });

    // 9. One provider failing while other providers remain available
    await runCase('9. One provider failing while other providers stay available', async () => {
      const resolved = await resolvePlayWithProviderFallback({
        primaryProvider: 'moviebox',
        targetProvider: 'moviebox',
        subjectId: 'mb_123',
        season: 1,
        episode: 1,
        region: 'IN',
        titleHint: 'Test Movie',
        fetchProviderPlay: async (prov): Promise<PlayInfo> => {
          if (prov === 'moviebox') {
            return {
              provider: 'moviebox',
              streamList: [
                {
                  quality: '1080p',
                  rawUrl: 'https://bcdnxw.hakunaymatata.com/test.mp4',
                  url: '/api/proxy/stream.mp4?u=mb',
                  format: 'mp4',
                },
              ],
              subTitleList: [],
              resolvedTitle: 'Test Movie',
            };
          }
          return {
            provider: 'castle',
            streamList: [
              {
                quality: '1080p',
                rawUrl: 'https://img.hscow.com/castle.m3u8',
                url: '/api/proxy/stream.m3u8?u=castle',
                format: 'hls',
              },
            ],
            subTitleList: [],
            resolvedTitle: 'Test Movie',
          };
        },
        findCandidates: async () => [{ id: 'castle_55', provider: 'castle' }],
        probe: async (url) => (url.includes('hakunaymatata') ? { status: 426 } : { status: 206 }),
      });

      assert.equal(resolved.availability, 'playable');
      assert.equal(resolved.provider, 'castle');
      assert.equal(resolved.streamList.length, 1);
    });

    // 10. Provider fallback continuing after an individual candidate fails
    await runCase('10. Provider fallback continues past throwing/failing candidate', async () => {
      const attempted: string[] = [];
      const resolved = await resolvePlayWithProviderFallback({
        primaryProvider: 'moviebox',
        targetProvider: 'moviebox',
        subjectId: 'mb_123',
        season: 1,
        episode: 1,
        region: 'IN',
        titleHint: 'Fallback Show',
        fetchProviderPlay: async (prov): Promise<PlayInfo> => {
          attempted.push(prov);
          if (prov === 'moviebox') throw new Error('MovieBox network timeout');
          if (prov === 'pikashow') throw new Error('PikaShow parser threw exception');
          if (prov === 'anifam') {
            return {
              provider: 'anifam',
              streamList: [
                {
                  quality: 'Auto (HLS)',
                  rawUrl: 'https://anifam.cdn/404.m3u8',
                  url: '/api/proxy/stream.m3u8?u=404',
                  format: 'hls',
                },
              ],
              subTitleList: [],
            };
          }
          return {
            provider: 'castle',
            streamList: [
              {
                quality: '720p',
                rawUrl: 'https://img.hscow.com/ok.m3u8',
                url: '/api/proxy/stream.m3u8?u=ok',
                format: 'hls',
              },
            ],
            subTitleList: [],
          };
        },
        findCandidates: async () => [
          { id: 'ps_1', provider: 'pikashow' },
          { id: 'af_2', provider: 'anifam' },
          { id: 'c_3', provider: 'castle' },
        ],
        probe: async (url) => (url.includes('404.m3u8') ? { status: 404 } : { status: 200 }),
      });

      assert.deepEqual(attempted, ['moviebox', 'pikashow', 'anifam', 'castle']);
      assert.equal(resolved.availability, 'playable');
      assert.equal(resolved.provider, 'castle');
    });

    // 11. MovieBox metadata remaining accessible when playback is unavailable
    await runCase('11. MovieBox unavailable state keeps clean error without crashing', async () => {
      const resolved = await resolvePlayWithProviderFallback({
        primaryProvider: 'moviebox',
        targetProvider: 'moviebox',
        subjectId: 'mb_meta_only',
        season: 1,
        episode: 1,
        region: 'IN',
        titleHint: 'Exclusive Title',
        fetchProviderPlay: async () => ({
          provider: 'moviebox',
          resolvedTitle: 'Exclusive Title',
          streamList: [
            {
              quality: '1080p',
              rawUrl: 'https://bcdnxw.hakunaymatata.com/only-mb.mp4',
              url: '/api/proxy/stream.mp4?u=mb',
              format: 'mp4',
            },
          ],
          subTitleList: [{ language: 'English', url: '/api/proxy/subtitle?u=en', format: 'vtt' }],
        }),
        findCandidates: async () => [],
        probe: async () => ({ status: 426 }),
      });

      assert.equal(resolved.availability, 'unavailable');
      assert.equal(resolved.streamList.length, 0);
      assert.equal(resolved.resolvedTitle, 'Exclusive Title');
      assert.equal(resolved.subTitleList.length, 1);
      assert.equal(resolved.unavailableReason?.category, 'provider_access_restricted');
      assert.equal(resolved.unavailableReason?.httpStatus, 426);
      assert.equal(resolved.unavailableReason?.suggestSwitchProvider, true);

      // Simulate client Rate Limit & Timeout errors cleanly too
      const rateLimitErr = classifyHttpPlaybackError(429, { provider: 'moviebox' });
      assert.equal(rateLimitErr.category, 'rate_limited');
      const timeoutErr = classifyNativeMediaError({ probeTimedOut: true });
      assert.equal(timeoutErr.category, 'network_timeout');
    });

    // 12. Production configuration contains no localhost or personal computer dependency
    await runCase('12. Production config has no localhost or obsolete MovieBox bypass', () => {
      assert.equal(fs.existsSync(path.join(ROOT_DIR, 'cloudflare-worker')), false);

      const filesToAudit = [
        'src/lib/api.ts',
        'src/lib/playbackErrors.ts',
        'src/lib/shakaEngine.ts',
        'src/pages/SettingsView.tsx',
        'src/components/DetailModal.tsx',
        'src/components/DlixVideoPlayer.tsx',
        'src/App.tsx',
        'server/utils/proxy.ts',
        'server/utils/playbackResolver.ts',
        'server/index.ts',
      ];

      const forbiddenPatterns = [
        /127\.0\.0\.1/,
        /localhost/i,
        /MovieBox 426 Bypass/i,
        /dlix_stream_relay_base/,
        /STREAM_RELAY_BASE/,
        /Local \(:3001\)/,
        /npm start/,
      ];

      for (const rel of filesToAudit) {
        const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
        for (const pat of forbiddenPatterns) {
          assert.equal(pat.test(content), false, `Found forbidden pattern ${pat} in ${rel}`);
        }
      }

      // Verify GitHub Pages hostname falls back to deployed Render cloud backend
      (globalThis as unknown as { window?: { location: { hostname: string } } }).window = {
        location: { hostname: 'ggboie20.github.io' },
      };
      try {
        assert.equal(getApiBase(), 'https://dlix.onrender.com');
      } finally {
        delete (globalThis as unknown as { window?: unknown }).window;
      }
    });

    console.log(`\nAll ${results.length} automated recovery tests passed.`);
  } finally {
    await closeServer(proxyHttp);
    await closeServer(upstreamServer);
  }
}

void runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
