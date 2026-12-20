import type HlsType from 'hls.js';
import type shakaType from 'shaka-player';
import type { StreamItem } from '@shared/types';
import { assetUrl } from './assets';
import { detectCodecCapabilities, detectStreamVideoCodec, isStreamSupported } from './playerCapabilities';

export type ActiveEngineKind = 'shaka' | 'shaka-wasm' | 'hlsjs' | 'native';

export interface AdaptiveLevel {
  id: number;
  label: string;
  height: number;
  bandwidth?: number;
  videoCodec?: string;
  audioCodec?: string;
}

export interface AudioTrackOption {
  id: string;
  index: number;
  language?: string;
  role?: string;
  name: string;
  codecs?: string;
}

export interface DrmLicenseConfig {
  /** Authorized Widevine / PlayReady / FairPlay license server URLs keyed by key system */
  licenseServers?: Record<string, string>;
  /** Authorized ClearKey pairs keyed by keyId (hex) -> key (hex) */
  clearKeys?: Record<string, string>;
}

export interface EngineCallbacks {
  onEngineChange: (engine: ActiveEngineKind) => void;
  onLevelsChange: (levels: AdaptiveLevel[], activeId: number, currentHeight: number | null) => void;
  onCurrentHeightChange: (height: number | null) => void;
  onAudioTracksChange: (tracks: AudioTrackOption[], activeId: string) => void;
  onBufferingChange: (buffering: boolean) => void;
  onFatalError: (message: string) => void;
}

export interface PlaybackHandle {
  engine: ActiveEngineKind;
  setAutoQuality: () => void;
  selectQuality: (levelId: number) => void;
  selectAudioTrack: (trackId: string) => void;
  destroy: () => Promise<void>;
}

export function classifyStreamFormat(stream: Pick<StreamItem, 'url' | 'format'>): 'dash' | 'hls' | 'mp4' {
  const urlLower = stream.url.toLowerCase();
  if (stream.format === 'dash' || urlLower.includes('.mpd')) return 'dash';
  if (stream.format === 'hls' || urlLower.includes('.m3u8')) return 'hls';
  if (stream.format === 'mp4' || urlLower.includes('.mp4')) return 'mp4';
  // Proxy streams without an explicit extension default to HLS
  return 'hls';
}

function formatHttpBlockMessage(status: number): string {
  const kind = status === 427 ? 'Cloudflare relay IP' : 'cloud backend IP';
  return `Upstream video CDN blocked this ${kind} (HTTP ${status}). Try switching Streaming Source to Castle, PikaShow, or AniFam in the top bar, or run DLIX locally with "npm start" and point Settings -> Backend API Host to your PC.`;
}

function formatShakaError(errObj: unknown, stream: StreamItem): string {
  const rec = errObj as {
    code?: number;
    data?: unknown[];
    detail?: { code?: number; data?: unknown[] };
  };
  const code = rec?.code ?? rec?.detail?.code;
  const data = rec?.data ?? rec?.detail?.data;

  const compat = isStreamSupported(stream);
  if (!compat.supported && compat.reason) {
    return `${compat.reason} Please select an H.264 stream instead.`;
  }
  if (
    code === 1001 &&
    Array.isArray(data) &&
    (data[1] === 426 || data[1] === 427 || data[1] === 403 || data[1] === 429)
  ) {
    return formatHttpBlockMessage(Number(data[1]));
  }
  if (code === 4032 || code === 3016 || code === 3015) {
    return `Stream codec or container is unsupported by this browser (Shaka error ${code}). Try another stream source or quality.`;
  }
  if (code && code >= 6000 && code < 7000) {
    return `Authorized DRM license failed or expired (Shaka error ${code}).`;
  }
  if (code && code >= 1000 && code < 2000) {
    return `Network error while loading stream (Shaka error ${code}). Check your connection or switch source.`;
  }
  return code
    ? `Unable to play stream (Shaka error ${code}).`
    : 'Unable to play stream.';
}

let shakaPolyfillsInstalled = false;

export async function initializePlaybackEngine(opts: {
  video: HTMLVideoElement;
  stream: StreamItem;
  startTimeSec: number;
  qualityMode: 'auto' | 'manual';
  manualTargetHeight: number;
  drmConfig?: DrmLicenseConfig;
  lowLatencyLive?: boolean;
  callbacks: EngineCallbacks;
}): Promise<PlaybackHandle> {
  const {
    video,
    stream,
    startTimeSec,
    qualityMode,
    manualTargetHeight,
    drmConfig,
    lowLatencyLive = false,
    callbacks,
  } = opts;
  const format = classifyStreamFormat(stream);
  const caps = detectCodecCapabilities();
  const effectiveDrm = stream.drm ?? drmConfig;
  const hasDrm = Boolean(
    (effectiveDrm?.licenseServers && Object.keys(effectiveDrm.licenseServers).length > 0) ||
      (effectiveDrm?.clearKeys && Object.keys(effectiveDrm.clearKeys).length > 0),
  );

  let disposed = false;
  let hasRenderedFrame = false;
  let fallingBack = false;
  let shakaPlayer: shakaType.Player | null = null;
  let hlsInstance: HlsType | null = null;
  let nativeCleanup: (() => void) | null = null;
  let shakaListenerCleanup: (() => void) | null = null;
  let hevcUnregister: (() => void) | null = null;
  let hevcComputeDetach: (() => void) | null = null;
  let activeEngine: ActiveEngineKind = 'native';

  const onPlayingFrame = () => {
    hasRenderedFrame = true;
    callbacks.onBufferingChange(false);
  };
  video.addEventListener('playing', onPlayingFrame);

  const destroyAll = async () => {
    disposed = true;
    video.removeEventListener('playing', onPlayingFrame);
    if (nativeCleanup) {
      nativeCleanup();
      nativeCleanup = null;
    }
    if (shakaListenerCleanup) {
      shakaListenerCleanup();
      shakaListenerCleanup = null;
    }
    if (hevcComputeDetach) {
      hevcComputeDetach();
      hevcComputeDetach = null;
    }
    if (hevcUnregister) {
      hevcUnregister();
      hevcUnregister = null;
    }
    if (hlsInstance) {
      hlsInstance.destroy();
      hlsInstance = null;
    }
    if (shakaPlayer) {
      await shakaPlayer.destroy().catch(() => {});
      shakaPlayer = null;
    }
  };

  const startNativeFallback = () => {
    if (disposed) return;
    activeEngine = 'native';
    callbacks.onEngineChange('native');
    callbacks.onLevelsChange([], -1, null);
    callbacks.onAudioTracksChange([], '');

    // Avoid proxying MP4 unnecessarily through backend when no custom request headers are needed
    const hasCustomHeaders = Boolean(stream.headers && Object.keys(stream.headers).length > 0);
    const candidates =
      format === 'mp4' && stream.rawUrl && !hasCustomHeaders && stream.rawUrl !== stream.url
        ? [stream.rawUrl, stream.url]
        : [stream.url];
    let candidateIdx = 0;

    const onLoadedMeta = () => {
      if (disposed) return;
      callbacks.onBufferingChange(false);
      if (startTimeSec > 2) {
        try {
          video.currentTime = startTimeSec;
        } catch {
          // ignore seek before ready
        }
      }
      void video.play().catch(() => {});
    };

    const onCanPlay = () => {
      if (!disposed) callbacks.onBufferingChange(false);
    };

    const diagController = new AbortController();

    const onError = () => {
      if (disposed) return;
      if (candidateIdx + 1 < candidates.length) {
        candidateIdx += 1;
        video.src = candidates[candidateIdx];
        return;
      }
      const compat = isStreamSupported(stream, caps);
      if (!compat.supported && compat.reason) {
        callbacks.onFatalError(`${compat.reason} Please select an H.264 stream instead.`);
        return;
      }

      const failedUrl = candidates[candidateIdx] || stream.url;
      void (async () => {
        const timer = window.setTimeout(() => diagController.abort(), 2500);
        try {
          const probe = await fetch(failedUrl, {
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            signal: diagController.signal,
          });
          await probe.body?.cancel().catch(() => {});
          if (disposed) return;
          if (probe.status === 426 || probe.status === 427 || probe.status === 403 || probe.status === 429) {
            callbacks.onFatalError(formatHttpBlockMessage(probe.status));
            return;
          }
          if (probe.status >= 500) {
            callbacks.onFatalError(`Video proxy returned HTTP ${probe.status}. Retry or switch streaming source.`);
            return;
          }
        } catch {
          // ignore diagnostic timeout/abort
        } finally {
          window.clearTimeout(timer);
        }
        if (!disposed) {
          callbacks.onFatalError('Stream format is unsupported or unavailable in this browser. Try another quality.');
        }
      })();
    };

    video.addEventListener('loadedmetadata', onLoadedMeta);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('error', onError);
    nativeCleanup = () => {
      diagController.abort();
      video.removeEventListener('loadedmetadata', onLoadedMeta);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('error', onError);
      video.removeAttribute('src');
      video.load();
    };

    video.src = candidates[0];
  };

  const startHlsJsFallback = async (): Promise<boolean> => {
    if (disposed) return false;
    const { default: Hls } = await import('hls.js');
    if (disposed || !Hls.isSupported()) return false;

    activeEngine = 'hlsjs';
    callbacks.onEngineChange('hlsjs');

    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: lowLatencyLive,
      liveSyncDurationCount: lowLatencyLive ? 3 : 3,
      capLevelToPlayerSize: false,
      abrEwmaDefaultEstimate: 15_000_000,
      maxBufferLength: lowLatencyLive ? 20 : 35,
      maxMaxBufferLength: lowLatencyLive ? 35 : 60,
      fragLoadingMaxRetry: lowLatencyLive ? 3 : 4,
      manifestLoadingMaxRetry: lowLatencyLive ? 2 : 3,
    });
    hlsInstance = hls;

    hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
      if (disposed) return;
      callbacks.onBufferingChange(false);
      const levels: AdaptiveLevel[] = data.levels
        .map((lvl, idx) => ({
          id: idx,
          label: lvl.height ? (lvl.height >= 2160 ? '4K' : `${lvl.height}p`) : `Level ${idx + 1}`,
          height: lvl.height || 0,
          bandwidth: lvl.bitrate,
          videoCodec: lvl.videoCodec,
          audioCodec: lvl.audioCodec,
        }))
        .sort((a, b) => b.height - a.height);

      if (levels.length > 0) {
        if (qualityMode === 'manual' && manualTargetHeight > 0) {
          const matched = levels.reduce((a, b) =>
            Math.abs(b.height - manualTargetHeight) < Math.abs(a.height - manualTargetHeight) ? b : a,
          );
          hls.startLevel = matched.id;
          hls.currentLevel = matched.id;
          callbacks.onLevelsChange(levels, matched.id, matched.height || null);
        } else {
          hls.startLevel = levels[0].id;
          hls.currentLevel = -1;
          callbacks.onLevelsChange(levels, -1, levels[0].height || null);
        }
      } else {
        callbacks.onLevelsChange([], -1, null);
      }

      if (startTimeSec > 2) {
        video.currentTime = startTimeSec;
      }
      void video.play().catch(() => {});
    });

    hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
      if (disposed) return;
      const lvl = hls.levels[data.level];
      if (lvl?.height) callbacks.onCurrentHeightChange(lvl.height);
    });

    hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_evt, data) => {
      if (disposed) return;
      const tracks: AudioTrackOption[] = data.audioTracks.map((t, i) => ({
        id: String(i),
        index: i,
        language: t.lang,
        name: t.name || t.lang || `Audio ${i + 1}`,
        codecs: t.audioCodec,
      }));
      callbacks.onAudioTracksChange(tracks, String(hls.audioTrack));
    });

    hls.on(Hls.Events.ERROR, (_evt, data) => {
      if (disposed || !data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        hls.startLoad();
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
      } else {
        callbacks.onFatalError('HLS playback failed. Try switching server or quality.');
      }
    });

    hls.loadSource(stream.url);
    hls.attachMedia(video);
    return true;
  };

  if (format === 'mp4' && !hasDrm) {
    startNativeFallback();
  } else if (caps.mse) {
    // Primary engine: Google Shaka Player for MPEG-DASH (.mpd), HLS (.m3u8), and authorized DRM streams
    try {
      const { default: shaka } = await import('shaka-player');
      if (disposed) {
        return {
          engine: 'shaka',
          setAutoQuality: () => {},
          selectQuality: () => {},
          selectAudioTrack: () => {},
          destroy: destroyAll,
        };
      }

      if (!shakaPolyfillsInstalled) {
        shaka.polyfill.installAll();
        shakaPolyfillsInstalled = true;
      }

      const streamCodec = detectStreamVideoCodec(stream);
      const needsWasmHevc = !caps.video.hevc && caps.video.hevcWasm && (format === 'dash' || format === 'hls');
      let hevcPluginRecommendedConfig: Record<string, unknown> | null = null;
      let attachHevcComputeAware: ((p: unknown) => () => void) | null = null;

      if (needsWasmHevc) {
        try {
          const { registerHevcTransmuxer, recommendedPlayerConfig } = await import('@hevcjs/shaka-plugin');
          if (!disposed) {
            const absUrl = (rel: string) =>
              typeof window !== 'undefined' ? new URL(assetUrl(rel), window.location.href).toString() : rel;
            const handle = registerHevcTransmuxer(shaka, {
              workerUrl: absUrl('hevc/transcode-worker.js'),
              wasmUrl: absUrl('hevc/hevc-decode.js'),
              wasmBinaryUrl: absUrl('hevc/hevc-decode.wasm'),
            });
            hevcUnregister = () => handle.unregister();
            hevcPluginRecommendedConfig = recommendedPlayerConfig() as unknown as Record<string, unknown>;
            attachHevcComputeAware = (p: unknown) => handle.attachComputeAware(p);
          }
        } catch (err) {
          console.error('[DLIX WASM HEVC] Failed to register @hevcjs/shaka-plugin:', err);
        }
      }

      const player = new shaka.Player();
      await player.attach(video);
      if (disposed) {
        hevcUnregister?.();
        hevcUnregister = null;
        await player.destroy().catch(() => {});
        return {
          engine: 'shaka',
          setAutoQuality: () => {},
          selectQuality: () => {},
          selectAudioTrack: () => {},
          destroy: destroyAll,
        };
      }

      shakaPlayer = player;
      const usingWasmHevc = Boolean(hevcUnregister && streamCodec === 'hevc');
      activeEngine = usingWasmHevc ? 'shaka-wasm' : 'shaka';
      callbacks.onEngineChange(activeEngine);

      if (hevcPluginRecommendedConfig) {
        player.configure(hevcPluginRecommendedConfig);
        const forceWasmDiag =
          typeof window !== 'undefined' &&
          typeof window.location?.search === 'string' &&
          window.location.search.includes('hevc=wasm');
        if (forceWasmDiag) {
          player.configure({ mediaSource: { forceTransmux: true } });
        }
      }

      if (attachHevcComputeAware) {
        hevcComputeDetach = attachHevcComputeAware(player);
      }

      player.configure({
        abr: {
          enabled: qualityMode === 'auto',
          defaultBandwidthEstimate: 15_000_000,
        },
        streaming: {
          lowLatencyMode: lowLatencyLive,
          bufferingGoal: hevcPluginRecommendedConfig ? 30 : lowLatencyLive ? 12 : 30,
          rebufferingGoal: lowLatencyLive ? 1 : 2,
          retryParameters: {
            maxAttempts: 3,
          },
        },
      });

      // Only configure DRM when authorized license servers or ClearKeys are provided
      if (effectiveDrm?.licenseServers && Object.keys(effectiveDrm.licenseServers).length > 0) {
        player.configure({ drm: { servers: effectiveDrm.licenseServers } });
      }
      if (effectiveDrm?.clearKeys && Object.keys(effectiveDrm.clearKeys).length > 0) {
        player.configure({ drm: { clearKeys: effectiveDrm.clearKeys } });
      }

      const syncShakaTracks = () => {
        if (disposed || !shakaPlayer) return { variants: [], sorted: [] as AdaptiveLevel[] };
        const variants = shakaPlayer.getVariantTracks();
        const videoVariants = variants.filter((t) => (t.height ?? 0) > 0);
        const bestByHeight = new Map<number, AdaptiveLevel>();

        for (const t of videoVariants) {
          const h = t.height ?? 0;
          if (!h) continue;
          const prev = bestByHeight.get(h);
          if (!prev || (t.bandwidth ?? 0) > (prev.bandwidth ?? 0)) {
            bestByHeight.set(h, {
              id: t.id,
              label: h >= 2160 ? '4K' : `${h}p`,
              height: h,
              bandwidth: t.bandwidth ?? undefined,
              videoCodec: t.videoCodec ?? undefined,
              audioCodec: t.audioCodec ?? undefined,
            });
          }
        }

        const sorted = Array.from(bestByHeight.values()).sort((a, b) => b.height - a.height);
        const activeVariant = videoVariants.find((t) => t.active);
        const activeId = qualityMode === 'auto' ? -1 : (activeVariant?.id ?? -1);
        callbacks.onLevelsChange(sorted, activeId, activeVariant?.height ?? sorted[0]?.height ?? null);

        const audioMap = new Map<string, AudioTrackOption>();
        variants.forEach((t, idx) => {
          const lang = t.language || 'und';
          const role = (t.roles && t.roles[0]) || '';
          const key = `${lang}::${role}`;
          if (!audioMap.has(key)) {
            const label = t.label || (lang !== 'und' ? lang.toUpperCase() : `Audio ${audioMap.size + 1}`);
            audioMap.set(key, {
              id: key,
              index: idx,
              language: lang,
              role,
              name: role ? `${label} (${role})` : label,
              codecs: t.audioCodec ?? undefined,
            });
          }
        });
        const audioList = Array.from(audioMap.values());
        const activeAudioKey = activeVariant
          ? `${activeVariant.language || 'und'}::${(activeVariant.roles && activeVariant.roles[0]) || ''}`
          : (audioList[0]?.id ?? '');
        callbacks.onAudioTracksChange(audioList, audioList.length > 1 ? activeAudioKey : '');

        return { variants: videoVariants, sorted };
      };

      const onAdaptation = () => {
        if (disposed || !shakaPlayer) return;
        const active = shakaPlayer.getVariantTracks().find((t) => t.active);
        if (active?.height) callbacks.onCurrentHeightChange(active.height);
      };

      const onTracksChanged = () => {
        syncShakaTracks();
      };

      const onBuffering = (evt: unknown) => {
        if (disposed) return;
        const buffering = Boolean((evt as { buffering?: boolean })?.buffering);
        callbacks.onBufferingChange(buffering);
      };

      const fallbackToHlsJsFromShaka = async (errObj: unknown) => {
        if (disposed || fallingBack) return;
        fallingBack = true;
        if (shakaListenerCleanup) {
          shakaListenerCleanup();
          shakaListenerCleanup = null;
        }
        if (shakaPlayer) {
          await shakaPlayer.destroy().catch(() => {});
          shakaPlayer = null;
        }
        const ok = await startHlsJsFallback();
        if (!ok && !disposed) {
          if (caps.nativeHls) startNativeFallback();
          else callbacks.onFatalError(formatShakaError(errObj, stream));
        }
      };

      const onError = (evt: unknown) => {
        if (disposed) return;
        // If Shaka fails on an HLS stream (e.g. MPEG-TS segments without mux.js) before playback starts, fallback cleanly to hls.js
        if (format === 'hls' && !hasDrm && !hasRenderedFrame) {
          void fallbackToHlsJsFromShaka(evt);
          return;
        }
        callbacks.onFatalError(formatShakaError(evt, stream));
      };

      player.addEventListener('adaptation', onAdaptation);
      player.addEventListener('trackschanged', onTracksChanged);
      player.addEventListener('buffering', onBuffering);
      player.addEventListener('error', onError);
      shakaListenerCleanup = () => {
        player.removeEventListener('adaptation', onAdaptation);
        player.removeEventListener('trackschanged', onTracksChanged);
        player.removeEventListener('buffering', onBuffering);
        player.removeEventListener('error', onError);
      };

      const mimeType = format === 'dash' ? 'application/dash+xml' : 'application/x-mpegURL';
      await player.load(stream.url, startTimeSec > 2 ? startTimeSec : null, mimeType);
      if (disposed || fallingBack) {
        if (disposed && shakaPlayer) {
          await shakaPlayer.destroy().catch(() => {});
          shakaPlayer = null;
        }
        return {
          engine: activeEngine,
          setAutoQuality: () => {},
          selectQuality: () => {},
          selectAudioTrack: () => {},
          destroy: destroyAll,
        };
      }

      const synced = syncShakaTracks();
      if (qualityMode === 'manual' && synced.sorted.length > 0 && manualTargetHeight > 0) {
        const chosen = synced.sorted.reduce((a, b) =>
          Math.abs(b.height - manualTargetHeight) < Math.abs(a.height - manualTargetHeight) ? b : a,
        );
        const fullTrack = synced.variants.find((v) => v.id === chosen.id);
        if (fullTrack) {
          player.configure({ abr: { enabled: false } });
          player.selectVariantTrack(fullTrack, true);
          callbacks.onLevelsChange(synced.sorted, chosen.id, chosen.height);
        }
      }
      callbacks.onBufferingChange(false);
      void video.play().catch(() => {});
    } catch (err) {
      if (disposed) {
        return {
          engine: activeEngine,
          setAutoQuality: () => {},
          selectQuality: () => {},
          selectAudioTrack: () => {},
          destroy: destroyAll,
        };
      }
      if (shakaListenerCleanup) {
        shakaListenerCleanup();
        shakaListenerCleanup = null;
      }
      if (shakaPlayer) {
        await shakaPlayer.destroy().catch(() => {});
        shakaPlayer = null;
      }

      if (format === 'hls' && !hasDrm) {
        const hlsOk = await startHlsJsFallback();
        if (!hlsOk) {
          if (caps.nativeHls) startNativeFallback();
          else callbacks.onFatalError(formatShakaError(err, stream));
        }
      } else {
        callbacks.onFatalError(formatShakaError(err, stream));
      }
    }
  } else if (format === 'hls') {
    const hlsOk = await startHlsJsFallback();
    if (!hlsOk) {
      if (caps.nativeHls) startNativeFallback();
      else callbacks.onFatalError('HLS playback is not supported on this device.');
    }
  } else {
    callbacks.onFatalError('MediaSource Extensions (MSE) are not supported in this browser for DASH playback.');
  }

  return {
    get engine() {
      return activeEngine;
    },
    setAutoQuality: () => {
      if (shakaPlayer) {
        shakaPlayer.configure({ abr: { enabled: true } });
      }
      if (hlsInstance) {
        hlsInstance.currentLevel = -1;
      }
    },
    selectQuality: (levelId: number) => {
      if (shakaPlayer) {
        const track = shakaPlayer.getVariantTracks().find((t) => t.id === levelId);
        if (track) {
          shakaPlayer.configure({ abr: { enabled: false } });
          shakaPlayer.selectVariantTrack(track, true);
        }
      }
      if (hlsInstance) {
        hlsInstance.currentLevel = levelId;
      }
    },
    selectAudioTrack: (trackId: string) => {
      if (shakaPlayer) {
        const [language, role] = trackId.split('::');
        if (language) {
          shakaPlayer.selectAudioLanguage(language, role || undefined);
        }
      }
      if (hlsInstance) {
        const idx = parseInt(trackId, 10);
        if (!Number.isNaN(idx)) hlsInstance.audioTrack = idx;
      }
    },
    destroy: destroyAll,
  };
}
