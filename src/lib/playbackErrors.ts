import type {
  PlaybackErrorCategory,
  PlaybackMode,
  PlaybackProviderId,
  StreamItem,
  StructuredPlaybackError,
} from '../../shared/types';
import type { CodecCapabilities } from './playerCapabilities';
import { isStreamSupported } from './playerCapabilities';

export type StreamFormatKind = 'dash' | 'hls' | 'mp4';

export interface PlaybackPlan {
  format: StreamFormatKind;
  playbackMode: PlaybackMode;
  targetUrl: string;
  preferredEngine: 'native' | 'shaka' | 'hlsjs';
  allowHlsJsFallback: boolean;
  precheckError?: StructuredPlaybackError;
}

export function classifyStreamFormat(stream: Pick<StreamItem, 'url' | 'rawUrl' | 'format'>): StreamFormatKind {
  const urlLower = (stream.url || stream.rawUrl || '').toLowerCase();
  if (stream.format === 'dash' || urlLower.includes('.mpd')) return 'dash';
  if (stream.format === 'hls' || urlLower.includes('.m3u8')) return 'hls';
  if (stream.format === 'mp4' || urlLower.includes('.mp4')) return 'mp4';
  return 'hls';
}

export function isStreamUrlExpiredClient(
  stream?: Pick<StreamItem, 'expiresAt'>,
  nowMs: number = Date.now(),
  skewMs: number = 5000,
): boolean {
  return Boolean(stream?.expiresAt && stream.expiresAt > 0 && nowMs + skewMs >= stream.expiresAt);
}

/**
 * Prevents futile fallback to secondary engines/qualities on confirmed upstream HTTP,
 * authorization, CORS, or DRM rejections.
 */
export function shouldBlockPlayerFallback(category: PlaybackErrorCategory): boolean {
  return (
    category === 'provider_access_restricted' ||
    category === 'auth_failed' ||
    category === 'expired_signed_url' ||
    category === 'cors_restricted' ||
    category === 'drm_failed' ||
    category === 'rate_limited'
  );
}

export function selectPlaybackPlan(
  stream: StreamItem,
  caps: CodecCapabilities,
  hasDrm: boolean,
  nowMs: number = Date.now(),
): PlaybackPlan {
  const format = classifyStreamFormat(stream);
  const hasCustomHeaders =
    Boolean(stream.requiresCustomHeaders) ||
    Boolean(stream.headers && Object.keys(stream.headers).length > 0) ||
    Boolean(stream.cookie);
  const playbackMode: PlaybackMode =
    stream.playbackMode ?? (hasCustomHeaders ? 'proxied' : 'direct');

  const canUseDirectUrl =
    playbackMode === 'direct' && !hasCustomHeaders && Boolean(stream.rawUrl?.startsWith('http'));
  const targetUrl = canUseDirectUrl ? stream.rawUrl! : stream.url;

  const expired = isStreamUrlExpiredClient(stream, nowMs);
  const precheckError = expired
    ? classifyHttpPlaybackError(403, {
        provider: stream.provider,
        expired: true,
        detail: 'Stream URL expiry timestamp elapsed before initialization',
      })
    : undefined;

  if (format === 'mp4' && !hasDrm) {
    return {
      format,
      playbackMode,
      targetUrl,
      preferredEngine: 'native',
      allowHlsJsFallback: false,
      precheckError,
    };
  }

  if (hasDrm || format === 'dash') {
    return {
      format,
      playbackMode,
      targetUrl,
      preferredEngine: 'shaka',
      allowHlsJsFallback: false,
      precheckError,
    };
  }

  // HLS stream
  if (caps.mse) {
    return {
      format,
      playbackMode,
      targetUrl,
      preferredEngine: 'shaka',
      allowHlsJsFallback: true,
      precheckError,
    };
  }

  return {
    format,
    playbackMode,
    targetUrl,
    preferredEngine: caps.nativeHls ? 'native' : 'hlsjs',
    allowHlsJsFallback: !caps.nativeHls,
    precheckError,
  };
}

function providerLabel(provider?: PlaybackProviderId): string {
  switch (provider) {
    case 'moviebox':
      return 'MovieBox';
    case 'castle':
      return 'Castle';
    case 'pikashow':
      return 'PikaShow';
    case 'anifam':
      return 'AniFam';
    case 'mxplayer':
      return 'MX Player';
    case 'livetv':
      return 'Live TV';
    default:
      return 'Streaming source';
  }
}

export function classifyHttpPlaybackError(
  status: number,
  ctx: {
    provider?: PlaybackProviderId;
    expired?: boolean;
    detail?: string;
  } = {},
): StructuredPlaybackError {
  const name = providerLabel(ctx.provider);

  if (status === 426 || status === 427) {
    const kind =
      status === 427
        ? 'HTTP 427 (non-standard upstream edge rejection)'
        : 'HTTP 426 (upstream network restriction)';
    return {
      category: 'provider_access_restricted',
      title: `${name} Playback Restricted in Cloud`,
      message: `${name}'s media CDN rejected this cloud request with ${kind}. Title details remain available — switch to Castle, PikaShow, or another working source.`,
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
      message: `This ${name} stream token has expired (HTTP 403). Reload the title or switch streaming source.`,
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
      title: `${name} Access Denied`,
      message: `${name}'s media CDN denied access to this stream (HTTP ${status}). Try switching to another provider.`,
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
      title: `${name} Rate Limited`,
      message: `${name}'s CDN temporarily rate-limited playback requests (HTTP 429). Wait briefly or switch provider.`,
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
      title: 'Stream Not Found',
      message: `The requested playlist or media segment returned HTTP ${status}.`,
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
      title: 'Streaming Backend Error',
      message: `Upstream media proxy or server returned HTTP ${status}. Try again shortly or switch source.`,
      httpStatus: status,
      provider: ctx.provider,
      retryable: true,
      suggestSwitchProvider: true,
      technicalDetail: ctx.detail,
    };
  }

  return {
    category: 'unknown',
    title: 'Playback Error',
    message: `Playback failed with HTTP ${status}. Try another quality or provider.`,
    httpStatus: status,
    provider: ctx.provider,
    retryable: true,
    suggestSwitchProvider: true,
    technicalDetail: ctx.detail,
  };
}

export function classifyCorsPlaybackError(
  detail?: string,
  provider?: PlaybackProviderId,
): StructuredPlaybackError {
  return {
    category: 'cors_restricted',
    title: 'Direct Browser Playback Blocked by CORS',
    message: `The media CDN blocked direct cross-origin browser access (${providerLabel(provider)}). Switch to another provider or proxied source.`,
    provider,
    retryable: false,
    suggestSwitchProvider: true,
    technicalDetail: detail,
  };
}

export function classifyShakaPlaybackError(
  errObj: unknown,
  stream?: StreamItem,
  caps?: CodecCapabilities,
  nowMs: number = Date.now(),
): StructuredPlaybackError {
  const rec = errObj as {
    code?: number;
    data?: unknown[];
    detail?: { code?: number; data?: unknown[] };
    message?: string;
  };
  const code = rec?.code ?? rec?.detail?.code;
  const data = rec?.data ?? rec?.detail?.data;
  const provider = stream?.provider;
  const expired = isStreamUrlExpiredClient(stream, nowMs);

  // 1. Authorized DRM / ClearKey errors (Shaka 6xxx)
  if (typeof code === 'number' && code >= 6000 && code < 7000) {
    return {
      category: 'drm_failed',
      title: 'DRM License Error',
      message: `Authorized DRM license validation or decryption failed (Shaka ${code}).`,
      provider,
      retryable: false,
      suggestSwitchProvider: true,
      technicalDetail: rec?.message,
    };
  }

  // 2. HTTP & network rejections (Shaka 1xxx) BEFORE inspecting local codec support
  const dataHttpStatus = Array.isArray(data) ? Number(data[1]) : Number.NaN;
  if (code === 1001 && Number.isFinite(dataHttpStatus) && dataHttpStatus >= 400) {
    return classifyHttpPlaybackError(dataHttpStatus, {
      provider,
      expired,
      detail: `Shaka 1001 / HTTP ${dataHttpStatus}`,
    });
  }

  if (code === 1001 && stream?.playbackMode === 'direct' && (dataHttpStatus === 0 || Number.isNaN(dataHttpStatus))) {
    return classifyCorsPlaybackError(`Shaka network error ${code} on direct origin`, provider);
  }

  if (code === 1003 || (typeof rec?.message === 'string' && /timeout|timed out/i.test(rec.message))) {
    return {
      category: 'network_timeout',
      title: 'Stream Request Timed Out',
      message: 'The media server took too long to respond. Retry or switch to another provider.',
      provider,
      retryable: true,
      suggestSwitchProvider: true,
      technicalDetail: code ? `Shaka ${code}` : rec?.message,
    };
  }

  if (typeof code === 'number' && code >= 1000 && code < 2000) {
    return {
      category: 'backend_unavailable',
      title: 'Network Error Loading Stream',
      message: `Could not fetch manifest or segments (Shaka error ${code}). Check connection or switch streaming source.`,
      provider,
      retryable: true,
      suggestSwitchProvider: true,
      technicalDetail: `Shaka ${code}`,
    };
  }

  // 3. Manifest parse failures vs codec capability errors
  if (code === 4032 || code === 3014 || code === 3015 || code === 3016) {
    return {
      category: 'unsupported_codec',
      title: 'Unsupported Codec or Container',
      message: `This browser cannot decode the stream format (Shaka ${code}). Choose an H.264 / HLS quality instead.`,
      provider,
      retryable: false,
      suggestSwitchProvider: true,
      technicalDetail: `Shaka ${code}`,
    };
  }

  if (typeof code === 'number' && code >= 4000 && code < 5000) {
    return {
      category: 'invalid_manifest',
      title: 'Invalid or Empty Manifest',
      message: `The media manifest could not be parsed (Shaka ${code}). Try another source or quality.`,
      provider,
      retryable: false,
      suggestSwitchProvider: true,
      technicalDetail: `Shaka ${code}`,
    };
  }

  // Only inspect client codec compatibility if no upstream network/manifest/DRM cause matched
  if (stream && caps) {
    const compat = isStreamSupported(stream, caps);
    if (!compat.supported && compat.reason) {
      return {
        category: 'unsupported_codec',
        title: 'Unsupported Stream Codec',
        message: `${compat.reason} Select an H.264 or compatible stream.`,
        provider,
        retryable: false,
        suggestSwitchProvider: false,
      };
    }
  }

  return {
    category: 'unknown',
    title: 'Playback Error',
    message: code ? `Unable to play stream (Shaka error ${code}).` : 'Unable to initialize playback engine.',
    provider,
    retryable: true,
    suggestSwitchProvider: true,
    technicalDetail: rec?.message,
  };
}

export function classifyHlsPlaybackError(
  data: {
    type?: string;
    details?: string;
    response?: { code?: number };
    fatal?: boolean;
  },
  stream?: StreamItem,
  nowMs: number = Date.now(),
): StructuredPlaybackError {
  const provider = stream?.provider;
  const expired = isStreamUrlExpiredClient(stream, nowMs);
  const code = data.response?.code;

  if (typeof code === 'number' && code >= 400) {
    return classifyHttpPlaybackError(code, {
      provider,
      expired,
      detail: `hls.js ${data.details || 'http'} (${code})`,
    });
  }

  if (code === 0 && stream?.playbackMode === 'direct') {
    return classifyCorsPlaybackError(`hls.js ${data.details || 'networkError'} (CORS/opaque)`, provider);
  }

  const details = (data.details || '').toLowerCase();
  if (details.includes('timeout')) {
    return {
      category: 'network_timeout',
      title: 'HLS Request Timed Out',
      message: 'The HLS server timed out while fetching media segments.',
      provider,
      retryable: true,
      suggestSwitchProvider: true,
      technicalDetail: data.details,
    };
  }

  if (details.includes('manifestparsing') || details.includes('levelempty') || details.includes('fragparsing')) {
    return {
      category: 'invalid_manifest',
      title: 'Invalid HLS Playlist or Segment',
      message: 'The HLS playlist or segment data could not be parsed.',
      provider,
      retryable: false,
      suggestSwitchProvider: true,
      technicalDetail: data.details,
    };
  }

  if (details.includes('incompatible') || details.includes('addsourcebuffer') || details.includes('mediasource')) {
    return {
      category: 'unsupported_codec',
      title: 'Unsupported HLS Codec',
      message: 'This browser could not decode the HLS video or audio codec.',
      provider,
      retryable: false,
      suggestSwitchProvider: false,
      technicalDetail: data.details,
    };
  }

  return {
    category: 'backend_unavailable',
    title: 'HLS Playback Error',
    message: 'Unable to load HLS stream segments. Try switching source or quality.',
    provider,
    retryable: true,
    suggestSwitchProvider: true,
    technicalDetail: data.details || data.type,
  };
}

export function classifyNativeMediaError(params: {
  mediaErrorCode?: number;
  probeStatus?: number;
  probeTimedOut?: boolean;
  probeCorsOrNetwork?: boolean;
  stream?: StreamItem;
  caps?: CodecCapabilities;
  nowMs?: number;
}): StructuredPlaybackError {
  const provider = params.stream?.provider;
  const expired = isStreamUrlExpiredClient(params.stream, params.nowMs);

  // 1. Check upstream HTTP probe response before assuming codec failure
  if (typeof params.probeStatus === 'number' && params.probeStatus >= 400) {
    return classifyHttpPlaybackError(params.probeStatus, {
      provider,
      expired,
      detail: `Native <video> HTTP ${params.probeStatus}`,
    });
  }

  if (params.probeTimedOut) {
    return {
      category: 'network_timeout',
      title: 'Media Request Timed Out',
      message: 'The media server timed out while starting playback.',
      provider,
      retryable: true,
      suggestSwitchProvider: true,
    };
  }

  if (params.probeCorsOrNetwork && params.stream?.playbackMode === 'direct') {
    return classifyCorsPlaybackError('Direct media probe failed in browser', provider);
  }

  if (params.probeCorsOrNetwork) {
    return {
      category: 'backend_unavailable',
      title: 'Media Server Unreachable',
      message: 'Unable to reach the streaming backend or media server.',
      provider,
      retryable: true,
      suggestSwitchProvider: true,
    };
  }

  // 2. Client decode / codec support (HTMLMediaElement MEDIA_ERR_DECODE=3, SRC_NOT_SUPPORTED=4)
  if (params.stream && params.caps) {
    const compat = isStreamSupported(params.stream, params.caps);
    if (!compat.supported && compat.reason) {
      return {
        category: 'unsupported_codec',
        title: 'Unsupported Video Codec',
        message: `${compat.reason} Select an H.264 stream instead.`,
        provider,
        retryable: false,
        suggestSwitchProvider: false,
      };
    }
  }

  if (params.mediaErrorCode === 3 || params.mediaErrorCode === 4) {
    return {
      category: 'unsupported_codec',
      title: 'Format Not Supported',
      message: 'This media container or codec is unsupported or corrupted in this browser.',
      provider,
      retryable: false,
      suggestSwitchProvider: true,
      technicalDetail: `HTMLMediaElement.error.code=${params.mediaErrorCode}`,
    };
  }

  return {
    category: 'unknown',
    title: 'Playback Error',
    message: 'Unable to play video stream. Try another quality or provider.',
    provider,
    retryable: true,
    suggestSwitchProvider: true,
  };
}
