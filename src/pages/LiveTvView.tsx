import React, { useEffect, useMemo, useRef, useState } from 'react';
import type HlsType from 'hls.js';
import type shakaType from 'shaka-player';
import {
  ArrowLeft,
  Globe,
  Heart,
  Loader2,
  Maximize,
  Minimize,
  PictureInPicture2,
  Play,
  Radio,
  RefreshCw,
  Search,
  Tv,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { CountryItem, LiveChannelPlayData, UnifiedChannel } from '@shared/types';
import { fetchLiveChannels, fetchLiveCountries, resolveLiveChannel } from '../lib/api';
import { useApp } from '../context/AppContext';

const LiveBroadcastPlayer: React.FC<{
  channel: UnifiedChannel;
  allChannels: UnifiedChannel[];
  onSelectChannel: (ch: UnifiedChannel) => void;
  onClose: () => void;
}> = ({ channel, allChannels, onSelectChannel, onClose }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<HlsType | null>(null);
  const shakaRef = useRef<shakaType.Player | null>(null);

  const [playData, setPlayData] = useState<LiveChannelPlayData | null>(null);
  const [urlIndex, setUrlIndex] = useState(0);
  const [resolving, setResolving] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showChannelDrawer, setShowChannelDrawer] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    let active = true;
    setResolving(true);
    setError(null);
    setPlayData(null);
    setUrlIndex(0);

    void resolveLiveChannel(channel)
      .then((res) => {
        if (!active) return;
        setPlayData(res);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to resolve channel');
        setResolving(false);
      });

    return () => {
      active = false;
    };
  }, [channel.id, retryTick]);

  const candidateUrls = useMemo(() => {
    if (!playData) return [];
    return [playData.streamUrl, ...playData.fallbackUrls].filter(Boolean);
  }, [playData]);

  const activeUrl = candidateUrls[urlIndex];

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl || !playData) return;

    let destroyed = false;
    setResolving(true);
    setError(null);

    const cleanup = async () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (shakaRef.current) {
        await shakaRef.current.destroy().catch(() => {});
        shakaRef.current = null;
      }
    };

    const advanceFallbackOrError = (reason: string) => {
      if (destroyed) return;
      if (urlIndex + 1 < candidateUrls.length) {
        setUrlIndex((i) => i + 1);
      } else {
        setError(reason);
        setResolving(false);
      }
    };

    void (async () => {
      await cleanup();
      if (destroyed) return;

      const hasClearKey = Boolean(playData.clearKeys && Object.keys(playData.clearKeys).length > 0);
      const useShaka = playData.format === 'dash' || hasClearKey;

      if (useShaka) {
        try {
          const { default: shaka } = await import('shaka-player');
          if (destroyed) return;
          shaka.polyfill.installAll();
          const player = new shaka.Player();
          await player.attach(video);
          shakaRef.current = player;

          if (hasClearKey && playData.clearKeys) {
            player.configure({
              drm: {
                clearKeys: playData.clearKeys,
              },
            });
          }

          player.addEventListener('error', () => {
            advanceFallbackOrError('Broadcast stream unavailable on this edge.');
          });

          await player.load(activeUrl);
          if (!destroyed) {
            setResolving(false);
            await video.play().catch(() => {});
          }
        } catch {
          advanceFallbackOrError('Unable to initialize ClearKey / DASH live feed.');
        }
        return;
      }

      const { default: Hls } = await import('hls.js');
      if (destroyed) return;

      if (Hls.isSupported() && playData.format !== 'mp4') {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: true,
          liveSyncDurationCount: 3,
          manifestLoadingMaxRetry: 2,
          fragLoadingMaxRetry: 3,
        });
        hlsRef.current = hls;
        hls.loadSource(activeUrl);
        hls.attachMedia(video);

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!destroyed) {
            setResolving(false);
            void video.play().catch(() => {});
          }
        });

        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (data.fatal) {
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
            } else {
              advanceFallbackOrError('Live stream connection dropped. Try another channel or retry.');
            }
          }
        });
        return;
      }

      video.src = activeUrl;
      video.oncanplay = () => {
        if (!destroyed) setResolving(false);
      };
      video.onerror = () => advanceFallbackOrError('Direct stream failed to play.');
      void video.play().catch(() => {});
    })();

    return () => {
      destroyed = true;
      void cleanup();
    };
  }, [activeUrl, playData]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  const togglePiP = async () => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    if (document.pictureInPictureElement) await document.exitPictureInPicture().catch(() => {});
    else await v.requestPictureInPicture().catch(() => {});
  };

  return (
    <div ref={containerRef} className="fixed inset-0 z-50 flex flex-col bg-black">
      <video ref={videoRef} playsInline autoPlay className="h-full w-full object-contain" />

      {/* Top Glass Header */}
      <div className="absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 to-transparent px-4 py-4 sm:px-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="glass-pill flex h-10 w-10 items-center justify-center rounded-full text-white"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          {channel.logo && (
            <img src={channel.logo} alt={channel.name} className="h-9 w-9 rounded-lg bg-white/10 object-contain p-1" />
          )}
          <div>
            <h2 className="font-display text-base font-bold text-white sm:text-lg">{channel.name}</h2>
            <div className="flex items-center gap-2 text-xs text-zinc-300">
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-400">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-rose-500" />
                LIVE
              </span>
              <span>{channel.category}</span>
              {candidateUrls.length > 1 && (
                <span className="text-zinc-400">• Edge {urlIndex + 1}/{candidateUrls.length}</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowChannelDrawer((v) => !v)}
            className="glass-pill rounded-xl px-3 py-2 text-xs font-semibold text-white"
          >
            Channels ({allChannels.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setIsMuted((m) => {
                if (videoRef.current) videoRef.current.muted = !m;
                return !m;
              });
            }}
            className="glass-pill flex h-9 w-9 items-center justify-center rounded-xl text-white"
          >
            {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => void togglePiP()}
            className="glass-pill flex h-9 w-9 items-center justify-center rounded-xl text-white"
          >
            <PictureInPicture2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="glass-pill flex h-9 w-9 items-center justify-center rounded-xl text-white"
          >
            {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Loading Indicator */}
      {resolving && !error && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="glass-panel-strong flex items-center gap-3 rounded-2xl px-5 py-3 text-sm font-medium text-white">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>Connecting broadcast edge {urlIndex + 1}...</span>
          </div>
        </div>
      )}

      {/* Error Recovery */}
      {error && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/75 p-6 backdrop-blur-md">
          <div className="glass-panel-strong max-w-md space-y-4 rounded-3xl p-6 text-center">
            <h3 className="font-display text-xl font-bold text-white">Broadcast Unavailable</h3>
            <p className="text-sm text-zinc-300">{error}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => setRetryTick((t) => t + 1)}
                className="accent-btn flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry
              </button>
              <button
                type="button"
                onClick={onClose}
                className="glass-pill rounded-xl px-4 py-2 text-xs font-semibold text-zinc-200"
              >
                Back to Channels
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Channel Switcher Bar */}
      {showChannelDrawer && (
        <div className="glass-panel-strong absolute inset-x-4 bottom-4 z-30 rounded-3xl p-4">
          <div className="mb-2 flex items-center justify-between text-xs font-bold uppercase tracking-wider text-zinc-400">
            <span>Quick Channel Switcher</span>
            <button type="button" onClick={() => setShowChannelDrawer(false)} className="text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="no-scrollbar flex gap-2.5 overflow-x-auto pb-1">
            {allChannels.slice(0, 60).map((ch) => (
              <button
                key={`${ch.id}-${ch.name}`}
                type="button"
                onClick={() => {
                  onSelectChannel(ch);
                  setShowChannelDrawer(false);
                }}
                className={`flex w-36 shrink-0 items-center gap-2 rounded-2xl p-2 text-left transition ${
                  ch.id === channel.id ? 'accent-btn text-white' : 'glass-pill text-zinc-200'
                }`}
              >
                {ch.logo ? (
                  <img src={ch.logo} alt={ch.name} className="h-7 w-7 shrink-0 rounded-lg bg-white/10 object-contain p-0.5" />
                ) : (
                  <Tv className="h-5 w-5 shrink-0" />
                )}
                <span className="truncate text-xs font-semibold">{ch.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export const LiveTvView: React.FC = () => {
  const { favoriteChannelIds, toggleFavoriteChannel } = useApp();
  const [countries, setCountries] = useState<CountryItem[]>([
    { name: 'India Geo-Locked', code: 'IN_GEO', flag: '🇮🇳' },
    { name: 'DLIX TV (Global FAST)', code: 'AF', flag: '🌍' },
  ]);
  const [selectedCountry, setSelectedCountry] = useState<CountryItem>({
    name: 'India Geo-Locked',
    code: 'IN_GEO',
    flag: '🇮🇳',
  });
  const [showCountryModal, setShowCountryModal] = useState(false);
  const [countrySearch, setCountrySearch] = useState('');

  const [channels, setChannels] = useState<UnifiedChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeChannel, setActiveChannel] = useState<UnifiedChannel | null>(null);

  useEffect(() => {
    void fetchLiveCountries().then(setCountries).catch(() => {});
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    setSelectedCategory('All');

    void fetchLiveChannels(selectedCountry.code, reloadTick > 0, ac.signal)
      .then((list) => {
        setChannels(list);
      })
      .catch((err) => {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Unable to fetch channels');
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });

    return () => ac.abort();
  }, [selectedCountry.code, reloadTick]);

  const categories = useMemo(() => {
    const cats = new Set<string>(['All']);
    if (favoriteChannelIds.length > 0) cats.add('Favorites');
    const priority = ['Sony LIV', 'Fancode', 'Cricket Live', 'SunXT', 'Sports', 'News', 'Entertainment', 'Movies'];
    for (const p of priority) {
      if (channels.some((c) => c.category.toLowerCase() === p.toLowerCase())) cats.add(p);
    }
    for (const ch of channels) {
      if (ch.category) cats.add(ch.category);
    }
    return Array.from(cats);
  }, [channels, favoriteChannelIds.length]);

  const filteredChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return channels.filter((ch) => {
      if (selectedCategory === 'Favorites' && !favoriteChannelIds.includes(ch.id)) return false;
      if (
        selectedCategory !== 'All' &&
        selectedCategory !== 'Favorites' &&
        ch.category.toLowerCase() !== selectedCategory.toLowerCase()
      ) {
        return false;
      }
      if (q && !ch.name.toLowerCase().includes(q) && !ch.category.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [channels, favoriteChannelIds, searchQuery, selectedCategory]);

  const filteredCountries = useMemo(() => {
    const q = countrySearch.trim().toLowerCase();
    if (!q) return countries;
    return countries.filter(
      (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q),
    );
  }, [countries, countrySearch]);

  if (activeChannel) {
    return (
      <LiveBroadcastPlayer
        channel={activeChannel}
        allChannels={filteredChannels}
        onSelectChannel={setActiveChannel}
        onClose={() => setActiveChannel(null)}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="accent-btn flex h-11 w-11 items-center justify-center rounded-2xl text-white">
            <Radio className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-2xl font-black text-white">Live TV & Sports</h1>
            <p className="text-xs text-zinc-400">
              {loading ? 'Syncing playlists...' : `${channels.length} channels & live sports feeds`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCountryModal(true)}
            className="glass-pill flex items-center gap-2 rounded-2xl px-4 py-2 text-sm font-semibold text-white"
          >
            <span>{selectedCountry.flag || '🌍'}</span>
            <span>{selectedCountry.name}</span>
          </button>

          <button
            type="button"
            onClick={() => setReloadTick((t) => t + 1)}
            title="Refresh Channels"
            className="glass-pill flex h-10 w-10 items-center justify-center rounded-2xl text-zinc-200 hover:text-white"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Search & Category Pills */}
      <div className="space-y-3">
        <div className="glass-panel flex items-center gap-3 rounded-2xl px-4 py-2.5">
          <Search className="h-4 w-4 text-zinc-400" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search live channels, cricket, football, news..."
            className="w-full bg-transparent text-sm text-white placeholder-zinc-500 focus:outline-none"
          />
          {searchQuery && (
            <button type="button" onClick={() => setSearchQuery('')} className="text-zinc-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
          {categories.map((cat) => {
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`shrink-0 rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                  active ? 'accent-btn text-white' : 'glass-pill text-zinc-300 hover:text-white'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>

      {/* Channels Grid */}
      {loading && channels.length === 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {Array.from({ length: 18 }).map((_, i) => (
            <div key={i} className="skeleton-glass h-32 rounded-2xl" />
          ))}
        </div>
      ) : error && channels.length === 0 ? (
        <div className="glass-panel flex flex-col items-center justify-center rounded-3xl p-14 text-center">
          <p className="text-sm text-zinc-300">{error}</p>
          <button
            type="button"
            onClick={() => setReloadTick((t) => t + 1)}
            className="accent-btn mt-4 flex items-center gap-2 rounded-2xl px-5 py-2 text-sm font-bold text-white"
          >
            <RefreshCw className="h-4 w-4" /> Retry
          </button>
        </div>
      ) : filteredChannels.length === 0 ? (
        <div className="glass-panel rounded-3xl p-14 text-center text-sm text-zinc-400">
          No channels match your filter.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filteredChannels.slice(0, 300).map((ch, idx) => {
            const isFav = favoriteChannelIds.includes(ch.id);
            return (
              <div
                key={`${ch.id}-${ch.name}-${idx}`}
                className="glass-panel group relative flex flex-col items-center justify-between rounded-2xl p-3.5 text-center transition hover:-translate-y-0.5 hover:border-white/25 hover:bg-white/10"
              >
                <button
                  type="button"
                  onClick={() => toggleFavoriteChannel(ch.id)}
                  aria-label="Favorite channel"
                  className="absolute right-2.5 top-2.5 text-zinc-500 transition hover:scale-110 hover:text-rose-400"
                >
                  <Heart className={`h-4 w-4 ${isFav ? 'fill-rose-500 text-rose-500' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => setActiveChannel(ch)}
                  className="flex w-full flex-col items-center"
                >
                  <div className="relative flex h-16 w-24 items-center justify-center rounded-xl bg-white/[0.06] p-2">
                    {ch.logo ? (
                      <img
                        src={ch.logo}
                        alt={ch.name}
                        loading="lazy"
                        className="max-h-full max-w-full object-contain"
                      />
                    ) : (
                      <Tv className="h-7 w-7 text-zinc-500" />
                    )}
                    <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/50 opacity-0 transition group-hover:opacity-100">
                      <Play className="h-6 w-6 fill-white text-white" />
                    </div>
                  </div>
                  <div className="mt-2.5 w-full truncate text-xs font-bold text-white">{ch.name}</div>
                  <div className="mt-0.5 w-full truncate text-[10px] font-medium text-zinc-400">
                    {ch.category}
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Country Picker Modal */}
      {showCountryModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
          onClick={() => setShowCountryModal(false)}
        >
          <div
            className="glass-panel-strong w-full max-w-md space-y-4 rounded-3xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-display text-lg font-bold text-white">
                <Globe className="h-5 w-5" style={{ color: 'var(--accent-secondary)' }} />
                <span>Select Region / Pack</span>
              </div>
              <button type="button" onClick={() => setShowCountryModal(false)} className="text-zinc-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>

            <input
              value={countrySearch}
              onChange={(e) => setCountrySearch(e.target.value)}
              placeholder="Search country..."
              className="glass-pill w-full rounded-xl px-3.5 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none"
            />

            <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
              {filteredCountries.map((c) => (
                <button
                  key={c.code}
                  type="button"
                  onClick={() => {
                    setSelectedCountry(c);
                    setShowCountryModal(false);
                  }}
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition ${
                    c.code === selectedCountry.code ? 'accent-btn font-bold text-white' : 'hover:bg-white/10 text-zinc-200'
                  }`}
                >
                  <span className="text-lg">{c.flag || '🏳️'}</span>
                  <span className="flex-1 truncate">{c.name}</span>
                  <span className="text-xs opacity-60">{c.code}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
