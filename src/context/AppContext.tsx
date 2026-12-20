import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type {
  AppSettings,
  CategorySection,
  CategoryTabOption,
  MovieSubject,
  MusicTrack,
  OttPlatform,
  PlayInfo,
  ProviderId,
  StructuredPlaybackError,
  WatchHistoryItem,
} from '@shared/types';
import { clearClientApiCache, fetchPlayInfo, resolveMusicStream } from '../lib/api';

export const ALL_CATEGORY_TABS: CategoryTabOption[] = [
  { id: 0, label: 'Home' },
  { id: 2, label: 'Movies' },
  { id: 5, label: 'Series' },
  { id: 8, label: 'Anime' },
  { id: 18, label: 'Asian' },
  { id: 19, label: 'Western' },
  { id: 23, label: 'Kids' },
];

export const REGION_OPTIONS = [
  { iso: 'IN', country: 'India', flag: '🇮🇳' },
  { iso: 'US', country: 'United States', flag: '🇺🇸' },
  { iso: 'GB', country: 'United Kingdom', flag: '🇬🇧' },
  { iso: 'ID', country: 'Indonesia', flag: '🇮🇩' },
  { iso: 'PH', country: 'Philippines', flag: '🇵🇭' },
  { iso: 'MY', country: 'Malaysia', flag: '🇲🇾' },
  { iso: 'AU', country: 'Australia', flag: '🇦🇺' },
  { iso: 'CA', country: 'Canada', flag: '🇨🇦' },
  { iso: 'DE', country: 'Germany', flag: '🇩🇪' },
  { iso: 'FR', country: 'France', flag: '🇫🇷' },
  { iso: 'JP', country: 'Japan', flag: '🇯🇵' },
  { iso: 'KR', country: 'South Korea', flag: '🇰🇷' },
  { iso: 'BR', country: 'Brazil', flag: '🇧🇷' },
  { iso: 'PK', country: 'Pakistan', flag: '🇵🇰' },
  { iso: 'BD', country: 'Bangladesh', flag: '🇧🇩' },
];

export type MainTab = 'home' | 'search' | 'livetv' | 'music' | 'library' | 'settings';

export interface PlayerSession {
  subject: MovieSubject;
  playInfo: PlayInfo;
  season: number;
  episode: number;
  episodeTitle: string;
  resourceId?: string;
  startPositionSec: number;
}

const DEFAULT_SETTINGS: AppSettings = {
  activeProvider: 'moviebox',
  regionIso: 'IN',
  regionCountry: 'India',
  defaultQuality: 'Auto',
  skipIntroEnabled: true,
  autoNextEpisode: true,
  accentTheme: 'dlix',
  musicSource: 'ytmusic',
  subtitleOffsetSec: 0,
  subtitleFontSize: 18,
  categoryIds: [0, 2, 5, 8, 18],
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface AppContextValue {
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;
  switchProvider: (provider: ProviderId) => void;

  activeTab: MainTab;
  setActiveTab: (tab: MainTab) => void;
  activeCategoryId: number;
  setActiveCategoryId: (id: number) => void;

  selectedSubject: MovieSubject | null;
  setSelectedSubject: (sub: MovieSubject | null) => void;
  selectedOtt: OttPlatform | null;
  setSelectedOtt: (ott: OttPlatform | null) => void;
  activeCatalogSection: CategorySection | null;
  setActiveCatalogSection: (sec: CategorySection | null) => void;

  isCommandSearchOpen: boolean;
  setIsCommandSearchOpen: (open: boolean) => void;

  playerSession: PlayerSession | null;
  isResolvingPlayer: boolean;
  resolvingLabel: string;
  playerResolveError: StructuredPlaybackError | null;
  clearPlayerError: () => void;
  switchProviderFromUnavailable: (provider: ProviderId) => void;
  startPlayback: (opts: {
    subject: MovieSubject;
    season?: number;
    episode?: number;
    episodeTitle?: string;
    resourceId?: string;
    resumeIfSaved?: boolean;
  }) => Promise<void>;
  closePlayer: () => void;

  watchlist: MovieSubject[];
  isInWatchlist: (id: string) => boolean;
  toggleWatchlist: (sub: MovieSubject) => void;

  history: WatchHistoryItem[];
  saveHistoryProgress: (item: WatchHistoryItem, immediate?: boolean) => void;
  removeHistoryItem: (subjectId: string) => void;
  clearHistory: () => void;
  getSavedPositionSec: (subjectId: string, season: number, episode: number) => number;

  favoriteChannelIds: string[];
  toggleFavoriteChannel: (channelId: string) => void;

  // Global Music Controller
  musicTrack: MusicTrack | null;
  musicQueue: MusicTrack[];
  musicIsPlaying: boolean;
  musicIsBuffering: boolean;
  musicTimeSec: number;
  musicDurationSec: number;
  musicFullPlayerOpen: boolean;
  setMusicFullPlayerOpen: (open: boolean) => void;
  likedTracks: MusicTrack[];
  playMusicTrack: (track: MusicTrack, queue?: MusicTrack[]) => Promise<void>;
  toggleMusicPlayPause: () => void;
  seekMusicTo: (sec: number) => void;
  nextMusicTrack: () => void;
  prevMusicTrack: () => void;
  toggleLikeMusicTrack: (track: MusicTrack) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

const SETTINGS_STORAGE_KEY = 'dlix_web_settings_v1';

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [settings, setSettings] = useState<AppSettings>(() => {
    const saved = readStorage<Partial<AppSettings> | null>(SETTINGS_STORAGE_KEY, null);
    return saved ? { ...DEFAULT_SETTINGS, ...saved } : DEFAULT_SETTINGS;
  });

  const [activeTab, setActiveTab] = useState<MainTab>(() =>
    settings.activeProvider === 'music' ? 'music' : 'home',
  );
  const [activeCategoryId, setActiveCategoryId] = useState<number>(() => settings.categoryIds[0] ?? 0);

  const [selectedSubject, setSelectedSubject] = useState<MovieSubject | null>(null);
  const [selectedOtt, setSelectedOtt] = useState<OttPlatform | null>(null);
  const [activeCatalogSection, setActiveCatalogSection] = useState<CategorySection | null>(null);
  const [isCommandSearchOpen, setIsCommandSearchOpen] = useState(false);

  const [playerSession, setPlayerSession] = useState<PlayerSession | null>(null);
  const [isResolvingPlayer, setIsResolvingPlayer] = useState(false);
  const [resolvingLabel, setResolvingLabel] = useState('');
  const [playerResolveError, setPlayerResolveError] = useState<StructuredPlaybackError | null>(null);
  const resolveAbortRef = useRef<AbortController | null>(null);

  const [watchlist, setWatchlist] = useState<MovieSubject[]>(() =>
    readStorage<MovieSubject[]>('dlix_web_watchlist_v1', []),
  );
  const [history, setHistory] = useState<WatchHistoryItem[]>(() =>
    readStorage<WatchHistoryItem[]>('dlix_web_history_v1', []),
  );
  const [favoriteChannelIds, setFavoriteChannelIds] = useState<string[]>(() =>
    readStorage<string[]>('dlix_web_fav_channels_v1', []),
  );
  const lastHistoryWriteRef = useRef<number>(0);

  // Sync accent theme attribute
  useEffect(() => {
    document.documentElement.setAttribute('data-accent', settings.accentTheme);
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    localStorage.setItem('dlix_web_watchlist_v1', JSON.stringify(watchlist));
  }, [watchlist]);

  useEffect(() => {
    localStorage.setItem('dlix_web_fav_channels_v1', JSON.stringify(favoriteChannelIds));
  }, [favoriteChannelIds]);

  // Global Cmd+K / '/' shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandSearchOpen((v) => !v);
      } else if (
        e.key === '/' &&
        !playerSession &&
        !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)
      ) {
        e.preventDefault();
        setIsCommandSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playerSession]);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const switchProvider = useCallback((provider: ProviderId) => {
    clearClientApiCache();
    setSettings((prev) => ({ ...prev, activeProvider: provider }));
    setSelectedOtt(null);
    setActiveCatalogSection(null);
    if (provider === 'music') {
      setActiveTab('music');
    } else {
      setActiveCategoryId(0);
      setActiveTab((curr) => (curr === 'music' ? 'home' : curr));
    }
  }, []);

  const getSavedPositionSec = useCallback(
    (subjectId: string, season: number, episode: number): number => {
      const hit = history.find(
        (h) => h.subjectId === subjectId && h.season === season && h.episode === episode,
      );
      if (!hit || hit.positionMs < 5000) return 0;
      if (hit.durationMs > 0 && hit.positionMs / hit.durationMs > 0.96) return 0;
      return Math.floor(hit.positionMs / 1000);
    },
    [history],
  );

  const saveHistoryProgress = useCallback((item: WatchHistoryItem, immediate = false) => {
    const now = Date.now();
    // Throttle frequent 1s playback ticks to every 5s unless paused/closed (fixes SQLite/storage write spam!)
    if (!immediate && now - lastHistoryWriteRef.current < 5000) return;
    lastHistoryWriteRef.current = now;

    setHistory((prev) => {
      const filtered = prev.filter((x) => x.subjectId !== item.subjectId);
      const next = [{ ...item, updatedAt: now }, ...filtered].slice(0, 60);
      localStorage.setItem('dlix_web_history_v1', JSON.stringify(next));
      return next;
    });
  }, []);

  const removeHistoryItem = useCallback((subjectId: string) => {
    setHistory((prev) => {
      const next = prev.filter((x) => x.subjectId !== subjectId);
      localStorage.setItem('dlix_web_history_v1', JSON.stringify(next));
      return next;
    });
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
    localStorage.removeItem('dlix_web_history_v1');
  }, []);

  const isInWatchlist = useCallback(
    (id: string) => {
      const norm = id.replace(/^(moviebox_|mb_)/, '');
      return watchlist.some((w) => w.id.replace(/^(moviebox_|mb_)/, '') === norm);
    },
    [watchlist],
  );

  const toggleWatchlist = useCallback((sub: MovieSubject) => {
    setWatchlist((prev) => {
      const norm = sub.id.replace(/^(moviebox_|mb_)/, '');
      const exists = prev.some((w) => w.id.replace(/^(moviebox_|mb_)/, '') === norm);
      if (exists) return prev.filter((w) => w.id.replace(/^(moviebox_|mb_)/, '') !== norm);
      return [sub, ...prev];
    });
  }, []);

  const toggleFavoriteChannel = useCallback((channelId: string) => {
    setFavoriteChannelIds((prev) =>
      prev.includes(channelId) ? prev.filter((x) => x !== channelId) : [channelId, ...prev],
    );
  }, []);

  const startPlayback = useCallback(
    async ({
      subject,
      season = 1,
      episode = 1,
      episodeTitle,
      resourceId,
      resumeIfSaved = true,
    }: {
      subject: MovieSubject;
      season?: number;
      episode?: number;
      episodeTitle?: string;
      resourceId?: string;
      resumeIfSaved?: boolean;
    }) => {
      resolveAbortRef.current?.abort();
      const ac = new AbortController();
      resolveAbortRef.current = ac;

      setPlayerResolveError(null);
      setIsResolvingPlayer(true);
      setResolvingLabel(
        subject.isTvShow ? `${subject.name} • S${season}E${episode}` : subject.name,
      );

      try {
        const info = await fetchPlayInfo({
          subjectId: subject.id,
          provider: settings.activeProvider,
          region: settings.regionIso,
          season,
          episode,
          resourceId,
          titleHint: subject.name,
          signal: ac.signal,
        });

        if (info.availability === 'unavailable' || !info.streamList.length) {
          setPlayerResolveError(
            info.unavailableReason ?? {
              category: 'provider_access_restricted',
              title: 'Playback Unavailable',
              message: 'No playable stream sources returned for this title or episode.',
              provider: info.provider ?? subject.provider ?? settings.activeProvider,
              retryable: true,
              suggestSwitchProvider: true,
            },
          );
          return;
        }

        const startPositionSec = resumeIfSaved ? getSavedPositionSec(subject.id, season, episode) : 0;
        setPlayerSession({
          subject,
          playInfo: info,
          season,
          episode,
          episodeTitle: episodeTitle || (subject.isTvShow ? `Episode ${episode}` : subject.name),
          resourceId,
          startPositionSec,
        });
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setPlayerResolveError({
            category: 'backend_unavailable',
            title: 'Stream Resolution Error',
            message:
              err instanceof Error ? err.message : 'Unable to resolve stream. Try another server or provider.',
            provider: subject.provider ?? settings.activeProvider,
            retryable: true,
            suggestSwitchProvider: true,
          });
        }
      } finally {
        setIsResolvingPlayer(false);
      }
    },
    [getSavedPositionSec, settings.activeProvider, settings.regionIso],
  );

  const closePlayer = useCallback(() => {
    setPlayerSession(null);
  }, []);

  const clearPlayerError = useCallback(() => {
    setPlayerResolveError(null);
  }, []);

  const switchProviderFromUnavailable = useCallback(
    (nextProvider: ProviderId) => {
      setPlayerSession(null);
      setPlayerResolveError(null);
      setSelectedSubject(null);
      switchProvider(nextProvider);
    },
    [switchProvider],
  );

  // ==================== GLOBAL MUSIC AUDIO ENGINE ====================
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [musicTrack, setMusicTrack] = useState<MusicTrack | null>(null);
  const [musicQueue, setMusicQueue] = useState<MusicTrack[]>([]);
  const [musicIsPlaying, setMusicIsPlaying] = useState(false);
  const [musicIsBuffering, setMusicIsBuffering] = useState(false);
  const [musicTimeSec, setMusicTimeSec] = useState(0);
  const [musicDurationSec, setMusicDurationSec] = useState(0);
  const [musicFullPlayerOpen, setMusicFullPlayerOpen] = useState(false);
  const [likedTracks, setLikedTracks] = useState<MusicTrack[]>(() =>
    readStorage<MusicTrack[]>('dlix_web_liked_music_v1', []),
  );

  useEffect(() => {
    localStorage.setItem('dlix_web_liked_music_v1', JSON.stringify(likedTracks));
  }, [likedTracks]);

  const playMusicTrack = useCallback(
    async (track: MusicTrack, queue?: MusicTrack[]) => {
      if (queue && queue.length) {
        setMusicQueue(queue);
      } else if (!musicQueue.some((t) => t.id === track.id)) {
        setMusicQueue((prev) => [track, ...prev].slice(0, 50));
      }

      setMusicTrack(track);
      setMusicIsBuffering(true);
      setMusicTimeSec(0);

      try {
        let streamUrl = track.streamUrl;
        if (!streamUrl) {
          streamUrl = await resolveMusicStream(track.source, track.id);
        }
        if (!streamUrl) {
          setMusicIsBuffering(false);
          setMusicIsPlaying(false);
          return;
        }

        if (!audioRef.current) {
          audioRef.current = new Audio();
        }
        const audio = audioRef.current;
        audio.src = streamUrl;
        audio.currentTime = 0;
        await audio.play();
        setMusicIsPlaying(true);
      } catch {
        setMusicIsPlaying(false);
      } finally {
        setMusicIsBuffering(false);
      }
    },
    [musicQueue],
  );

  const nextMusicTrack = useCallback(() => {
    if (!musicTrack || musicQueue.length === 0) return;
    const idx = musicQueue.findIndex((t) => t.id === musicTrack.id);
    const next = musicQueue[(idx + 1) % musicQueue.length];
    if (next) void playMusicTrack(next, musicQueue);
  }, [musicQueue, musicTrack, playMusicTrack]);

  const prevMusicTrack = useCallback(() => {
    if (!musicTrack || musicQueue.length === 0) return;
    const idx = musicQueue.findIndex((t) => t.id === musicTrack.id);
    const prev = musicQueue[(idx - 1 + musicQueue.length) % musicQueue.length];
    if (prev) void playMusicTrack(prev, musicQueue);
  }, [musicQueue, musicTrack, playMusicTrack]);

  useEffect(() => {
    const audio = audioRef.current ?? new Audio();
    audioRef.current = audio;

    const onTime = () => setMusicTimeSec(audio.currentTime || 0);
    const onDur = () => setMusicDurationSec(Number.isFinite(audio.duration) ? audio.duration : 0);
    const onPlay = () => {
      setMusicIsPlaying(true);
      setMusicIsBuffering(false);
    };
    const onPause = () => setMusicIsPlaying(false);
    const onWait = () => setMusicIsBuffering(true);
    const onCanPlay = () => setMusicIsBuffering(false);
    const onEnd = () => nextMusicTrack();

    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('durationchange', onDur);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('waiting', onWait);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('ended', onEnd);

    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('durationchange', onDur);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('waiting', onWait);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('ended', onEnd);
    };
  }, [nextMusicTrack]);

  const toggleMusicPlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !audio.src) return;
    if (audio.paused) {
      void audio.play();
    } else {
      audio.pause();
    }
  }, []);

  const seekMusicTo = useCallback((sec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, sec);
    setMusicTimeSec(audio.currentTime);
  }, []);

  const toggleLikeMusicTrack = useCallback((track: MusicTrack) => {
    setLikedTracks((prev) => {
      const exists = prev.some((t) => t.id === track.id && t.source === track.source);
      if (exists) return prev.filter((t) => !(t.id === track.id && t.source === track.source));
      return [track, ...prev];
    });
  }, []);

  return (
    <AppContext.Provider
      value={{
        settings,
        updateSettings,
        switchProvider,
        activeTab,
        setActiveTab,
        activeCategoryId,
        setActiveCategoryId,
        selectedSubject,
        setSelectedSubject,
        selectedOtt,
        setSelectedOtt,
        activeCatalogSection,
        setActiveCatalogSection,
        isCommandSearchOpen,
        setIsCommandSearchOpen,
        playerSession,
        isResolvingPlayer,
        resolvingLabel,
        playerResolveError,
        clearPlayerError,
        switchProviderFromUnavailable,
        startPlayback,
        closePlayer,
        watchlist,
        isInWatchlist,
        toggleWatchlist,
        history,
        saveHistoryProgress,
        removeHistoryItem,
        clearHistory,
        getSavedPositionSec,
        favoriteChannelIds,
        toggleFavoriteChannel,
        musicTrack,
        musicQueue,
        musicIsPlaying,
        musicIsBuffering,
        musicTimeSec,
        musicDurationSec,
        musicFullPlayerOpen,
        setMusicFullPlayerOpen,
        likedTracks,
        playMusicTrack,
        toggleMusicPlayPause,
        seekMusicTo,
        nextMusicTrack,
        prevMusicTrack,
        toggleLikeMusicTrack,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
