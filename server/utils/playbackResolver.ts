import type {
  PlaybackErrorCategory,
  PlaybackMode,
  PlaybackProviderId,
  PlayInfo,
  ProviderId,
  StreamItem,
  StructuredPlaybackError,
} from '../../shared/types.js';
import { dohOpenStream, shouldPreferDoH } from './doh.js';
import {
  hasVirtualM3u8,
  isSignedUrlExpired,
  isValidMediaHttpStatus,
  mapHttpStatusToPlaybackError,
  parseSignedUrlExpiry,
} from './proxy.js';

export interface ProbeResult {
  status: number;
  headers?: Record<string, string>;
  timedOut?: boolean;
  networkError?: string;
}

export type ProbeFn = (
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
) => Promise<ProbeResult>;

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export async function defaultHttpProbe(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<ProbeResult> {
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })();

  if (!shouldPreferDoH(host)) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal,
        redirect: 'follow',
      });
      await res.body?.cancel().catch(() => {});
      const headerMap: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headerMap[k.toLowerCase()] = v;
      });
      return { status: res.status, headers: headerMap };
    } catch (err) {
      if (signal.aborted) {
        return { status: 0, timedOut: true, networkError: 'Probe request timed out' };
      }
      // Fall back to DoH if local DNS/connection failed
      try {
        const dohRes = await dohOpenStream(url, {
          method: 'GET',
          headers,
          timeoutMs: 3500,
          signal,
        });
        dohRes.stream.destroy();
        return { status: dohRes.status, headers: dohRes.headers };
      } catch (dohErr) {
        return {
          status: 0,
          networkError: dohErr instanceof Error ? dohErr.message : String(err),
        };
      }
    }
  }

  try {
    const dohRes = await dohOpenStream(url, {
      method: 'GET',
      headers,
      timeoutMs: 3500,
      signal,
    });
    dohRes.stream.destroy();
    return { status: dohRes.status, headers: dohRes.headers };
  } catch (err) {
    return {
      status: 0,
      timedOut: signal.aborted,
      networkError: err instanceof Error ? err.message : String(err),
    };
  }
}

export function inferPlaybackMode(stream: StreamItem, provider?: PlaybackProviderId): PlaybackMode {
  if (stream.playbackMode) return stream.playbackMode;
  const prov = stream.provider ?? provider;
  if (prov && prov !== 'tmdb' && prov !== 'music') {
    return 'proxied';
  }
  const hasHeaders = Boolean(stream.headers && Object.keys(stream.headers).length > 0) || Boolean(stream.cookie);
  return hasHeaders ? 'proxied' : 'direct';
}

export function annotateStreamItem(stream: StreamItem, provider?: PlaybackProviderId): StreamItem {
  const effectiveProvider = stream.provider ?? provider;
  const raw = stream.rawUrl || stream.url;
  const expiresAt = stream.expiresAt ?? parseSignedUrlExpiry(raw, stream.headers);
  const requiresCustomHeaders =
    stream.requiresCustomHeaders ??
    (Boolean(stream.headers && Object.keys(stream.headers).length > 0) ||
      Boolean(stream.cookie) ||
      effectiveProvider === 'moviebox' ||
      effectiveProvider === 'castle' ||
      effectiveProvider === 'pikashow' ||
      effectiveProvider === 'anifam' ||
      effectiveProvider === 'mxplayer');
  const playbackMode = inferPlaybackMode(stream, effectiveProvider);

  return {
    ...stream,
    provider: effectiveProvider,
    playbackMode,
    requiresCustomHeaders,
    expiresAt,
  };
}

export function annotateProviderPlayInfo(provider: PlaybackProviderId, info: PlayInfo): PlayInfo {
  return {
    ...info,
    provider: info.provider ?? provider,
    streamList: info.streamList.map((s) => annotateStreamItem(s, info.provider ?? provider)),
  };
}

const ERROR_PRIORITY: Record<PlaybackErrorCategory, number> = {
  provider_access_restricted: 100,
  expired_signed_url: 90,
  auth_failed: 85,
  cors_restricted: 80,
  drm_failed: 75,
  rate_limited: 70,
  invalid_manifest: 50,
  network_timeout: 40,
  backend_unavailable: 30,
  unsupported_codec: 20,
  unknown: 10,
};

function pickMostInformativeError(errors: StructuredPlaybackError[]): StructuredPlaybackError | undefined {
  if (errors.length === 0) return undefined;
  return [...errors].sort((a, b) => ERROR_PRIORITY[b.category] - ERROR_PRIORITY[a.category])[0];
}

export async function verifyStreamCandidate(
  stream: StreamItem,
  opts: {
    provider?: PlaybackProviderId;
    nowMs?: number;
    probe?: ProbeFn;
    timeoutMs?: number;
  } = {},
): Promise<{ ok: boolean; status?: number; error?: StructuredPlaybackError }> {
  const provider = stream.provider ?? opts.provider;
  const target = stream.rawUrl || stream.url;
  const expiresAt = stream.expiresAt ?? parseSignedUrlExpiry(target, stream.headers);

  if (isSignedUrlExpired(expiresAt, opts.nowMs)) {
    return {
      ok: false,
      status: 403,
      error: mapHttpStatusToPlaybackError(403, {
        provider,
        expired: true,
        detail: `Signed URL expired at ${new Date(expiresAt!).toISOString()}`,
      }),
    };
  }

  if (hasVirtualM3u8(target) || !target.startsWith('http')) {
    return { ok: true, status: 200 };
  }

  const probeHeaders: Record<string, string> = {
    'User-Agent': stream.headers?.['User-Agent'] ?? DEFAULT_UA,
    ...(stream.headers ?? {}),
    Range: 'bytes=0-0',
  };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeoutMs ?? 3500);
  const probe = opts.probe ?? defaultHttpProbe;

  try {
    const res = await probe(target, probeHeaders, ac.signal);
    if (isValidMediaHttpStatus(res.status)) {
      return { ok: true, status: res.status };
    }
    if (res.status >= 400) {
      return {
        ok: false,
        status: res.status,
        error: mapHttpStatusToPlaybackError(res.status, {
          provider,
          expired: isSignedUrlExpired(expiresAt, opts.nowMs),
          detail: `Upstream probe returned HTTP ${res.status}`,
        }),
      };
    }
    if (res.timedOut) {
      // Transient slow CDN header response should not poison otherwise valid sources
      return { ok: true };
    }
    return {
      ok: false,
      error: {
        category: 'backend_unavailable',
        title: 'Stream Origin Unreachable',
        message: 'Could not reach the media server for this stream.',
        provider,
        retryable: true,
        suggestSwitchProvider: true,
        technicalDetail: res.networkError,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies streams individually (never caching a per-resource 403/404 as a host failure)
 * and marks availability + structured error cleanly when no stream can play.
 */
export async function resolvePlayableStreams(
  rawPlayInfo: PlayInfo,
  opts: {
    provider?: PlaybackProviderId;
    nowMs?: number;
    probe?: ProbeFn;
    timeoutMs?: number;
  } = {},
): Promise<PlayInfo> {
  const provider = rawPlayInfo.provider ?? opts.provider;
  const annotated = annotateProviderPlayInfo(provider ?? 'moviebox', rawPlayInfo);

  if (annotated.streamList.length === 0) {
    return {
      ...annotated,
      provider,
      availability: 'unavailable',
      unavailableReason: annotated.unavailableReason ?? {
        category: 'invalid_manifest',
        title: 'No Playable Streams Found',
        message: 'No stream sources were returned for this title or episode.',
        provider,
        retryable: false,
        suggestSwitchProvider: true,
      },
    };
  }

  const results = await Promise.all(
    annotated.streamList.map((stream) =>
      verifyStreamCandidate(stream, {
        provider: stream.provider ?? provider,
        nowMs: opts.nowMs,
        probe: opts.probe,
        timeoutMs: opts.timeoutMs,
      }),
    ),
  );

  const playableStreams: StreamItem[] = [];
  const errors: StructuredPlaybackError[] = [];

  results.forEach((verdict, idx) => {
    if (verdict.ok) {
      playableStreams.push(annotated.streamList[idx]);
    } else if (verdict.error) {
      errors.push(verdict.error);
    }
  });

  if (playableStreams.length > 0) {
    return {
      ...annotated,
      provider,
      streamList: playableStreams,
      availability: 'playable',
      unavailableReason: undefined,
    };
  }

  return {
    ...annotated,
    provider,
    streamList: [],
    availability: 'unavailable',
    unavailableReason: pickMostInformativeError(errors) ?? {
      category: 'provider_access_restricted',
      title: 'Provider Playback Unavailable',
      message: 'All streams from this provider failed verification.',
      provider,
      retryable: false,
      suggestSwitchProvider: true,
    },
  };
}

export async function resolvePlayWithProviderFallback(params: {
  primaryProvider: ProviderId;
  targetProvider?: PlaybackProviderId;
  subjectId: string;
  season: number;
  episode: number;
  resourceId?: string;
  region: string;
  titleHint?: string;
  fetchProviderPlay: (
    provider: PlaybackProviderId,
    subjectId: string,
    season: number,
    episode: number,
    resourceId?: string,
    region?: string,
  ) => Promise<PlayInfo>;
  findCandidates: (
    titleHint: string,
    preferredProvider: ProviderId,
    region: string,
    excludeProviders: PlaybackProviderId[],
  ) => Promise<Array<{ id: string; provider: PlaybackProviderId }>>;
  probe?: ProbeFn;
  nowMs?: number;
}): Promise<PlayInfo> {
  const initialProvider = params.targetProvider ?? params.primaryProvider;
  let primaryResult: PlayInfo = {
    streamList: [],
    subTitleList: [],
    provider: initialProvider,
    resolvedTitle: params.titleHint || undefined,
  };

  try {
    const rawPrimary = await params.fetchProviderPlay(
      initialProvider,
      params.subjectId,
      params.season,
      params.episode,
      params.resourceId,
      params.region,
    );
    primaryResult = await resolvePlayableStreams(rawPrimary, {
      provider: initialProvider,
      probe: params.probe,
      nowMs: params.nowMs,
    });
  } catch (err) {
    primaryResult = {
      streamList: [],
      subTitleList: [],
      provider: initialProvider,
      resolvedTitle: params.titleHint || undefined,
      availability: 'unavailable',
      unavailableReason: {
        category: 'backend_unavailable',
        title: 'Provider Resolution Failed',
        message: 'The primary provider could not resolve stream sources right now.',
        provider: initialProvider,
        retryable: true,
        suggestSwitchProvider: true,
        technicalDetail: err instanceof Error ? err.message : String(err),
      },
    };
  }

  if (primaryResult.streamList.length > 0) {
    return primaryResult;
  }

  const lookupTitle = primaryResult.resolvedTitle || params.titleHint || '';
  if (!lookupTitle) {
    return {
      ...primaryResult,
      availability: 'unavailable',
      unavailableReason: primaryResult.unavailableReason ?? {
        category: 'provider_access_restricted',
        title: 'Playback Unavailable',
        message: 'No playable streams were found for this source.',
        provider: initialProvider,
        retryable: false,
        suggestSwitchProvider: true,
      },
    };
  }

  let candidates: Array<{ id: string; provider: PlaybackProviderId }> = [];
  try {
    const excluded: PlaybackProviderId[] = initialProvider === 'tmdb' ? [] : [initialProvider];
    candidates = await params.findCandidates(
      lookupTitle,
      params.primaryProvider,
      params.region,
      excluded,
    );
  } catch {
    candidates = [];
  }

  for (const cand of candidates.slice(0, 4)) {
    if (cand.id === params.subjectId && cand.provider === initialProvider) continue;
    try {
      const altRaw = await params.fetchProviderPlay(
        cand.provider,
        cand.id,
        params.season,
        params.episode,
        undefined,
        params.region,
      );
      const altResolved = await resolvePlayableStreams(altRaw, {
        provider: cand.provider,
        probe: params.probe,
        nowMs: params.nowMs,
      });
      if (altResolved.streamList.length > 0) {
        return {
          ...altResolved,
          provider: cand.provider,
          subTitleList:
            altResolved.subTitleList.length > 0
              ? altResolved.subTitleList
              : primaryResult.subTitleList,
          resolvedTitle: altResolved.resolvedTitle ?? primaryResult.resolvedTitle,
          availability: 'playable',
          unavailableReason: undefined,
        };
      }
    } catch {
      // Isolate individual candidate failure and continue checking remaining providers
    }
  }

  return {
    ...primaryResult,
    streamList: [],
    availability: 'unavailable',
    unavailableReason: primaryResult.unavailableReason ?? {
      category: 'provider_access_restricted',
      title: 'Playback Unavailable Across Cloud Sources',
      message: 'No cloud-accessible stream was available for this title. Try switching streaming source in the top bar.',
      provider: initialProvider,
      retryable: false,
      suggestSwitchProvider: true,
    },
  };
}
