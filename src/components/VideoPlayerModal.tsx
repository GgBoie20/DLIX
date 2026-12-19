import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type HlsType from 'hls.js';
import type shakaType from 'shaka-player';
import {
  ArrowLeft,
  Captions,
  ChevronRight,
  Download,
  FastForward,
  Gauge,
  Globe,
  HelpCircle,
  ListVideo,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Settings2,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { StreamItem, SubtitleItem } from '@shared/types';
import { useApp } from '../context/AppContext';
import { findActiveSubtitleText, parseVttCues, type SubtitleCue } from '../lib/vtt';

function canPlayHevc(): boolean {
  try {
    const ms = window.MediaSource;
    if (ms && typeof ms.isTypeSupported === 'function') {
      return (
        ms.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
        ms.isTypeSupported('video/mp4; codecs="hev1.1.6.L93.B0"') ||
        ms.isTypeSupported('video/mp4; codecs="hev1.1.6.L120.90"') ||
        ms.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"')
      );
    }
  } catch {
    // ignore
  }
  return false;
}

function parseStreamResolution(quality: string): number {
  const q = quality.toLowerCase();
  if (q.includes('4k') || q.includes('2160')) return 2160;
  const m = q.match(/(\d{3,4})p?/);
  return m ? parseInt(m[1], 10) : 0;
}

function isHevcStream(s: StreamItem): boolean {
  const q = s.quality.toLowerCase();
  const u = (s.rawUrl || s.url).toLowerCase();
  return q.includes('hevc') || u.includes('h265') || u.includes('x265') || u.includes('hev1');
}

function pickBestStreamIndex(
  list: StreamItem[],
  mode: 'auto' | 'manual',
  preferredQuality: string,
): number {
  if (!list.length) return 0;
  const hevcOk = canPlayHevc();
  const indexed = list.map((s, idx) => ({
    s,
    idx,
    res: parseStreamResolution(s.quality),
    hevc: isHevcStream(s),
    isAutoMaster: /\bauto\b/i.test(s.quality) && s.format === 'hls',
  }));

  if (mode === 'auto') {
    const compatible = indexed.filter((x) => hevcOk || !x.hevc);
    const pool = compatible.length > 0 ? compatible : indexed;
    // Pick highest resolution first; if tied, prefer adaptive HLS master if available so ABR works seamlessly
    pool.sort((a, b) => {
      if (b.res !== a.res) return b.res - a.res;
      return Number(b.isAutoMaster) - Number(a.isAutoMaster);
    });
    return pool[0]?.idx ?? 0;
  }

  const pref = preferredQuality.toLowerCase();
  const targetNum = pref === '4k' ? 2160 : parseInt(pref, 10) || 1080;
  const compatible = indexed.filter((x) => hevcOk || !x.hevc);
  const pool = compatible.length > 0 ? compatible : indexed;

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

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const VideoPlayerModal: React.FC = () => {
  const {
    playerSession,
    closePlayer,
    startPlayback,
    settings,
    updateSettings,
    saveHistoryProgress,
  } = useApp();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<HlsType | null>(null);
  const shakaRef = useRef<shakaType.Player | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [playerError, setPlayerError] = useState<string | null>(null);

  const [selectedStreamIdx, setSelectedStreamIdx] = useState(0);
  const [qualityMode, setQualityMode] = useState<'auto' | 'manual'>(() =>
    settings.defaultQuality === 'Auto' ? 'auto' : 'manual',
  );
  const [adaptiveLevels, setAdaptiveLevels] = useState<Array<{ id: number; label: string; height: number }>>([]);
  const [activeAdaptiveId, setActiveAdaptiveId] = useState<number>(-1); // -1 = Auto ABR
  const [currentAdaptiveHeight, setCurrentAdaptiveHeight] = useState<number | null>(null);
  const [videoDims, setVideoDims] = useState<{ width: number; height: number } | null>(null);
  const [audioTracks, setAudioTracks] = useState<Array<{ index: number; name: string }>>([]);
  const [activeAudioIdx, setActiveAudioIdx] = useState<number>(0);

  // Zero-rebuffer subtitle state
  const [activeSub, setActiveSub] = useState<SubtitleItem | null>(null);
  const [subCues, setSubCues] = useState<SubtitleCue[]>([]);
  const [activeSubText, setActiveSubText] = useState('');

  // Glass drawer menus
  const [activeDrawer, setActiveDrawer] = useState<'none' | 'quality' | 'subtitles' | 'audio' | 'episodes' | 'shortcuts'>('none');
  const [seekBadge, setSeekBadge] = useState<string | null>(null);
  const [hoverSeek, setHoverSeek] = useState<{ pct: number; sec: number } | null>(null);

  const hideTimerRef = useRef<number | null>(null);
  const lastSavedTimeRef = useRef(0);
  const qualityModeRef = useRef(qualityMode);
  const manualTargetHeightRef = useRef<number>(
    settings.defaultQuality === 'Auto'
      ? 0
      : settings.defaultQuality === '4K'
        ? 2160
        : parseInt(settings.defaultQuality, 10) || 1080,
  );
  qualityModeRef.current = qualityMode;

  const streams = playerSession?.playInfo.streamList ?? [];
  const subtitles = playerSession?.playInfo.subTitleList ?? [];

  // Select best stream matching user quality preference (Auto default = highest compatible quality first)
  useEffect(() => {
    if (!playerSession) return;
    const list = playerSession.playInfo.streamList;
    if (!list.length) return;

    const initialMode: 'auto' | 'manual' = settings.defaultQuality === 'Auto' ? 'auto' : 'manual';
    manualTargetHeightRef.current =
      initialMode === 'manual'
        ? settings.defaultQuality === '4K'
          ? 2160
          : parseInt(settings.defaultQuality, 10) || 1080
        : 0;
    setQualityMode(initialMode);
    setSelectedStreamIdx(pickBestStreamIndex(list, initialMode, settings.defaultQuality));
    setPlayerError(null);
    setActiveDrawer('none');

    // Auto-select English subtitle if available without forcing reload
    const engSub =
      playerSession.playInfo.subTitleList.find((s) => /english/i.test(s.language)) ??
      playerSession.playInfo.subTitleList[0] ??
      null;
    setActiveSub(engSub);
  }, [playerSession, settings.defaultQuality]);

  const activeStream = streams[selectedStreamIdx] ?? streams[0];

  // Auto-hide controls
  const pokeControls = useCallback(() => {
    setShowControls(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (activeDrawer === 'none') {
      hideTimerRef.current = window.setTimeout(() => {
        if (videoRef.current && !videoRef.current.paused) {
          setShowControls(false);
        }
      }, 3200);
    }
  }, [activeDrawer]);

  // Persist watch progress cleanly
  const flushProgress = useCallback(
    (immediate: boolean) => {
      if (!playerSession || !videoRef.current) return;
      const posMs = Math.floor((videoRef.current.currentTime || 0) * 1000);
      const durMs = Math.floor((videoRef.current.duration || 0) * 1000);
      if (posMs < 1000) return;

      saveHistoryProgress(
        {
          subjectId: playerSession.subject.id,
          name: playerSession.subject.name,
          poster: playerSession.subject.poster,
          isTvShow: playerSession.subject.isTvShow,
          season: playerSession.season,
          episode: playerSession.episode,
          episodeTitle: playerSession.episodeTitle,
          positionMs: posMs,
          durationMs: durMs,
          provider: playerSession.subject.provider ?? settings.activeProvider,
          updatedAt: Date.now(),
        },
        immediate,
      );
    },
    [playerSession, saveHistoryProgress, settings.activeProvider],
  );

  // Initialize Video Stream (HLS / DASH / MP4) ONLY when activeStream.url changes (never on subtitle change!)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeStream || !playerSession) return;

    let destroyed = false;
    setIsBuffering(true);
    setPlayerError(null);
    setAdaptiveLevels([]);
    setAudioTracks([]);
    setActiveAdaptiveId(-1);
    setCurrentAdaptiveHeight(null);
    setVideoDims(null);

    const destroyInstances = async () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (shakaRef.current) {
        await shakaRef.current.destroy().catch(() => {});
        shakaRef.current = null;
      }
    };

    const startTime =
      lastSavedTimeRef.current > 2 ? lastSavedTimeRef.current : playerSession.startPositionSec;

    void (async () => {
      await destroyInstances();
      if (destroyed) return;

      const streamUrl = activeStream.url;
      const isDash = activeStream.format === 'dash' || streamUrl.toLowerCase().includes('.mpd');
      const isHls =
        activeStream.format === 'hls' ||
        streamUrl.toLowerCase().includes('.m3u8') ||
        (!isDash && !streamUrl.toLowerCase().includes('.mp4'));

      const advanceOrShowError = (msg: string) => {
        if (destroyed) return;
        if (qualityModeRef.current === 'auto' && selectedStreamIdx + 1 < streams.length) {
          setSelectedStreamIdx((i) => i + 1);
        } else {
          setPlayerError(msg);
          setIsBuffering(false);
        }
      };

      if (isDash) {
        try {
          const { default: shaka } = await import('shaka-player');
          if (destroyed) return;
          shaka.polyfill.installAll();
          const player = new shaka.Player();
          await player.attach(video);
          shakaRef.current = player;

          player.configure({
            abr: {
              enabled: qualityModeRef.current === 'auto',
              defaultBandwidthEstimate: 15_000_000,
            },
          });

          const syncShakaTracks = () => {
            if (destroyed) return;
            const variants = player.getVariantTracks().filter((t) => (t.height ?? 0) > 0);
            const bestByHeight = new Map<number, { id: number; label: string; height: number }>();
            for (const t of variants) {
              const h = t.height ?? 0;
              if (!h) continue;
              const prev = bestByHeight.get(h);
              if (!prev) {
                bestByHeight.set(h, {
                  id: t.id,
                  label: h >= 2160 ? '4K' : `${h}p`,
                  height: h,
                });
              }
            }
            const sorted = Array.from(bestByHeight.values()).sort((a, b) => b.height - a.height);
            setAdaptiveLevels(sorted);
            const activeTrack = variants.find((t) => t.active);
            if (activeTrack?.height) setCurrentAdaptiveHeight(activeTrack.height);
            return { variants, sorted };
          };

          player.addEventListener('adaptation', () => {
            const active = player.getVariantTracks().find((t) => t.active);
            if (active?.height) setCurrentAdaptiveHeight(active.height);
          });
          player.addEventListener('trackschanged', () => {
            syncShakaTracks();
          });
          const formatDashError = (errObj: unknown): string => {
            const code = (errObj as { code?: number; detail?: { code?: number } })?.code ??
              (errObj as { detail?: { code?: number } })?.detail?.code;
            if (isHevcStream(activeStream) && !canPlayHevc()) {
              return 'This DASH stream uses HEVC (H.265), which is not supported by your browser. Please select an H.264 MP4 stream (such as 1080p or 480p) or use a browser/device with HEVC decoding.';
            }
            if (code === 4032 || code === 3016) {
              return `DASH codec or format unsupported by this browser (Shaka error ${code}). Please try an MP4/HLS stream.`;
            }
            return code
              ? `Unable to load DASH stream (Shaka error ${code}).`
              : 'Unable to load DASH stream.';
          };

          player.addEventListener('error', (evt: unknown) => {
            advanceOrShowError(formatDashError(evt));
          });

          await player.load(streamUrl, null, 'application/dash+xml');
          if (destroyed) return;
          const res = syncShakaTracks();
          if (qualityModeRef.current === 'manual' && res?.sorted.length && manualTargetHeightRef.current > 0) {
            const target = manualTargetHeightRef.current;
            const chosen = res.sorted.reduce((a, b) =>
              Math.abs(b.height - target) < Math.abs(a.height - target) ? b : a,
            );
            const fullTrack = res.variants.find((v) => v.id === chosen.id);
            if (fullTrack) {
              player.configure({ abr: { enabled: false } });
              player.selectVariantTrack(fullTrack, true);
              setActiveAdaptiveId(chosen.id);
              setCurrentAdaptiveHeight(chosen.height);
            }
          }
          if (startTime > 2) video.currentTime = startTime;
          await video.play().catch(() => {});
        } catch (err: unknown) {
          const code = (err as { code?: number })?.code;
          if (isHevcStream(activeStream) && !canPlayHevc()) {
            advanceOrShowError(
              'This DASH stream uses HEVC (H.265), which is not supported by your browser. Please select an H.264 MP4 stream (such as 1080p or 480p) or use a browser/device with HEVC decoding.',
            );
          } else {
            advanceOrShowError(
              code ? `Unable to load DASH stream (Shaka error ${code}).` : 'Unable to load DASH stream.',
            );
          }
        }
        return;
      }

      const { default: Hls } = await import('hls.js');
      if (destroyed) return;

      if (isHls && Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          capLevelToPlayerSize: false,
          abrEwmaDefaultEstimate: 15_000_000,
          maxBufferLength: 35,
          maxMaxBufferLength: 60,
          fragLoadingMaxRetry: 4,
          manifestLoadingMaxRetry: 3,
        });
        hlsRef.current = hls;
        hls.loadSource(streamUrl);
        hls.attachMedia(video);

        hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
          const levels = data.levels
            .map((lvl, idx) => ({
              id: idx,
              label: lvl.height ? (lvl.height >= 2160 ? '4K' : `${lvl.height}p`) : `Level ${idx + 1}`,
              height: lvl.height || 0,
            }))
            .sort((a, b) => b.height - a.height);
          setAdaptiveLevels(levels);

          if (levels.length > 0) {
            if (qualityModeRef.current === 'manual' && manualTargetHeightRef.current > 0) {
              const target = manualTargetHeightRef.current;
              const matched = levels.reduce((a, b) =>
                Math.abs(b.height - target) < Math.abs(a.height - target) ? b : a,
              );
              hls.startLevel = matched.id;
              hls.currentLevel = matched.id;
              setActiveAdaptiveId(matched.id);
              setCurrentAdaptiveHeight(matched.height || null);
            } else {
              // Auto mode: prefer highest level first, then allow ABR to downshift per network
              hls.startLevel = levels[0].id;
              hls.currentLevel = -1;
              setActiveAdaptiveId(-1);
              setCurrentAdaptiveHeight(levels[0].height || null);
            }
          }

          if (startTime > 2) {
            video.currentTime = startTime;
          }
          void video.play().catch(() => {});
        });

        hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
          const lvl = hls.levels[data.level];
          if (lvl?.height) setCurrentAdaptiveHeight(lvl.height);
        });

        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_evt, data) => {
          setAudioTracks(
            data.audioTracks.map((t, i) => ({
              index: i,
              name: t.name || t.lang || `Audio ${i + 1}`,
            })),
          );
          setActiveAudioIdx(hls.audioTrack);
        });

        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (data.fatal) {
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              hls.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
            } else {
              advanceOrShowError('Playback stream failed. Try switching server or quality.');
            }
          }
        });
        return;
      }

      // Native HTML5 MP4 / Safari HLS
      video.src = streamUrl;
      video.onloadedmetadata = () => {
        if (startTime > 2) video.currentTime = startTime;
        void video.play().catch(() => {});
      };
      video.onerror = () => {
        advanceOrShowError('Stream format is unsupported by this browser. Try another quality.');
      };
    })();

    return () => {
      destroyed = true;
      void destroyInstances();
    };
  }, [activeStream?.url]);

  // Adaptive network downshift on sustained buffer stall ONLY when Auto mode is active
  useEffect(() => {
    if (qualityMode !== 'auto' || !isBuffering || !isPlaying || playerError) return;
    if (adaptiveLevels.length > 1) return; // HLS/Shaka ABR handles internal adaptive levels automatically
    const currRes = activeStream ? parseStreamResolution(activeStream.quality) : 0;
    const hevcOk = canPlayHevc();
    const nextLowerIdx = streams.findIndex((s, i) => {
      if (i <= selectedStreamIdx) return false;
      if (!hevcOk && isHevcStream(s)) return false;
      const r = parseStreamResolution(s.quality);
      return currRes === 0 || (r > 0 && r < currRes);
    });
    if (nextLowerIdx === -1) return;

    const timer = window.setTimeout(() => {
      lastSavedTimeRef.current = videoRef.current?.currentTime ?? 0;
      setSelectedStreamIdx(nextLowerIdx);
      setSeekBadge(`Auto → ${streams[nextLowerIdx].quality}`);
      window.setTimeout(() => setSeekBadge(null), 1800);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [qualityMode, isBuffering, isPlaying, playerError, adaptiveLevels.length, activeStream, streams, selectedStreamIdx]);

  // Fetch & parse subtitles completely independently of video playback (ZERO re-buffering!)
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

  // Update active subtitle cue text smoothly
  useEffect(() => {
    if (!subCues.length) {
      setActiveSubText('');
      return;
    }
    setActiveSubText(findActiveSubtitleText(subCues, currentTime, settings.subtitleOffsetSec));
  }, [subCues, currentTime, settings.subtitleOffsetSec]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
    pokeControls();
  }, [pokeControls]);

  const seekBy = useCallback(
    (deltaSec: number) => {
      const v = videoRef.current;
      if (!v) return;
      const next = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + deltaSec));
      v.currentTime = next;
      setCurrentTime(next);
      setSeekBadge(`${deltaSec > 0 ? '+' : ''}${deltaSec}s`);
      window.setTimeout(() => setSeekBadge(null), 700);
      pokeControls();
    },
    [pokeControls],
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
    if (!v || !document.pictureInPictureEnabled) return;
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture().catch(() => {});
    } else {
      await v.requestPictureInPicture().catch(() => {});
    }
  }, []);

  // Episode navigation helper
  const currentSeasonObj = useMemo(() => {
    if (!playerSession) return null;
    return (
      playerSession.subject.seasonList.find((s) => s.season === playerSession.season) ??
      playerSession.subject.seasonList[0] ??
      null
    );
  }, [playerSession]);

  const nextEpisodeObj = useMemo(() => {
    if (!playerSession || !currentSeasonObj) return null;
    const idx = currentSeasonObj.episodeList.findIndex((e) => e.episode === playerSession.episode);
    return idx >= 0 && idx + 1 < currentSeasonObj.episodeList.length
      ? currentSeasonObj.episodeList[idx + 1]
      : null;
  }, [playerSession, currentSeasonObj]);

  const playNextEpisode = useCallback(() => {
    if (!playerSession || !nextEpisodeObj) return;
    lastSavedTimeRef.current = 0;
    flushProgress(true);
    void startPlayback({
      subject: playerSession.subject,
      season: playerSession.season,
      episode: nextEpisodeObj.episode,
      episodeTitle: nextEpisodeObj.title,
      resourceId: playerSession.resourceId,
      resumeIfSaved: false,
    });
  }, [flushProgress, nextEpisodeObj, playerSession, startPlayback]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!playerSession) return;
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
        setActiveDrawer((d) => (d === 'subtitles' ? 'none' : 'subtitles'));
      } else if (k === 'n' && nextEpisodeObj) {
        e.preventDefault();
        playNextEpisode();
      } else if (e.key === '?') {
        setActiveDrawer((d) => (d === 'shortcuts' ? 'none' : 'shortcuts'));
      } else if (e.key === 'Escape') {
        if (activeDrawer !== 'none') setActiveDrawer('none');
        else if (!document.fullscreenElement) {
          flushProgress(true);
          closePlayer();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDrawer, closePlayer, flushProgress, nextEpisodeObj, playNextEpisode, playerSession, seekBy, toggleFullscreen, togglePlay]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  if (!playerSession) return null;

  const { skipIntroStartSec, skipIntroEndSec, skipOutroStartSec } = playerSession.playInfo;
  const showSkipIntro =
    settings.skipIntroEnabled &&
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
      return target && target.toLowerCase() !== 'auto' ? `Auto · ${target}` : 'Auto';
    }

    if (activeAdaptiveId >= 0) {
      return adaptiveLevels.find((l) => l.id === activeAdaptiveId)?.label ?? liveRes ?? 'Fixed';
    }
    return liveRes ?? activeStream?.quality ?? 'Fixed';
  }, [actualResLabel, currentAdaptiveHeight, qualityMode, activeAdaptiveId, adaptiveLevels, activeStream?.quality]);

  const applyAdaptiveSelection = useCallback(
    (levelId: number, levelHeight?: number) => {
      if (hlsRef.current) {
        hlsRef.current.currentLevel = levelId;
      }
      if (shakaRef.current) {
        if (levelId === -1) {
          shakaRef.current.configure({ abr: { enabled: true } });
        } else {
          const track = shakaRef.current.getVariantTracks().find((t) => t.id === levelId);
          if (track) {
            shakaRef.current.configure({ abr: { enabled: false } });
            shakaRef.current.selectVariantTrack(track, true);
          }
        }
      }
      setActiveAdaptiveId(levelId);
      if (levelHeight && levelHeight > 0) setCurrentAdaptiveHeight(levelHeight);
    },
    [],
  );

  const showSkipOutro =
    Boolean(nextEpisodeObj) &&
    ((skipOutroStartSec != null && currentTime >= skipOutroStartSec) ||
      (duration > 180 && duration - currentTime <= 45));

  return (
    <div
      ref={containerRef}
      onMouseMove={pokeControls}
      onClick={pokeControls}
      className="fixed inset-0 z-50 flex flex-col bg-black select-none"
    >
      {/* Main Video Surface */}
      <video
        ref={videoRef}
        playsInline
        onClick={(e) => {
          e.stopPropagation();
          if (activeDrawer !== 'none') setActiveDrawer('none');
          else togglePlay();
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
          const t = e.currentTarget.currentTime || 0;
          setCurrentTime(t);
          lastSavedTimeRef.current = t;
          flushProgress(false);
        }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration || 0)}
        onEnded={() => {
          flushProgress(true);
          if (settings.autoNextEpisode && nextEpisodeObj) {
            playNextEpisode();
          }
        }}
        className="h-full w-full object-contain"
      />

      {/* Custom Glass Subtitle Overlay */}
      {activeSubText && (
        <div
          className={`pointer-events-none absolute inset-x-4 flex justify-center transition-all duration-200 ${
            showControls ? 'bottom-28 sm:bottom-32' : 'bottom-8 sm:bottom-12'
          }`}
        >
          <div
            className="max-w-3xl whitespace-pre-line rounded-xl bg-black/70 px-4 py-1.5 text-center font-medium text-white shadow-xl backdrop-blur-md"
            style={{ fontSize: `${settings.subtitleFontSize}px`, lineHeight: 1.45 }}
          >
            {activeSubText}
          </div>
        </div>
      )}

      {/* Buffering Spinner */}
      {isBuffering && !playerError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="glass-panel-strong flex items-center gap-3 rounded-2xl px-5 py-3 text-sm font-medium text-white">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-white/25 border-t-white" />
            <span>Buffering stream...</span>
          </div>
        </div>
      )}

      {/* Seek Feedback Pill */}
      {seekBadge && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
          <div className="glass-panel-strong rounded-2xl px-5 py-2.5 font-display text-lg font-extrabold text-white">
            {seekBadge}
          </div>
        </div>
      )}

      {/* Error Recovery Card */}
      {playerError && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/80 p-6 backdrop-blur-md">
          <div className="glass-panel-strong max-w-md space-y-4 rounded-3xl p-6 text-center">
            <h3 className="font-display text-xl font-bold text-white">Stream Error</h3>
            <p className="text-sm text-zinc-300">{playerError}</p>
            <div className="flex flex-wrap justify-center gap-2">
              {streams.map((st, idx) => (
                <button
                  key={`${st.quality}-${idx}`}
                  type="button"
                  onClick={() => {
                    setSelectedStreamIdx(idx);
                    setPlayerError(null);
                  }}
                  className="glass-pill rounded-xl px-4 py-2 text-xs font-semibold text-white"
                >
                  Try {st.quality}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  flushProgress(true);
                  closePlayer();
                }}
                className="accent-btn rounded-xl px-4 py-2 text-xs font-bold text-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Skip Intro / Skip Outro Floating Pills */}
      <div className="absolute bottom-28 right-6 z-20 flex flex-col gap-2 sm:bottom-32">
        {showSkipIntro && skipIntroEndSec != null && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (videoRef.current) videoRef.current.currentTime = skipIntroEndSec;
            }}
            className="glass-panel-strong flex items-center gap-2 rounded-2xl px-5 py-2.5 text-sm font-bold text-white shadow-xl hover:bg-white/20"
          >
            <FastForward className="h-4 w-4 text-amber-400" />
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
            className="accent-btn flex items-center gap-2 rounded-2xl px-5 py-2.5 text-sm font-bold text-white shadow-xl"
          >
            <SkipForward className="h-4 w-4" />
            <span>Next Episode ({nextEpisodeObj.episode})</span>
          </button>
        )}
      </div>

      {/* Top Glass Header */}
      <div
        className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 via-black/40 to-transparent px-4 py-4 transition-opacity duration-300 sm:px-6 ${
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
              closePlayer();
            }}
            className="glass-pill flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h2 className="truncate font-display text-base font-bold text-white sm:text-lg">
              {playerSession.subject.name}
            </h2>
            <p className="truncate text-xs text-zinc-300">
              {playerSession.subject.isTvShow
                ? `Season ${playerSession.season} • Episode ${playerSession.episode} — ${playerSession.episodeTitle} • ${displayedQualityText}`
                : actualResLabel && videoDims
                  ? `${displayedQualityText} (${videoDims.width}×${videoDims.height})${activeStream?.size ? ` • ${activeStream.size}` : ''}`
                  : displayedQualityText}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {activeStream && (
            <a
              href={activeStream.rawUrl || activeStream.url}
              download
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="Download / Open Stream"
              className="glass-pill hidden h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-white sm:flex"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Save</span>
            </a>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setActiveDrawer((d) => (d === 'shortcuts' ? 'none' : 'shortcuts'));
            }}
            title="Keyboard Shortcuts (?)"
            className="glass-pill hidden h-9 w-9 items-center justify-center rounded-xl text-zinc-200 sm:flex"
          >
            <HelpCircle className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void togglePiP();
            }}
            title="Picture-in-Picture"
            className="glass-pill flex h-9 w-9 items-center justify-center rounded-xl text-zinc-200"
          >
            <PictureInPicture2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Center Quick Transport (Mobile & Mouse friendly) */}
      <div
        className={`pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-8 transition-opacity duration-200 sm:gap-14 ${
          showControls && !isBuffering && !playerError ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            seekBy(-10);
          }}
          className="glass-pill pointer-events-auto flex h-12 w-12 items-center justify-center rounded-full text-white"
          aria-label="Rewind 10 seconds"
        >
          <RotateCcw className="h-5 w-5" />
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          className="accent-btn pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full text-white shadow-2xl"
          aria-label={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? <Pause className="h-7 w-7 fill-white" /> : <Play className="h-7 w-7 fill-white ml-0.5" />}
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            seekBy(10);
          }}
          className="glass-pill pointer-events-auto flex h-12 w-12 items-center justify-center rounded-full text-white"
          aria-label="Forward 10 seconds"
        >
          <RotateCw className="h-5 w-5" />
        </button>
      </div>

      {/* Bottom Glass Controls Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 z-20 space-y-3 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-4 pb-5 pt-10 transition-opacity duration-300 sm:px-6 ${
          showControls ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Interactive Seek Bar with Hover Timestamp Tooltip */}
        <div
          className="group relative flex h-5 cursor-pointer items-center"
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
              className="glass-panel-strong pointer-events-none absolute -top-9 -translate-x-1/2 rounded-lg px-2 py-1 text-xs font-bold text-white"
              style={{ left: `${hoverSeek.pct * 100}%` }}
            >
              {formatTime(hoverSeek.sec)}
            </div>
          )}
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20 transition-all group-hover:h-2">
            <div
              className="h-full rounded-full"
              style={{
                width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%`,
                backgroundColor: 'var(--accent-primary)',
              }}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left Time & Volume */}
          <div className="flex items-center gap-3">
            <span className="font-mono text-xs font-semibold text-zinc-200 sm:text-sm">
              {formatTime(currentTime)} <span className="text-zinc-500">/</span> {formatTime(duration)}
            </span>

            <div className="hidden items-center gap-2 sm:flex">
              <button
                type="button"
                onClick={() => {
                  setIsMuted((m) => {
                    if (videoRef.current) videoRef.current.muted = !m;
                    return !m;
                  });
                }}
                className="text-zinc-200 hover:text-white"
              >
                {isMuted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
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
                className="h-1 w-20 accent-white"
              />
            </div>
          </div>

          {/* Right Feature Pills */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {/* Playback Speed */}
            <button
              type="button"
              onClick={() => {
                const speeds = [1, 1.25, 1.5, 2, 0.75];
                const next = speeds[(speeds.indexOf(playbackRate) + 1) % speeds.length];
                setPlaybackRate(next);
                if (videoRef.current) videoRef.current.playbackRate = next;
              }}
              className="glass-pill flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-bold text-white"
            >
              <Gauge className="h-3.5 w-3.5" />
              <span>{playbackRate}x</span>
            </button>

            {/* Subtitles */}
            <button
              type="button"
              onClick={() => setActiveDrawer((d) => (d === 'subtitles' ? 'none' : 'subtitles'))}
              className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ${
                activeDrawer === 'subtitles' || activeSub
                  ? 'bg-white/20 text-white ring-1 ring-white/25'
                  : 'glass-pill text-zinc-300'
              }`}
            >
              <Captions className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{activeSub ? activeSub.language : 'Subtitles'}</span>
            </button>

            {/* Audio / Dub */}
            {(audioTracks.length > 0 || playerSession.subject.resourceDetectors.length > 0) && (
              <button
                type="button"
                onClick={() => setActiveDrawer((d) => (d === 'audio' ? 'none' : 'audio'))}
                className="glass-pill flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-zinc-200"
              >
                <Globe className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Audio</span>
              </button>
            )}

            {/* Quality */}
            <button
              type="button"
              onClick={() => setActiveDrawer((d) => (d === 'quality' ? 'none' : 'quality'))}
              className="glass-pill flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-zinc-200"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>{displayedQualityText}</span>
            </button>

            {/* Episodes Drawer */}
            {currentSeasonObj && currentSeasonObj.episodeList.length > 1 && (
              <button
                type="button"
                onClick={() => setActiveDrawer((d) => (d === 'episodes' ? 'none' : 'episodes'))}
                className="glass-pill flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-zinc-200"
              >
                <ListVideo className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Episodes</span>
              </button>
            )}

            {/* Fullscreen */}
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="glass-pill flex h-8 w-8 items-center justify-center rounded-xl text-white"
              aria-label="Toggle Fullscreen"
            >
              {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>

      {/* Side / Floating Glass Drawers */}
      {activeDrawer !== 'none' && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="glass-panel-strong absolute bottom-24 right-4 z-30 max-h-[60vh] w-80 overflow-y-auto rounded-3xl p-4 shadow-2xl sm:right-6"
        >
          <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-2">
            <h3 className="font-display text-sm font-bold uppercase tracking-wider text-white">
              {activeDrawer === 'quality' && 'Stream Quality'}
              {activeDrawer === 'subtitles' && 'Subtitles & Sync'}
              {activeDrawer === 'audio' && 'Audio & Dubs'}
              {activeDrawer === 'episodes' && `Season ${playerSession.season} Episodes`}
              {activeDrawer === 'shortcuts' && 'Keyboard Shortcuts'}
            </h3>
            <button
              type="button"
              onClick={() => setActiveDrawer('none')}
              className="text-zinc-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {activeDrawer === 'quality' && (
            <div className="space-y-2.5">
              {actualResLabel && videoDims && (
                <div className="flex items-center justify-between rounded-xl bg-white/[0.06] px-3 py-2 text-[11px]">
                  <span className="text-zinc-400">
                    Playing ({qualityMode === 'auto' ? 'Auto' : 'Fixed'})
                  </span>
                  <span className="font-mono font-bold text-emerald-400">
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
                  const bestAutoIdx = pickBestStreamIndex(streams, 'auto', 'Auto');
                  if (bestAutoIdx !== selectedStreamIdx) {
                    lastSavedTimeRef.current = videoRef.current?.currentTime ?? 0;
                    setSelectedStreamIdx(bestAutoIdx);
                  }
                  setActiveDrawer('none');
                }}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold ${
                  qualityMode === 'auto' ? 'accent-btn text-white' : 'glass-pill text-zinc-200'
                }`}
              >
                <span>Auto (Highest First)</span>
                <span className="text-[11px] opacity-80">Adapts to network</span>
              </button>

              {adaptiveLevels.length > 0 && (
                <div className="space-y-1.5 pb-1">
                  <div className="text-[11px] font-semibold text-zinc-400">Fixed Stream Levels</div>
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
                          setActiveDrawer('none');
                        }}
                        className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold ${
                          isLocked ? 'accent-btn text-white' : 'glass-pill text-zinc-200'
                        }`}
                      >
                        <span>{lvl.label}</span>
                        <span className="text-[11px] opacity-75">{isLocked ? 'Locked' : 'Fixed'}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-zinc-400">Stream Sources</div>
                {streams.map((st, idx) => {
                  const isLockedSource = qualityMode === 'manual' && idx === selectedStreamIdx;
                  const isAutoActiveSource = qualityMode === 'auto' && idx === selectedStreamIdx;
                  const hevcUnsupported = isHevcStream(st) && !canPlayHevc();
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
                        setActiveDrawer('none');
                      }}
                      className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold ${
                        isLockedSource
                          ? 'accent-btn text-white'
                          : isAutoActiveSource
                            ? 'bg-white/20 text-white ring-1 ring-white/30'
                            : hevcUnsupported
                              ? 'glass-pill text-zinc-400 opacity-80'
                              : 'glass-pill text-zinc-200'
                      }`}
                    >
                      <span>{st.quality}</span>
                      <span className="text-[11px] opacity-75">
                        {st.size || st.format?.toUpperCase()}
                        {isLockedSource ? ' • Fixed' : ''}
                        {hevcUnsupported ? ' • No Browser HEVC' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeDrawer === 'subtitles' && (
            <div className="space-y-3">
              {/* Sync Offset Control (Fixes Missing Feature in Android!) */}
              <div className="rounded-2xl bg-white/[0.05] p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-zinc-300">Subtitle Sync Offset</span>
                  <span className="font-mono font-bold text-amber-400">
                    {settings.subtitleOffsetSec > 0 ? '+' : ''}
                    {settings.subtitleOffsetSec.toFixed(2)}s
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateSettings({ subtitleOffsetSec: Number((settings.subtitleOffsetSec - 0.5).toFixed(2)) })}
                    className="glass-pill flex-1 rounded-lg py-1 text-xs font-bold text-white"
                  >
                    -0.5s
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSettings({ subtitleOffsetSec: 0 })}
                    className="glass-pill rounded-lg px-2.5 py-1 text-xs text-zinc-300"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSettings({ subtitleOffsetSec: Number((settings.subtitleOffsetSec + 0.5).toFixed(2)) })}
                    className="glass-pill flex-1 rounded-lg py-1 text-xs font-bold text-white"
                  >
                    +0.5s
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setActiveSub(null);
                    setActiveDrawer('none');
                  }}
                  className={`w-full rounded-xl px-3 py-2 text-left text-xs font-semibold ${
                    !activeSub ? 'accent-btn text-white' : 'glass-pill text-zinc-200'
                  }`}
                >
                  Off (No Subtitles)
                </button>
                {subtitles.map((sub) => (
                  <button
                    key={sub.url}
                    type="button"
                    onClick={() => {
                      setActiveSub(sub);
                      setActiveDrawer('none');
                    }}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold ${
                      activeSub?.url === sub.url ? 'accent-btn text-white' : 'glass-pill text-zinc-200'
                    }`}
                  >
                    <span className="truncate">{sub.language}</span>
                    <span className="text-[10px] opacity-70">{sub.source || 'VTT'}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeDrawer === 'audio' && (
            <div className="space-y-3">
              {audioTracks.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-zinc-400">Embedded Stream Audio</div>
                  {audioTracks.map((t) => (
                    <button
                      key={t.index}
                      type="button"
                      onClick={() => {
                        if (hlsRef.current) hlsRef.current.audioTrack = t.index;
                        setActiveAudioIdx(t.index);
                        setActiveDrawer('none');
                      }}
                      className={`w-full rounded-xl px-3 py-2 text-left text-xs font-semibold ${
                        activeAudioIdx === t.index ? 'accent-btn text-white' : 'glass-pill text-zinc-200'
                      }`}
                    >
                      {t.name}
                    </button>
                  ))}
                </div>
              )}

              {playerSession.subject.resourceDetectors.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-zinc-400">Provider Audio Dubs</div>
                  {playerSession.subject.resourceDetectors.map((det) => (
                    <button
                      key={det.resourceId}
                      type="button"
                      onClick={() => {
                        lastSavedTimeRef.current = videoRef.current?.currentTime ?? 0;
                        setActiveDrawer('none');
                        void startPlayback({
                          subject: playerSession.subject,
                          season: playerSession.season,
                          episode: playerSession.episode,
                          episodeTitle: playerSession.episodeTitle,
                          resourceId: det.resourceId,
                          resumeIfSaved: true,
                        });
                      }}
                      className={`w-full rounded-xl px-3 py-2 text-left text-xs font-semibold ${
                        playerSession.resourceId === det.resourceId ? 'accent-btn text-white' : 'glass-pill text-zinc-200'
                      }`}
                    >
                      {det.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeDrawer === 'episodes' && currentSeasonObj && (
            <div className="space-y-1.5">
              {currentSeasonObj.episodeList.map((ep) => {
                const isCurr = ep.episode === playerSession.episode;
                return (
                  <button
                    key={ep.episode}
                    type="button"
                    onClick={() => {
                      lastSavedTimeRef.current = 0;
                      flushProgress(true);
                      setActiveDrawer('none');
                      void startPlayback({
                        subject: playerSession.subject,
                        season: playerSession.season,
                        episode: ep.episode,
                        episodeTitle: ep.title,
                        resourceId: playerSession.resourceId,
                        resumeIfSaved: true,
                      });
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs ${
                      isCurr ? 'accent-btn font-bold text-white' : 'glass-pill text-zinc-200'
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

          {activeDrawer === 'shortcuts' && (
            <div className="space-y-2 text-xs text-zinc-300">
              {[
                ['Space / K', 'Play / Pause'],
                ['← / → or J / L', 'Seek ±10 seconds'],
                ['F', 'Toggle Fullscreen'],
                ['M', 'Mute / Unmute'],
                ['C', 'Subtitles & Sync'],
                ['N', 'Next Episode'],
                ['Double Click', 'Seek ±10s left/right'],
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
