import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Captions,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  FastForward,
  Gauge,
  Globe,
  HelpCircle,
  Languages,
  ListVideo,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Settings,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import type {
  PlaybackProviderId,
  ProviderId,
  SeasonInfo,
  StreamItem,
  StructuredPlaybackError,
  SubtitleItem,
} from '@shared/types';
import { findActiveSubtitleText, parseVttCues, type SubtitleCue } from '../lib/vtt';
import { shouldBlockPlayerFallback } from '../lib/playbackErrors';
import {
  detectCodecCapabilities,
  detectStreamVideoCodec,
  isStreamSupported,
  parseStreamResolution,
  probeAsyncHevcSupport,
  selectBestStreamIndex,
  type CodecCapabilities,
} from '../lib/playerCapabilities';
import {
  initializePlaybackEngine,
  type ActiveEngineKind,
  type AdaptiveLevel,
  type AudioTrackOption,
  type DrmLicenseConfig,
  type PlaybackHandle,
} from '../lib/shakaEngine';

export interface ProviderDubOption {
  resourceId: string;
  name: string;
}

export interface DlixVideoPlayerProps {
  title: string;
  subtitleText?: string;
  isTvShow?: boolean;
  streams: StreamItem[];
  subtitles: SubtitleItem[];
  startPositionSec?: number;
  skipIntroStartSec?: number | null;
  skipIntroEndSec?: number | null;
  skipOutroStartSec?: number | null;
  defaultQuality?: string;
  skipIntroEnabled?: boolean;
  autoNextEpisode?: boolean;
  subtitleOffsetSec?: number;
  subtitleFontSize?: number;
  drmConfig?: DrmLicenseConfig;
  currentSeasonObj?: SeasonInfo | null;
  currentSeason?: number;
  currentEpisode?: number;
  providerDubs?: ProviderDubOption[];
  activeResourceId?: string;
  activeProvider?: PlaybackProviderId;
  unavailableReason?: StructuredPlaybackError;
  onSwitchProvider?: (provider: ProviderId) => void;
  onSelectEpisode?: (episode: number, episodeTitle: string) => void;
  onSelectProviderDub?: (resourceId: string) => void;
  onToggleSkipIntro?: (enabled: boolean) => void;
  onToggleAutoNextEpisode?: (enabled: boolean) => void;
  onUpdateSubtitleOffset?: (offsetSec: number) => void;
  onUpdateSubtitleFontSize?: (fontSize: number) => void;
  onProgress?: (positionSec: number, durationSec: number, immediate: boolean) => void;
  onClose: () => void;
}

type SettingsMenuPage =
  | 'closed'
  | 'main'
  | 'quality'
  | 'audio'
  | 'subtitles'
  | 'speed'
  | 'advanced'
  | 'episodes'
  | 'shortcuts';

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const DlixVideoPlayer: React.FC<DlixVideoPlayerProps> = ({
  title,
  subtitleText,
  isTvShow = false,
  streams,
  subtitles,
  startPositionSec = 0,
  skipIntroStartSec = null,
  skipIntroEndSec = null,
  skipOutroStartSec = null,
  defaultQuality = 'Auto',
  skipIntroEnabled = true,
  autoNextEpisode = true,
  subtitleOffsetSec = 0,
  subtitleFontSize = 18,
  drmConfig,
  currentSeasonObj = null,
  currentSeason = 1,
  currentEpisode = 1,
  providerDubs = [],
  activeResourceId,
  activeProvider,
  unavailableReason,
  onSwitchProvider,
  onSelectEpisode,
  onSelectProviderDub,
  onToggleSkipIntro,
  onToggleAutoNextEpisode,
  onUpdateSubtitleOffset,
  onUpdateSubtitleFontSize,
  onProgress,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const engineRef = useRef<PlaybackHandle | null>(null);

  const [caps, setCaps] = useState<CodecCapabilities>(() => detectCodecCapabilities());
  const [copiedH265, setCopiedH265] = useState(false);

  useEffect(() => {
    let mounted = true;
    void probeAsyncHevcSupport().then(({ nativeHevc, wasmHevc }) => {
      if (mounted && (nativeHevc || wasmHevc)) {
        setCaps(detectCodecCapabilities());
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  const [activeEngine, setActiveEngine] = useState<ActiveEngineKind>('shaka');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedTime, setBufferedTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [playerError, setPlayerError] = useState<StructuredPlaybackError | null>(
    () => unavailableReason ?? null,
  );
  const [reloadNonce, setReloadNonce] = useState(0);

  const [selectedStreamIdx, setSelectedStreamIdx] = useState(() =>
    selectBestStreamIndex(
      streams,
      defaultQuality === 'Auto' ? 'auto' : 'manual',
      defaultQuality,
      caps,
    ),
  );
  const [qualityMode, setQualityMode] = useState<'auto' | 'manual'>(() =>
    defaultQuality === 'Auto' ? 'auto' : 'manual',
  );
  const [adaptiveLevels, setAdaptiveLevels] = useState<AdaptiveLevel[]>([]);
  const [activeAdaptiveId, setActiveAdaptiveId] = useState<number>(-1);
  const [currentAdaptiveHeight, setCurrentAdaptiveHeight] = useState<number | null>(null);
  const [videoDims, setVideoDims] = useState<{ width: number; height: number } | null>(null);
  const [audioTracks, setAudioTracks] = useState<AudioTrackOption[]>([]);
  const [activeAudioId, setActiveAudioId] = useState<string>('');

  // Zero-rebuffer subtitle state
  const [activeSub, setActiveSub] = useState<SubtitleItem | null>(() => {
    return subtitles.find((s) => /english/i.test(s.language)) ?? subtitles[0] ?? null;
  });
  const [subCues, setSubCues] = useState<SubtitleCue[]>([]);
  const [activeSubText, setActiveSubText] = useState('');

  // Minimalist single floating settings / submenu state
  const [menuPage, setMenuPage] = useState<SettingsMenuPage>('closed');
  const [flashBadge, setFlashBadge] = useState<{ text: string; side?: 'left' | 'right' | 'center' } | null>(null);
  const [hoverSeek, setHoverSeek] = useState<{ pct: number; sec: number } | null>(null);

  const hideTimerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const lastSavedTimeRef = useRef(0);
  const qualityModeRef = useRef(qualityMode);
  const streamsRef = useRef(streams);
  const selectedStreamIdxRef = useRef(selectedStreamIdx);
  const playbackRateRef = useRef(playbackRate);
  const manualTargetHeightRef = useRef<number>(
    defaultQuality === 'Auto'
      ? 0
      : defaultQuality === '4K'
        ? 2160
        : parseInt(defaultQuality, 10) || 1080,
  );
  qualityModeRef.current = qualityMode;
  streamsRef.current = streams;
  selectedStreamIdxRef.current = selectedStreamIdx;
  playbackRateRef.current = playbackRate;

  const showTimedFlash = useCallback((text: string, side: 'left' | 'right' | 'center' = 'center', ms = 700) => {
    setFlashBadge({ text, side });
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlashBadge(null), ms);
  }, []);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  const streamsIdentity = useMemo(
    () => streams.map((s) => s.url).join('|'),
    [streams],
  );
  useEffect(() => {
    const mode: 'auto' | 'manual' = defaultQuality === 'Auto' ? 'auto' : 'manual';
    manualTargetHeightRef.current =
      mode === 'manual'
        ? defaultQuality === '4K'
          ? 2160
          : parseInt(defaultQuality, 10) || 1080
        : 0;
    setQualityMode(mode);
    setSelectedStreamIdx(selectBestStreamIndex(streams, mode, defaultQuality, caps));
    setPlayerError(null);
    setMenuPage('closed');
    lastSavedTimeRef.current = 0;

    const engSub = subtitles.find((s) => /english/i.test(s.language)) ?? subtitles[0] ?? null;
    setActiveSub(engSub);
  }, [streamsIdentity, defaultQuality, caps]);

  const activeStream = streams[selectedStreamIdx] ?? streams[0];

  const pokeControls = useCallback(() => {
    setShowControls(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (menuPage === 'closed') {
      hideTimerRef.current = window.setTimeout(() => {
        if (videoRef.current && !videoRef.current.paused) {
          setShowControls(false);
        }
      }, 2800);
    }
  }, [menuPage]);

  const flushProgress = useCallback(
    (immediate: boolean) => {
      if (!onProgress || !videoRef.current) return;
      const pos = videoRef.current.currentTime || 0;
      const dur = videoRef.current.duration || 0;
      if (pos < 1) return;
      onProgress(pos, dur, immediate);
    },
    [onProgress],
  );

  // Initialize playback engine ONLY when activeStream.url or reloadNonce changes
  useEffect(() => {
    if (!activeStream) {
      setIsBuffering(false);
      setPlayerError(
        unavailableReason ?? {
          category: 'provider_access_restricted',
          title: 'Playback Unavailable',
          message: 'No playable stream sources were returned for this provider.',
          provider: activeProvider,
          retryable: false,
          suggestSwitchProvider: true,
        },
      );
      return;
    }
    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;
    setIsBuffering(true);
    setPlayerError(null);
    setAdaptiveLevels([]);
    setAudioTracks([]);
    setActiveAudioId('');
    setActiveAdaptiveId(-1);
    setCurrentAdaptiveHeight(null);
    setVideoDims(null);
    setBufferedTime(0);

    const startTime =
      lastSavedTimeRef.current > 2 ? lastSavedTimeRef.current : startPositionSec;

    void (async () => {
      if (engineRef.current) {
        await engineRef.current.destroy();
        engineRef.current = null;
      }
      if (cancelled) return;

      const handle = await initializePlaybackEngine({
        video,
        stream: activeStream,
        startTimeSec: startTime,
        qualityMode: qualityModeRef.current,
        manualTargetHeight: manualTargetHeightRef.current,
        drmConfig,
        callbacks: {
          onEngineChange: (eng) => {
            if (!cancelled) setActiveEngine(eng);
          },
          onLevelsChange: (levels, activeId, currentH) => {
            if (cancelled) return;
            setAdaptiveLevels(levels);
            setActiveAdaptiveId(activeId);
            setCurrentAdaptiveHeight(currentH);
          },
          onCurrentHeightChange: (h) => {
            if (!cancelled) setCurrentAdaptiveHeight(h);
          },
          onAudioTracksChange: (tracks, activeId) => {
            if (cancelled) return;
            setAudioTracks(tracks);
            setActiveAudioId(activeId);
          },
          onBufferingChange: (buffering) => {
            if (!cancelled) setIsBuffering(buffering);
          },
          onFatalError: (msg, details) => {
            if (cancelled) return;
            const structured: StructuredPlaybackError = details ?? {
              category: 'unknown',
              title: 'Playback Error',
              message: msg,
              provider: activeStream.provider ?? activeProvider,
              retryable: true,
              suggestSwitchProvider: true,
            };
            const currIdx = selectedStreamIdxRef.current;
            const list = streamsRef.current;
            if (
              qualityModeRef.current === 'auto' &&
              !shouldBlockPlayerFallback(structured.category) &&
              currIdx + 1 < list.length
            ) {
              const nextIdx = list.findIndex(
                (s, i) => i > currIdx && isStreamSupported(s, caps).supported,
              );
              if (nextIdx !== -1) {
                setSelectedStreamIdx(nextIdx);
                return;
              }
            }
            setPlayerError(structured);
            setIsBuffering(false);
          },
        },
      });

      if (cancelled) {
        await handle.destroy();
        return;
      }
      engineRef.current = handle;
      video.playbackRate = playbackRateRef.current;
    })();

    return () => {
      cancelled = true;
      if (engineRef.current) {
        const h = engineRef.current;
        engineRef.current = null;
        void h.destroy();
      }
    };
  }, [activeStream?.url, reloadNonce]);

  // Adaptive network downshift on sustained stall when Auto mode is active on single-level MP4 streams
  useEffect(() => {
    if (qualityMode !== 'auto' || !isBuffering || !isPlaying || playerError) return;
    if (adaptiveLevels.length > 1) return;
    const currRes = activeStream ? parseStreamResolution(activeStream.quality) : 0;
    const nextLowerIdx = streams.findIndex((s, i) => {
      if (i <= selectedStreamIdx) return false;
      if (!isStreamSupported(s, caps).supported) return false;
      const r = parseStreamResolution(s.quality);
      return currRes === 0 || (r > 0 && r < currRes);
    });
    if (nextLowerIdx === -1) return;

    const timer = window.setTimeout(() => {
      lastSavedTimeRef.current = videoRef.current?.currentTime ?? 0;
      setSelectedStreamIdx(nextLowerIdx);
      showTimedFlash(`Auto → ${streams[nextLowerIdx].quality}`, 'center', 1800);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [
    qualityMode,
    isBuffering,
    isPlaying,
    playerError,
    adaptiveLevels.length,
    activeStream,
    streams,
    selectedStreamIdx,
    caps,
    showTimedFlash,
  ]);

  // Fetch & parse subtitles independently of video playback (zero rebuffering)
  useEffect(() => {
    if (!activeSub) {
      setSubCues([]);
      setActiveSubText('');
      return;
    }
    const ac = new AbortController();
    void fetch(activeSub.url, { signal: ac.signal })
      .then((r) => (r.ok ? r.text() : ''))
      .then((text) => {
        if (text) setSubCues(parseVttCues(text));
        else setSubCues([]);
      })
      .catch(() => {
        if (!ac.signal.aborted) setSubCues([]);
      });
    return () => ac.abort();
  }, [activeSub?.url]);

  useEffect(() => {
    if (!subCues.length) {
      setActiveSubText('');
      return;
    }
    setActiveSubText(findActiveSubtitleText(subCues, currentTime, subtitleOffsetSec));
  }, [subCues, currentTime, subtitleOffsetSec]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
      showTimedFlash('Play', 'center', 450);
    } else {
      v.pause();
      showTimedFlash('Paused', 'center', 450);
    }
    pokeControls();
  }, [pokeControls, showTimedFlash]);

  const seekBy = useCallback(
    (deltaSec: number) => {
      const v = videoRef.current;
      if (!v) return;
      const next = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + deltaSec));
      v.currentTime = next;
      setCurrentTime(next);
      showTimedFlash(`${deltaSec > 0 ? '+' : ''}${deltaSec}s`, deltaSec < 0 ? 'left' : 'right', 650);
      pokeControls();
    },
    [pokeControls, showTimedFlash],
  );

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen().catch(() => {});
    } else {
      await document.exitFullscreen().catch(() => {});
    }
  }, []);

  const togglePiP = useCallback(async () => {
    const v = videoRef.current;
    if (!v || !caps.pip) return;
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture().catch(() => {});
    } else {
      await v.requestPictureInPicture().catch(() => {});
    }
  }, [caps.pip]);

  const nextEpisodeObj = useMemo(() => {
    if (!currentSeasonObj) return null;
    const idx = currentSeasonObj.episodeList.findIndex((e) => e.episode === currentEpisode);
    return idx >= 0 && idx + 1 < currentSeasonObj.episodeList.length
      ? currentSeasonObj.episodeList[idx + 1]
      : null;
  }, [currentSeasonObj, currentEpisode]);

  const playNextEpisode = useCallback(() => {
    if (!nextEpisodeObj || !onSelectEpisode) return;
    lastSavedTimeRef.current = 0;
    flushProgress(true);
    onSelectEpisode(nextEpisodeObj.episode, nextEpisodeObj.title);
  }, [flushProgress, nextEpisodeObj, onSelectEpisode]);

  // Keyboard shortcuts (YouTube-aligned)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;
      const k = e.key.toLowerCase();
      if (e.key === ' ' || k === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft' || k === 'j') {
        e.preventDefault();
        seekBy(-10);
      } else if (e.key === 'ArrowRight' || k === 'l') {
        e.preventDefault();
        seekBy(10);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const nextVol = Math.min(1, Number((volume + 0.1).toFixed(2)));
        setVolume(nextVol);
        setIsMuted(false);
        if (videoRef.current) {
          videoRef.current.volume = nextVol;
          videoRef.current.muted = false;
        }
        showTimedFlash(`Volume ${Math.round(nextVol * 100)}%`);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextVol = Math.max(0, Number((volume - 0.1).toFixed(2)));
        setVolume(nextVol);
        setIsMuted(nextVol === 0);
        if (videoRef.current) {
          videoRef.current.volume = nextVol;
          videoRef.current.muted = nextVol === 0;
        }
        showTimedFlash(`Volume ${Math.round(nextVol * 100)}%`);
      } else if (k === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (k === 'm') {
        e.preventDefault();
        setIsMuted((m) => {
          if (videoRef.current) videoRef.current.muted = !m;
          return !m;
        });
      } else if (k === 'c') {
        e.preventDefault();
        setMenuPage((p) => (p === 'subtitles' ? 'closed' : 'subtitles'));
      } else if (k === 'n' && nextEpisodeObj) {
        e.preventDefault();
        playNextEpisode();
      } else if (e.key === '?') {
        setMenuPage((p) => (p === 'shortcuts' ? 'closed' : 'shortcuts'));
      } else if (e.key === 'Escape') {
        if (menuPage !== 'closed') setMenuPage('closed');
        else if (!document.fullscreenElement) {
          flushProgress(true);
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    menuPage,
    flushProgress,
    nextEpisodeObj,
    onClose,
    playNextEpisode,
    seekBy,
    showTimedFlash,
    toggleFullscreen,
    togglePlay,
    volume,
  ]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const showSkipIntro =
    skipIntroEnabled &&
    skipIntroStartSec != null &&
    skipIntroEndSec != null &&
    currentTime >= skipIntroStartSec &&
    currentTime < skipIntroEndSec;

  const actualResLabel = useMemo(() => {
    if (!videoDims || videoDims.width <= 0 || videoDims.height <= 0) return null;
    const { width: w, height: h } = videoDims;
    if (w >= 3800 || h >= 2000) return '4K';
    if (w >= 1800 || h >= 1000) return '1080p';
    if (w >= 1200 || h >= 680) return '720p';
    if (w >= 800 || h >= 440) return '480p';
    if (w >= 600 || h >= 320) return '360p';
    return `${h}p`;
  }, [videoDims]);

  const displayedQualityText = useMemo(() => {
    const liveRes =
      actualResLabel ??
      (currentAdaptiveHeight && currentAdaptiveHeight > 0
        ? currentAdaptiveHeight >= 2160
          ? '4K'
          : `${currentAdaptiveHeight}p`
        : null);

    if (qualityMode === 'auto') {
      const topLabel = adaptiveLevels[0]?.label ?? activeStream?.quality ?? 'Auto';
      const target = liveRes ?? topLabel.replace(/^Auto\s*[·(]?\s*/i, '').replace(/\)$/, '').trim();
      return target && target.toLowerCase() !== 'auto' ? `Auto (${target})` : 'Auto';
    }

    if (activeAdaptiveId >= 0) {
      return adaptiveLevels.find((l) => l.id === activeAdaptiveId)?.label ?? liveRes ?? 'Fixed';
    }
    return liveRes ?? activeStream?.quality ?? 'Fixed';
  }, [
    actualResLabel,
    currentAdaptiveHeight,
    qualityMode,
    activeAdaptiveId,
    adaptiveLevels,
    activeStream?.quality,
  ]);

  const currentAudioLabel = useMemo(() => {
    if (activeResourceId && providerDubs.length > 0) {
      const dub = providerDubs.find((d) => d.resourceId === activeResourceId);
      if (dub) return dub.name;
    }
    if (activeAudioId && audioTracks.length > 0) {
      const tr = audioTracks.find((t) => t.id === activeAudioId);
      if (tr) return tr.name;
    }
    if (audioTracks.length > 0) return audioTracks[0].name;
    if (providerDubs.length > 0) return providerDubs[0].name;
    return 'Default Audio';
  }, [activeResourceId, providerDubs, activeAudioId, audioTracks]);

  const applyAdaptiveSelection = useCallback((levelId: number, levelHeight?: number) => {
    if (levelId === -1) {
      engineRef.current?.setAutoQuality();
    } else {
      engineRef.current?.selectQuality(levelId);
    }
    setActiveAdaptiveId(levelId);
    if (levelHeight && levelHeight > 0) setCurrentAdaptiveHeight(levelHeight);
  }, []);

  const showSkipOutro =
    Boolean(nextEpisodeObj) &&
    ((skipOutroStartSec != null && currentTime >= skipOutroStartSec) ||
      (duration > 180 && duration - currentTime <= 45));

  const engineLabel =
    activeEngine === 'shaka-wasm'
      ? 'Shaka + WASM H.265'
      : activeEngine === 'shaka'
        ? 'Shaka ABR'
        : activeEngine === 'hlsjs'
          ? 'hls.js'
          : 'HTML5 Direct';

  const updateBufferedProgress = useCallback((video: HTMLVideoElement) => {
    try {
      if (video.buffered.length > 0) {
        const end = video.buffered.end(video.buffered.length - 1);
        setBufferedTime(end);
      }
    } catch {
      // ignore empty buffer ranges
    }
  }, []);

  const playedPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedTime / duration) * 100) : 0;

  return (
    <div
      ref={containerRef}
      onMouseMove={pokeControls}
      onClick={pokeControls}
      className="fixed inset-0 z-50 flex flex-col bg-black select-none"
    >
      {/* Clean Video Surface */}
      <video
        ref={videoRef}
        playsInline
        onClick={(e) => {
          e.stopPropagation();
          if (menuPage !== 'closed') {
            setMenuPage('closed');
            return;
          }
          const isTouch =
            typeof window !== 'undefined' &&
            window.matchMedia?.('(pointer: coarse)').matches;
          if (isTouch && !showControls) {
            pokeControls();
            return;
          }
          togglePlay();
        }}
        onDoubleClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const isLeft = e.clientX - rect.left < rect.width / 2;
          seekBy(isLeft ? -10 : 10);
        }}
        onPlay={() => {
          setIsPlaying(true);
          setIsBuffering(false);
        }}
        onPause={() => {
          setIsPlaying(false);
          flushProgress(true);
        }}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={() => setIsBuffering(false)}
        onCanPlay={() => setIsBuffering(false)}
        onProgress={(e) => updateBufferedProgress(e.currentTarget)}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth > 0 && v.videoHeight > 0) {
            setVideoDims({ width: v.videoWidth, height: v.videoHeight });
          }
        }}
        onResize={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth > 0 && v.videoHeight > 0) {
            setVideoDims({ width: v.videoWidth, height: v.videoHeight });
          }
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          const t = v.currentTime || 0;
          setCurrentTime(t);
          updateBufferedProgress(v);
          lastSavedTimeRef.current = t;
          flushProgress(false);
        }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration || 0)}
        onEnded={() => {
          flushProgress(true);
          if (autoNextEpisode && nextEpisodeObj) {
            playNextEpisode();
          }
        }}
        className="h-full w-full object-contain"
      />

      {/* Minimalist Subtitle Overlay */}
      {activeSubText && (
        <div
          className={`pointer-events-none absolute inset-x-4 flex justify-center transition-all duration-200 ${
            showControls ? 'bottom-24 sm:bottom-28' : 'bottom-6 sm:bottom-10'
          }`}
        >
          <div
            className="max-w-3xl whitespace-pre-line rounded-lg bg-black/75 px-3.5 py-1 text-center font-medium text-white shadow-lg"
            style={{ fontSize: `${subtitleFontSize}px`, lineHeight: 1.4 }}
          >
            {activeSubText}
          </div>
        </div>
      )}

      {/* Minimalist Center Buffering Ring */}
      {isBuffering && !playerError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="h-12 w-12 animate-spin rounded-full border-[3px] border-white/20 border-t-white shadow-lg" />
        </div>
      )}

      {/* Brief Flash Feedback (YouTube Play/Pause/Seek/Vol Toast) */}
      {flashBadge && (
        <div
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${
            flashBadge.side === 'left'
              ? 'left-[18%] -translate-x-1/2'
              : flashBadge.side === 'right'
                ? 'right-[18%] translate-x-1/2'
                : 'left-1/2 -translate-x-1/2'
          }`}
        >
          <div className="flex items-center gap-2 rounded-full bg-black/65 px-5 py-2.5 text-sm font-bold text-white backdrop-blur-md">
            {flashBadge.side === 'left' && <RotateCcw className="h-4 w-4" />}
            {flashBadge.side === 'right' && <RotateCw className="h-4 w-4" />}
            <span>{flashBadge.text}</span>
          </div>
        </div>
      )}

      {/* Error Recovery Card */}
      {playerError && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/85 p-6 backdrop-blur-lg">
          <div className="w-full max-w-lg space-y-4 rounded-2xl border border-white/15 bg-zinc-900/95 p-6 text-center shadow-2xl">
            <div className="space-y-1">
              <h3 className="font-display text-lg font-bold text-white">{playerError.title}</h3>
              {playerError.httpStatus && (
                <span className="inline-block rounded-full bg-rose-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-rose-200">
                  HTTP {playerError.httpStatus}
                </span>
              )}
            </div>
            <p className="text-sm leading-relaxed text-zinc-300">{playerError.message}</p>

            {playerError.suggestSwitchProvider && onSwitchProvider && (
              <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.04] p-3">
                <p className="text-xs font-medium text-zinc-400">Try another streaming source:</p>
                <div className="flex flex-wrap justify-center gap-2">
                  {(
                    [
                      { id: 'castle', label: 'Switch to Castle' },
                      { id: 'pikashow', label: 'Switch to PikaShow' },
                      { id: 'anifam', label: 'Switch to AniFam' },
                    ] as const
                  )
                    .filter((opt) => opt.id !== (playerError.provider ?? activeProvider))
                    .map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          flushProgress(true);
                          onSwitchProvider(opt.id);
                        }}
                        className="rounded-full border border-white/15 bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20"
                      >
                        {opt.label}
                      </button>
                    ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-center gap-2 pt-1">
              {playerError.retryable && streams.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPlayerError(null);
                    setReloadNonce((n) => n + 1);
                  }}
                  className="flex items-center gap-1.5 rounded-full bg-white/15 px-4 py-2 text-xs font-semibold text-white hover:bg-white/25"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry
                </button>
              )}
              {!shouldBlockPlayerFallback(playerError.category) &&
                streams.map((st, idx) => {
                  const compat = isStreamSupported(st, caps);
                  return (
                    <button
                      key={`${st.quality}-${idx}`}
                      type="button"
                      onClick={() => {
                        setQualityMode('manual');
                        setSelectedStreamIdx(idx);
                        setReloadNonce((n) => n + 1);
                        setPlayerError(null);
                      }}
                      className={`rounded-full bg-white/10 px-4 py-2 text-xs font-semibold hover:bg-white/20 ${
                        compat.supported ? 'text-white' : 'text-zinc-400 opacity-75'
                      }`}
                    >
                      Try {st.quality}
                    </button>
                  );
                })}
              <button
                type="button"
                onClick={() => {
                  flushProgress(true);
                  onClose();
                }}
                className="accent-btn rounded-full px-4 py-2 text-xs font-bold text-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Skip Intro / Next Episode Pills */}
      <div className="absolute bottom-24 right-4 z-20 flex flex-col gap-2 sm:bottom-28 sm:right-6">
        {showSkipIntro && skipIntroEndSec != null && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (videoRef.current) videoRef.current.currentTime = skipIntroEndSec;
            }}
            className="flex items-center gap-2 rounded-full border border-white/20 bg-black/75 px-4 py-2 text-xs font-bold text-white backdrop-blur-md transition hover:bg-white/20"
          >
            <FastForward className="h-3.5 w-3.5 text-amber-400" />
            <span>Skip Intro</span>
          </button>
        )}

        {showSkipOutro && nextEpisodeObj && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              playNextEpisode();
            }}
            className="accent-btn flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold text-white shadow-xl"
          >
            <SkipForward className="h-3.5 w-3.5" />
            <span>Next Episode ({nextEpisodeObj.episode})</span>
          </button>
        )}
      </div>

      {/* Minimalist Top Bar (New YouTube Style: Clean fade gradient, no bulky boxes) */}
      <div
        className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-3 bg-gradient-to-b from-black/80 via-black/35 to-transparent px-4 py-3.5 transition-opacity duration-300 sm:px-6 ${
          showControls ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              flushProgress(true);
              lastSavedTimeRef.current = 0;
              onClose();
            }}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-md transition hover:bg-white/20"
            aria-label="Back"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h2 className="truncate font-display text-sm font-bold text-white sm:text-base">
              {title}
            </h2>
            {isTvShow && subtitleText && (
              <p className="truncate text-xs text-zinc-300">{subtitleText}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {currentSeasonObj && currentSeasonObj.episodeList.length > 1 && onSelectEpisode && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenuPage((p) => (p === 'episodes' ? 'closed' : 'episodes'));
              }}
              className="flex h-9 items-center gap-1.5 rounded-full bg-black/40 px-3 text-xs font-semibold text-white backdrop-blur-md transition hover:bg-white/20"
              title="Episodes"
            >
              <ListVideo className="h-4 w-4" />
              <span className="hidden sm:inline">Episodes</span>
            </button>
          )}
          {activeStream && (
            <a
              href={activeStream.rawUrl || activeStream.url}
              download
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="Download Stream"
              className="hidden h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-md transition hover:bg-white/20 sm:flex"
            >
              <Download className="h-4 w-4" />
            </a>
          )}
        </div>
      </div>

      {/* Minimalist New-YouTube Bottom Controls (Edge-to-Edge Scrubber + Twin Frosted Pill Capsules) */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 z-20 space-y-2 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-3 pb-3 pt-12 transition-opacity duration-300 sm:px-5 sm:pb-4 ${
          showControls ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Sleek Interactive Scrubber */}
        <div
          className="group relative flex h-4 cursor-pointer items-center px-1"
          onMouseMove={(e) => {
            if (!duration) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            setHoverSeek({ pct, sec: pct * duration });
          }}
          onMouseLeave={() => setHoverSeek(null)}
          onClick={(e) => {
            if (!duration || !videoRef.current) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            videoRef.current.currentTime = pct * duration;
            setCurrentTime(pct * duration);
          }}
        >
          {hoverSeek && (
            <div
              className="pointer-events-none absolute -top-8 -translate-x-1/2 rounded-lg bg-black/85 px-2.5 py-0.5 font-mono text-[11px] font-bold text-white shadow-lg backdrop-blur-md"
              style={{ left: `${hoverSeek.pct * 100}%` }}
            >
              {formatTime(hoverSeek.sec)}
            </div>
          )}
          <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-white/25 transition-all group-hover:h-[5px]">
            <div
              className="absolute inset-y-0 left-0 bg-white/35"
              style={{ width: `${bufferedPct}%` }}
            />
            <div
              className="absolute inset-y-0 left-0"
              style={{
                width: `${playedPct}%`,
                background: 'linear-gradient(90deg, var(--accent-primary), var(--accent-secondary))',
              }}
            />
          </div>
          <div
            className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 scale-0 rounded-full bg-[#ff4c6d] shadow-md transition-transform group-hover:scale-100"
            style={{ left: `${playedPct}%` }}
          />
        </div>

        {/* Twin YouTube-Style Floating Pill Capsules */}
        <div className="flex items-center justify-between gap-2">
          {/* Left Capsule: Play, Next Episode, Volume Hover Slider, Timestamp */}
          <div className="flex h-10 items-center gap-1 rounded-full border border-white/10 bg-black/50 px-1.5 backdrop-blur-xl sm:gap-1.5 sm:px-2">
            <button
              type="button"
              onClick={togglePlay}
              className="flex h-8 w-8 items-center justify-center rounded-full text-white transition hover:bg-white/15"
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="h-4 w-4 fill-white" /> : <Play className="ml-0.5 h-4 w-4 fill-white" />}
            </button>

            {nextEpisodeObj && onSelectEpisode && (
              <button
                type="button"
                onClick={playNextEpisode}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white transition hover:bg-white/15"
                title={`Next Episode (${nextEpisodeObj.episode})`}
                aria-label="Next Episode"
              >
                <SkipForward className="h-4 w-4 fill-white" />
              </button>
            )}

            <div className="group/vol flex items-center">
              <button
                type="button"
                onClick={() => {
                  const next = !isMuted;
                  setIsMuted(next);
                  if (videoRef.current) videoRef.current.muted = next;
                }}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white transition hover:bg-white/15"
                aria-label={isMuted ? 'Unmute' : 'Mute'}
              >
                {isMuted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
              <div className="hidden w-0 overflow-hidden transition-all duration-200 group-hover/vol:w-20 sm:block">
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMuted ? 0 : volume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setVolume(v);
                    setIsMuted(v === 0);
                    if (videoRef.current) {
                      videoRef.current.volume = v;
                      videoRef.current.muted = v === 0;
                    }
                  }}
                  className="mx-1.5 h-1 w-16 cursor-pointer accent-white"
                  aria-label="Volume"
                />
              </div>
            </div>

            <span className="px-2 font-mono text-[11px] font-medium text-zinc-200 sm:text-xs">
              {formatTime(currentTime)} <span className="text-zinc-400">/</span> {formatTime(duration)}
            </span>
          </div>

          {/* Right Capsule: CC, Audio, Settings Gear, PiP, Fullscreen */}
          <div className="flex h-10 items-center gap-0.5 rounded-full border border-white/10 bg-black/50 px-1.5 backdrop-blur-xl sm:gap-1 sm:px-2">
            {/* CC Subtitles Toggle / Menu */}
            <button
              type="button"
              onClick={() => setMenuPage((p) => (p === 'subtitles' ? 'closed' : 'subtitles'))}
              className={`relative flex h-8 w-8 items-center justify-center rounded-full text-white transition hover:bg-white/15 ${
                menuPage === 'subtitles' ? 'bg-white/20' : ''
              }`}
              title="Subtitles / CC (c)"
              aria-label="Subtitles"
            >
              <Captions className="h-4 w-4" />
              {activeSub && (
                <span className="absolute bottom-1 h-[2px] w-3.5 rounded-full bg-[#ff4c6d]" />
              )}
            </button>

            {/* Audio Track / Dub Switcher (ALWAYS accessible!) */}
            <button
              type="button"
              onClick={() => setMenuPage((p) => (p === 'audio' ? 'closed' : 'audio'))}
              className={`flex h-8 items-center gap-1 rounded-full px-2 text-xs font-medium text-white transition hover:bg-white/15 ${
                menuPage === 'audio' ? 'bg-white/20' : ''
              }`}
              title={`Audio: ${currentAudioLabel}`}
              aria-label="Audio Track"
            >
              <Languages className="h-4 w-4" />
              <span className="hidden max-w-[76px] truncate md:inline">{currentAudioLabel}</span>
            </button>

            {/* Settings Gear (opens minimalist YouTube-style menu) */}
            <button
              type="button"
              onClick={() => setMenuPage((p) => (p === 'closed' ? 'main' : 'closed'))}
              className={`flex h-8 w-8 items-center justify-center rounded-full text-white transition hover:bg-white/15 ${
                menuPage !== 'closed' && menuPage !== 'episodes' ? 'bg-white/20' : ''
              }`}
              title="Settings"
              aria-label="Settings"
            >
              <Settings
                className={`h-4 w-4 transition-transform duration-200 ${
                  menuPage !== 'closed' && menuPage !== 'episodes' ? 'rotate-45' : ''
                }`}
              />
            </button>

            {caps.pip && (
              <button
                type="button"
                onClick={() => void togglePiP()}
                className="hidden h-8 w-8 items-center justify-center rounded-full text-white transition hover:bg-white/15 sm:flex"
                title="Picture-in-Picture"
                aria-label="Picture in Picture"
              >
                <PictureInPicture2 className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="flex h-8 w-8 items-center justify-center rounded-full text-white transition hover:bg-white/15"
              title="Fullscreen (f)"
              aria-label="Toggle Fullscreen"
            >
              {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>

      {/* Minimalist YouTube-Style Floating Settings Popup */}
      {menuPage !== 'closed' && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-20 right-3 z-30 max-h-[68vh] w-72 overflow-y-auto rounded-2xl border border-white/15 bg-zinc-950/90 p-2 text-xs text-white shadow-2xl backdrop-blur-2xl sm:bottom-24 sm:right-5 sm:w-80"
        >
          {/* Sub-menu Header when navigated inside a submenu */}
          {menuPage !== 'main' && (
            <div className="mb-1.5 flex items-center justify-between border-b border-white/10 px-1.5 pb-2 pt-1">
              <button
                type="button"
                onClick={() => setMenuPage('main')}
                className="flex items-center gap-1.5 font-semibold text-zinc-200 hover:text-white"
              >
                <ChevronLeft className="h-4 w-4" />
                <span>
                  {menuPage === 'quality' && 'Quality'}
                  {menuPage === 'audio' && 'Audio Track'}
                  {menuPage === 'subtitles' && 'Subtitles / CC'}
                  {menuPage === 'speed' && 'Playback Speed'}
                  {menuPage === 'advanced' && 'Player & Codecs'}
                  {menuPage === 'episodes' && `Season ${currentSeason} Episodes`}
                  {menuPage === 'shortcuts' && 'Keyboard Shortcuts'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setMenuPage('closed')}
                className="rounded-full p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* MAIN YOUTUBE-STYLE OVERVIEW MENU */}
          {menuPage === 'main' && (
            <div className="space-y-0.5 py-0.5">
              <button
                type="button"
                onClick={() => setMenuPage('speed')}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition hover:bg-white/10"
              >
                <span className="flex items-center gap-2.5 font-medium">
                  <Gauge className="h-4 w-4 text-zinc-300" />
                  Playback speed
                </span>
                <span className="flex items-center gap-1 text-zinc-400">
                  {playbackRate === 1 ? 'Normal' : `${playbackRate}x`}
                  <ChevronRight className="h-4 w-4" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => setMenuPage('audio')}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition hover:bg-white/10"
              >
                <span className="flex items-center gap-2.5 font-medium">
                  <Languages className="h-4 w-4 text-zinc-300" />
                  Audio track
                </span>
                <span className="flex max-w-[130px] items-center gap-1 text-zinc-400">
                  <span className="truncate">{currentAudioLabel}</span>
                  <ChevronRight className="h-4 w-4 shrink-0" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => setMenuPage('subtitles')}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition hover:bg-white/10"
              >
                <span className="flex items-center gap-2.5 font-medium">
                  <Captions className="h-4 w-4 text-zinc-300" />
                  Subtitles / CC
                </span>
                <span className="flex max-w-[125px] items-center gap-1 text-zinc-400">
                  <span className="truncate">{activeSub ? activeSub.language : 'Off'}</span>
                  <ChevronRight className="h-4 w-4 shrink-0" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => setMenuPage('quality')}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition hover:bg-white/10"
              >
                <span className="flex items-center gap-2.5 font-medium">
                  <SlidersHorizontal className="h-4 w-4 text-zinc-300" />
                  Quality
                </span>
                <span className="flex items-center gap-1 text-zinc-400">
                  {displayedQualityText}
                  <ChevronRight className="h-4 w-4" />
                </span>
              </button>

              <div className="my-1 border-t border-white/10" />

              <button
                type="button"
                onClick={() => setMenuPage('advanced')}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition hover:bg-white/10"
              >
                <span className="flex items-center gap-2.5 font-medium">
                  <Cpu className="h-4 w-4 text-emerald-400" />
                  Player & Codecs
                </span>
                <span className="flex items-center gap-1 text-zinc-400">
                  {engineLabel}
                  <ChevronRight className="h-4 w-4" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => setMenuPage('shortcuts')}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition hover:bg-white/10"
              >
                <span className="flex items-center gap-2.5 font-medium">
                  <HelpCircle className="h-4 w-4 text-zinc-300" />
                  Keyboard shortcuts
                </span>
                <ChevronRight className="h-4 w-4 text-zinc-400" />
              </button>
            </div>
          )}

          {/* QUALITY SUBMENU */}
          {menuPage === 'quality' && (
            <div className="space-y-2 p-1">
              {actualResLabel && videoDims && (
                <div className="flex items-center justify-between rounded-xl bg-white/[0.06] px-3 py-1.5 text-[11px]">
                  <span className="text-zinc-400">{engineLabel}</span>
                  <span className="font-mono font-semibold text-emerald-400">
                    {actualResLabel} ({videoDims.width}×{videoDims.height})
                  </span>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  manualTargetHeightRef.current = 0;
                  setQualityMode('auto');
                  applyAdaptiveSelection(-1, adaptiveLevels[0]?.height);
                  const bestAutoIdx = selectBestStreamIndex(streams, 'auto', 'Auto', caps);
                  if (bestAutoIdx !== selectedStreamIdx) {
                    lastSavedTimeRef.current = videoRef.current?.currentTime ?? 0;
                    setSelectedStreamIdx(bestAutoIdx);
                  }
                  setMenuPage('closed');
                }}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition hover:bg-white/10"
              >
                <span className="flex items-center gap-2 font-medium">
                  {qualityMode === 'auto' ? <Check className="h-3.5 w-3.5 text-[#ff4c6d]" /> : <span className="w-3.5" />}
                  Auto
                </span>
                <span className="text-[11px] text-zinc-400">Highest first</span>
              </button>

              {adaptiveLevels.length > 0 && (
                <div className="space-y-0.5 border-t border-white/10 pt-1.5">
                  <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Adaptive Levels
                  </div>
                  {adaptiveLevels.map((lvl) => {
                    const isLocked = qualityMode === 'manual' && activeAdaptiveId === lvl.id;
                    return (
                      <button
                        key={lvl.id}
                        type="button"
                        onClick={() => {
                          manualTargetHeightRef.current = lvl.height;
                          setQualityMode('manual');
                          applyAdaptiveSelection(lvl.id, lvl.height);
                          setMenuPage('closed');
                        }}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition hover:bg-white/10"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          {isLocked ? <Check className="h-3.5 w-3.5 text-[#ff4c6d]" /> : <span className="w-3.5" />}
                          {lvl.label}
                        </span>
                        <span className="text-[11px] text-zinc-400">
                          {lvl.videoCodec ? `${lvl.videoCodec.split('.')[0].toUpperCase()} • ` : ''}
                          {lvl.bandwidth ? `${Math.round(lvl.bandwidth / 1000)} kbps` : 'Fixed'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="space-y-0.5 border-t border-white/10 pt-1.5">
                <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Stream Sources
                </div>
                {streams.map((st, idx) => {
                  const isLockedSource = qualityMode === 'manual' && idx === selectedStreamIdx;
                  const isAutoActiveSource = qualityMode === 'auto' && idx === selectedStreamIdx;
                  const compat = isStreamSupported(st, caps);
                  return (
                    <button
                      key={`${st.quality}-${idx}`}
                      type="button"
                      onClick={() => {
                        const targetH = parseStreamResolution(st.quality);
                        manualTargetHeightRef.current = targetH;
                        setQualityMode('manual');
                        lastSavedTimeRef.current = videoRef.current?.currentTime ?? 0;
                        if (idx === selectedStreamIdx) {
                          applyAdaptiveSelection(adaptiveLevels[0]?.id ?? -1, targetH);
                        } else {
                          setSelectedStreamIdx(idx);
                        }
                        setMenuPage('closed');
                      }}
                      className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition hover:bg-white/10 ${
                        !compat.supported ? 'text-zinc-500' : 'text-zinc-100'
                      }`}
                    >
                      <span className="flex items-center gap-2 font-medium">
                        {isLockedSource || isAutoActiveSource ? (
                          <Check className="h-3.5 w-3.5 text-[#ff4c6d]" />
                        ) : (
                          <span className="w-3.5" />
                        )}
                        {st.quality}
                      </span>
                      <span className="text-[11px] text-zinc-400">
                        {st.size || st.format?.toUpperCase()}
                        {isLockedSource ? ' • Fixed' : isAutoActiveSource ? ' • Active' : ''}
                        {compat.supported && compat.via === 'wasm' ? ' • WASM H.265' : ''}
                        {!compat.supported ? ' • Unsupported' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>

              {!caps.video.hevc && !caps.video.hevcWasm && streams.some((s) => detectStreamVideoCodec(s) === 'hevc') && (
                <div className="space-y-1.5 rounded-xl bg-amber-500/10 p-2.5 text-[11px] text-amber-100/90">
                  <p className="leading-snug">
                    H.265 needs Windows HEVC Extension or WebCodecs. Copy URL for VLC or install extension:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const hevcStream = streams.find((s) => detectStreamVideoCodec(s) === 'hevc');
                        const url = hevcStream?.rawUrl || hevcStream?.url;
                        if (url && navigator.clipboard?.writeText) {
                          void navigator.clipboard.writeText(url);
                          setCopiedH265(true);
                          window.setTimeout(() => setCopiedH265(false), 2000);
                        }
                      }}
                      className="flex items-center gap-1 rounded-lg bg-white/15 px-2 py-1 font-medium text-white"
                    >
                      <Copy className="h-3 w-3" />
                      <span>{copiedH265 ? 'Copied!' : 'Copy URL (VLC)'}</span>
                    </button>
                    <a
                      href="ms-windows-store://pdp/?ProductId=9n4wgh0z6vhq"
                      className="rounded-lg bg-white/10 px-2 py-1 font-medium text-amber-200 hover:text-white"
                    >
                      Windows HEVC
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* AUDIO TRACKS & PROVIDER DUBS SUBMENU */}
          {menuPage === 'audio' && (
            <div className="space-y-2 p-1">
              <div className="space-y-0.5">
                <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Stream Audio Tracks
                </div>
                {audioTracks.length > 0 ? (
                  audioTracks.map((t) => {
                    const selected = activeAudioId === t.id || (!activeAudioId && t.index === 0);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          engineRef.current?.selectAudioTrack(t.id);
                          setActiveAudioId(t.id);
                          setMenuPage('closed');
                        }}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition hover:bg-white/10"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          {selected ? <Check className="h-3.5 w-3.5 text-[#ff4c6d]" /> : <span className="w-3.5" />}
                          {t.name}
                        </span>
                        {t.codecs && <span className="text-[10px] text-zinc-400">{t.codecs}</span>}
                      </button>
                    );
                  })
                ) : (
                  <div className="flex items-center gap-2 rounded-xl px-3 py-2 text-zinc-300">
                    <Check className="h-3.5 w-3.5 text-[#ff4c6d]" />
                    <span>Default Stream Audio</span>
                  </div>
                )}
              </div>

              {providerDubs.length > 0 && onSelectProviderDub && (
                <div className="space-y-0.5 border-t border-white/10 pt-1.5">
                  <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Language / Provider Dubs
                  </div>
                  {providerDubs.map((det) => {
                    const isCurr = activeResourceId === det.resourceId;
                    return (
                      <button
                        key={det.resourceId}
                        type="button"
                        onClick={() => {
                          lastSavedTimeRef.current = videoRef.current?.currentTime ?? 0;
                          setMenuPage('closed');
                          onSelectProviderDub(det.resourceId);
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium transition hover:bg-white/10"
                      >
                        {isCurr ? <Check className="h-3.5 w-3.5 text-[#ff4c6d]" /> : <Globe className="h-3.5 w-3.5 text-zinc-400" />}
                        <span className="truncate">{det.name}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* SUBTITLES SUBMENU */}
          {menuPage === 'subtitles' && (
            <div className="space-y-2 p-1">
              <div className="space-y-2 rounded-xl bg-white/[0.05] p-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-zinc-300">Sync Offset</span>
                  <span className="font-mono font-bold text-amber-400">
                    {subtitleOffsetSec > 0 ? '+' : ''}
                    {subtitleOffsetSec.toFixed(2)}s
                  </span>
                </div>
                {onUpdateSubtitleOffset && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onUpdateSubtitleOffset(Number((subtitleOffsetSec - 0.5).toFixed(2)))}
                      className="flex-1 rounded-lg bg-white/10 py-1 font-medium hover:bg-white/20"
                    >
                      -0.5s
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateSubtitleOffset(0)}
                      className="rounded-lg bg-white/10 px-2.5 py-1 text-zinc-300 hover:bg-white/20"
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateSubtitleOffset(Number((subtitleOffsetSec + 0.5).toFixed(2)))}
                      className="flex-1 rounded-lg bg-white/10 py-1 font-medium hover:bg-white/20"
                    >
                      +0.5s
                    </button>
                  </div>
                )}

                {onUpdateSubtitleFontSize && (
                  <div className="flex items-center justify-between pt-0.5 text-[11px]">
                    <span className="text-zinc-400">Font Size</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onUpdateSubtitleFontSize(Math.max(13, subtitleFontSize - 2))}
                        className="rounded-lg bg-white/10 px-2 py-0.5 hover:bg-white/20"
                      >
                        A-
                      </button>
                      <span className="font-mono">{subtitleFontSize}px</span>
                      <button
                        type="button"
                        onClick={() => onUpdateSubtitleFontSize(Math.min(32, subtitleFontSize + 2))}
                        className="rounded-lg bg-white/10 px-2 py-0.5 hover:bg-white/20"
                      >
                        A+
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setActiveSub(null);
                    setMenuPage('closed');
                  }}
                  className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium transition hover:bg-white/10"
                >
                  {!activeSub ? <Check className="h-3.5 w-3.5 text-[#ff4c6d]" /> : <span className="w-3.5" />}
                  <span>Off</span>
                </button>
                {subtitles.map((sub) => (
                  <button
                    key={sub.url}
                    type="button"
                    onClick={() => {
                      setActiveSub(sub);
                      setMenuPage('closed');
                    }}
                    className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition hover:bg-white/10"
                  >
                    <span className="flex min-w-0 items-center gap-2 font-medium">
                      {activeSub?.url === sub.url ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[#ff4c6d]" />
                      ) : (
                        <span className="w-3.5 shrink-0" />
                      )}
                      <span className="truncate">{sub.language}</span>
                    </span>
                    <span className="text-[10px] text-zinc-400">{sub.source || 'VTT'}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* PLAYBACK SPEED SUBMENU */}
          {menuPage === 'speed' && (
            <div className="space-y-0.5 p-1">
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => {
                    setPlaybackRate(spd);
                    if (videoRef.current) videoRef.current.playbackRate = spd;
                    setMenuPage('closed');
                  }}
                  className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium transition hover:bg-white/10"
                >
                  {playbackRate === spd ? <Check className="h-3.5 w-3.5 text-[#ff4c6d]" /> : <span className="w-3.5" />}
                  <span>{spd === 1 ? 'Normal (1x)' : `${spd}x`}</span>
                </button>
              ))}
            </div>
          )}

          {/* PLAYER OPTIONS & CODEC CAPABILITIES */}
          {menuPage === 'advanced' && (
            <div className="space-y-3 p-1">
              {(onToggleSkipIntro || onToggleAutoNextEpisode) && (
                <div className="space-y-2 rounded-xl bg-white/[0.05] p-2.5 text-xs">
                  {onToggleSkipIntro && (
                    <label className="flex cursor-pointer items-center justify-between">
                      <span className="text-zinc-200">Skip Intro Button</span>
                      <input
                        type="checkbox"
                        checked={skipIntroEnabled}
                        onChange={(e) => onToggleSkipIntro(e.target.checked)}
                        className="h-4 w-4 accent-[#ff4c6d]"
                      />
                    </label>
                  )}
                  {onToggleAutoNextEpisode && (
                    <label className="flex cursor-pointer items-center justify-between">
                      <span className="text-zinc-200">Auto-Play Next Episode</span>
                      <input
                        type="checkbox"
                        checked={autoNextEpisode}
                        onChange={(e) => onToggleAutoNextEpisode(e.target.checked)}
                        className="h-4 w-4 accent-[#ff4c6d]"
                      />
                    </label>
                  )}
                </div>
              )}

              <div className="space-y-2 rounded-xl bg-white/[0.05] p-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-zinc-400">Browser Codecs</span>
                  <span className="font-mono text-emerald-400">{engineLabel}</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                  {(
                    [
                      ['H.264', caps.video.h264, ''],
                      [
                        'H.265',
                        caps.video.hevc || caps.video.hevcWasm,
                        caps.video.hevc ? 'Native' : caps.video.hevcWasm ? 'WASM' : '',
                      ],
                      ['AV1', caps.video.av1, ''],
                      ['VP9', caps.video.vp9, ''],
                      ['AAC', caps.audio.aac, ''],
                      ['Opus', caps.audio.opus, ''],
                      ['AC-3', caps.audio.ac3, ''],
                      ['E-AC-3', caps.audio.eac3, ''],
                    ] as Array<[string, boolean, string]>
                  ).map(([label, ok, tag]) => (
                    <div
                      key={label}
                      className="flex items-center justify-between gap-1 rounded-lg bg-black/30 px-2 py-1"
                    >
                      <span className="truncate text-zinc-300">
                        {label}
                        {tag ? <span className="ml-1 text-[9px] font-bold text-cyan-300">({tag})</span> : null}
                      </span>
                      {ok ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* EPISODES SUBMENU */}
          {menuPage === 'episodes' && currentSeasonObj && onSelectEpisode && (
            <div className="space-y-1 p-1">
              {currentSeasonObj.episodeList.map((ep) => {
                const isCurr = ep.episode === currentEpisode;
                return (
                  <button
                    key={ep.episode}
                    type="button"
                    onClick={() => {
                      lastSavedTimeRef.current = 0;
                      flushProgress(true);
                      setMenuPage('closed');
                      onSelectEpisode(ep.episode, ep.title);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left transition hover:bg-white/10 ${
                      isCurr ? 'bg-white/15 font-bold text-white' : 'text-zinc-200'
                    }`}
                  >
                    <span className="truncate">
                      E{ep.episode}. {ep.title}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  </button>
                );
              })}
            </div>
          )}

          {/* KEYBOARD SHORTCUTS */}
          {menuPage === 'shortcuts' && (
            <div className="space-y-2 p-1.5 text-xs text-zinc-300">
              {[
                ['Space / K', 'Play / Pause'],
                ['← / → or J / L', 'Seek ±10 seconds'],
                ['↑ / ↓', 'Volume ±10%'],
                ['F', 'Fullscreen'],
                ['M', 'Mute / Unmute'],
                ['C', 'Subtitles / CC'],
                ['N', 'Next Episode'],
                ['Double Click', 'Seek ±10s'],
              ].map(([key, desc]) => (
                <div key={key} className="flex items-center justify-between">
                  <kbd className="rounded bg-white/10 px-2 py-0.5 font-mono text-[11px] text-white">{key}</kbd>
                  <span>{desc}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
