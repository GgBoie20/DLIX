import type { StreamItem } from '@shared/types';

export type VideoCodecKind = 'h264' | 'hevc' | 'vp9' | 'av1' | 'unknown';

export interface CodecCapabilities {
  mse: boolean;
  nativeHls: boolean;
  pip: boolean;
  video: {
    h264: boolean;
    hevc: boolean;
    hevcWasm: boolean;
    vp9: boolean;
    av1: boolean;
  };
  audio: {
    aac: boolean;
    opus: boolean;
    ac3: boolean;
    eac3: boolean;
  };
}

let cachedCaps: CodecCapabilities | null = null;

function testMimeType(mime: string, videoEl: HTMLVideoElement | null): boolean {
  try {
    const ms = typeof window !== 'undefined' ? window.MediaSource : undefined;
    if (ms && typeof ms.isTypeSupported === 'function' && ms.isTypeSupported(mime)) {
      return true;
    }
  } catch {
    // ignore MSE errors
  }
  try {
    if (videoEl && typeof videoEl.canPlayType === 'function') {
      const res = videoEl.canPlayType(mime);
      if (res === 'probably' || res === 'maybe') return true;
    }
  } catch {
    // ignore HTMLVideoElement errors
  }
  return false;
}

export function detectCodecCapabilities(forceRefresh = false): CodecCapabilities {
  if (cachedCaps && !forceRefresh) return cachedCaps;

  const videoEl =
    typeof document !== 'undefined' ? document.createElement('video') : null;
  const mse =
    typeof window !== 'undefined' &&
    typeof window.MediaSource !== 'undefined' &&
    typeof window.MediaSource.isTypeSupported === 'function';

  const h264 =
    testMimeType('video/mp4; codecs="avc1.42E01E"', videoEl) ||
    testMimeType('video/mp4; codecs="avc1.640028"', videoEl);

  const forceWasmDiag =
    typeof window !== 'undefined' &&
    typeof window.location?.search === 'string' &&
    window.location.search.includes('hevc=wasm');

  const hevc = forceWasmDiag
    ? false
    : testMimeType('video/mp4; codecs="hvc1.1.6.L93.B0"', videoEl) ||
      testMimeType('video/mp4; codecs="hev1.1.6.L93.B0"', videoEl) ||
      testMimeType('video/mp4; codecs="hev1.1.6.L120.90"', videoEl) ||
      testMimeType('video/mp4; codecs="hvc1.1.6.L120.90"', videoEl) ||
      testMimeType('video/mp4; codecs="hev1.1.6.L93.90"', videoEl) ||
      testMimeType('video/mp4; codecs="hev1.1.6.L90.90"', videoEl) ||
      testMimeType('video/mp4; codecs="hev1.2.4.L120.B0"', videoEl) ||
      testMimeType('video/mp4; codecs="hvc1.2.4.L120.B0"', videoEl);

  const vp9 =
    testMimeType('video/webm; codecs="vp09.00.10.08"', videoEl) ||
    testMimeType('video/mp4; codecs="vp09.00.10.08"', videoEl) ||
    testMimeType('video/webm; codecs="vp9"', videoEl);

  const av1 =
    testMimeType('video/mp4; codecs="av01.0.08M.08"', videoEl) ||
    testMimeType('video/mp4; codecs="av01.0.04M.08"', videoEl) ||
    testMimeType('video/webm; codecs="av01.0.08M.08"', videoEl);

  const aac =
    testMimeType('audio/mp4; codecs="mp4a.40.2"', videoEl) ||
    testMimeType('audio/aac', videoEl);

  const opus =
    testMimeType('audio/webm; codecs="opus"', videoEl) ||
    testMimeType('audio/mp4; codecs="opus"', videoEl);

  const ac3 =
    testMimeType('audio/mp4; codecs="ac-3"', videoEl) ||
    testMimeType('audio/ac3', videoEl);

  const eac3 =
    testMimeType('audio/mp4; codecs="ec-3"', videoEl) ||
    testMimeType('audio/eac3', videoEl);

  let nativeHls = false;
  try {
    if (videoEl) {
      const hlsRes = videoEl.canPlayType('application/vnd.apple.mpegurl');
      nativeHls = hlsRes === 'probably' || hlsRes === 'maybe';
    }
  } catch {
    nativeHls = false;
  }

  const pip =
    typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);

  const hevcWasm =
    !hevc &&
    mse &&
    typeof VideoEncoder === 'function' &&
    (typeof window === 'undefined' || window.isSecureContext !== false);

  cachedCaps = {
    mse,
    nativeHls,
    pip,
    video: { h264, hevc, hevcWasm, vp9, av1 },
    audio: { aac, opus, ac3, eac3 },
  };
  return cachedCaps;
}

export function resetCodecCapabilityCache(): void {
  cachedCaps = null;
}

/**
 * Async refinement using the Web MediaCapabilities & WebCodecs APIs.
 * - Detects hardware H.265/HEVC decoders when MSE string probing is conservative.
 * - Verifies WebCodecs H.264 VideoEncoder support for client-side WASM HEVC playback.
 */
export async function probeAsyncHevcSupport(): Promise<{ nativeHevc: boolean; wasmHevc: boolean }> {
  const syncCaps = detectCodecCapabilities();
  if (syncCaps.video.hevc) return { nativeHevc: true, wasmHevc: false };

  let nativeHevc = false;
  const forceWasmDiag =
    typeof window !== 'undefined' &&
    typeof window.location?.search === 'string' &&
    window.location.search.includes('hevc=wasm');
  if (!forceWasmDiag && typeof navigator !== 'undefined' && navigator.mediaCapabilities?.decodingInfo) {
    const hevcCandidates = [
      'video/mp4; codecs="hev1.1.6.L120.90"',
      'video/mp4; codecs="hvc1.1.6.L120.90"',
      'video/mp4; codecs="hev1.1.6.L93.90"',
      'video/mp4; codecs="hvc1.1.6.L93.B0"',
    ];
    for (const contentType of hevcCandidates) {
      try {
        const info = await navigator.mediaCapabilities.decodingInfo({
          type: 'media-source',
          video: {
            contentType,
            width: 1920,
            height: 1080,
            bitrate: 2_000_000,
            framerate: 24,
          },
        });
        if (info.supported) {
          nativeHevc = true;
          break;
        }
      } catch {
        // ignore unsupported MediaCapabilities query
      }
    }
  }

  let wasmHevc = false;
  if (!nativeHevc && syncCaps.mse && typeof VideoEncoder === 'function' && typeof VideoEncoder.isConfigSupported === 'function') {
    const encodeCandidates = ['avc1.640028', 'avc1.4d0028', 'avc1.420028', 'avc1.64001f'];
    for (const codec of encodeCandidates) {
      try {
        const enc = await VideoEncoder.isConfigSupported({
          codec,
          width: 1280,
          height: 720,
          bitrate: 2_000_000,
          framerate: 24,
        });
        if (enc?.supported) {
          wasmHevc = true;
          break;
        }
      } catch {
        // try next H.264 encode profile
      }
    }
  } else if (!nativeHevc) {
    wasmHevc = syncCaps.video.hevcWasm;
  }

  if (cachedCaps) {
    cachedCaps = {
      ...cachedCaps,
      video: {
        ...cachedCaps.video,
        hevc: nativeHevc || cachedCaps.video.hevc,
        hevcWasm: !nativeHevc && wasmHevc,
      },
    };
  }
  return { nativeHevc, wasmHevc };
}

export function detectStreamVideoCodec(stream: Pick<StreamItem, 'quality' | 'url' | 'rawUrl'>): VideoCodecKind {
  const hay = `${stream.quality} ${stream.rawUrl || stream.url}`.toLowerCase();
  if (hay.includes('hevc') || hay.includes('h265') || hay.includes('h.265') || hay.includes('x265') || hay.includes('hev1') || hay.includes('hvc1')) {
    return 'hevc';
  }
  if (hay.includes('av1') || hay.includes('av01')) {
    return 'av1';
  }
  if (hay.includes('vp9') || hay.includes('vp09')) {
    return 'vp9';
  }
  if (hay.includes('h264') || hay.includes('h.264') || hay.includes('x264') || hay.includes('avc1') || hay.includes('mp4')) {
    return 'h264';
  }
  return 'unknown';
}

export function isStreamSupported(
  stream: Pick<StreamItem, 'quality' | 'url' | 'rawUrl' | 'format'>,
  caps: CodecCapabilities = detectCodecCapabilities(),
): { supported: boolean; codec: VideoCodecKind; via?: 'native' | 'wasm'; reason?: string } {
  const codec = detectStreamVideoCodec(stream);
  if (codec === 'hevc') {
    if (caps.video.hevc) {
      return { supported: true, codec, via: 'native' };
    }
    const isDashOrHls =
      stream.format === 'dash' ||
      stream.format === 'hls' ||
      stream.url.toLowerCase().includes('.mpd') ||
      stream.url.toLowerCase().includes('.m3u8');
    if (caps.video.hevcWasm && isDashOrHls) {
      return { supported: true, codec, via: 'wasm' };
    }
    return {
      supported: false,
      codec,
      reason: 'HEVC (H.265) decoding requires native OS HEVC or WebCodecs DASH support.',
    };
  }
  if (codec === 'av1' && !caps.video.av1) {
    return {
      supported: false,
      codec,
      reason: 'AV1 decoding is not supported by this browser/device.',
    };
  }
  if (codec === 'vp9' && !caps.video.vp9) {
    return {
      supported: false,
      codec,
      reason: 'VP9 decoding is not supported by this browser/device.',
    };
  }
  return { supported: true, codec, via: 'native' };
}

export function parseStreamResolution(quality: string): number {
  const q = quality.toLowerCase();
  if (q.includes('4k') || q.includes('2160')) return 2160;
  const m = q.match(/(\d{3,4})p?/);
  return m ? parseInt(m[1], 10) : 0;
}

export function selectBestStreamIndex(
  list: StreamItem[],
  mode: 'auto' | 'manual',
  preferredQuality: string,
  caps: CodecCapabilities = detectCodecCapabilities(),
): number {
  if (!list.length) return 0;

  const indexed = list.map((s, idx) => {
    const compat = isStreamSupported(s, caps);
    return {
      s,
      idx,
      res: parseStreamResolution(s.quality),
      supported: compat.supported,
      isNative: compat.via !== 'wasm',
      isAutoMaster: /\bauto\b/i.test(s.quality) && (s.format === 'hls' || s.format === 'dash'),
    };
  });

  const compatible = indexed.filter((x) => x.supported);
  const pool = compatible.length > 0 ? compatible : indexed;

  if (mode === 'auto') {
    pool.sort((a, b) => {
      // Prefer zero-CPU native streams over software WASM HEVC in Auto mode
      if (a.isNative !== b.isNative) return Number(b.isNative) - Number(a.isNative);
      if (b.res !== a.res) return b.res - a.res;
      return Number(b.isAutoMaster) - Number(a.isAutoMaster);
    });
    return pool[0]?.idx ?? 0;
  }

  const pref = preferredQuality.toLowerCase();
  const targetNum = pref === '4k' ? 2160 : parseInt(pref, 10) || 1080;

  let bestIdx = pool[0]?.idx ?? 0;
  let bestDiff = Infinity;
  for (const item of pool) {
    if (item.res > 0) {
      const diff = Math.abs(item.res - targetNum);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = item.idx;
      }
    }
  }
  return bestIdx;
}
