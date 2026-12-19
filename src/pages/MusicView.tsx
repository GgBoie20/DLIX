import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Disc3,
  Heart,
  ListMusic,
  Loader2,
  Music,
  Play,
  Search,
  X,
} from 'lucide-react';
import type {
  MusicBrowseItem,
  MusicHomeSection,
  MusicPlaylist,
  MusicSource,
  MusicTrack,
} from '@shared/types';
import { fetchMusicHome, fetchMusicPlaylist, searchMusicApi } from '../lib/api';
import { useApp } from '../context/AppContext';
import { assetUrl } from '../lib/assets';

const MUSIC_SOURCES: Array<{ id: MusicSource; name: string; icon: string }> = [
  { id: 'ytmusic', name: 'YT Music', icon: assetUrl('assets/icons/ic_provider_music.webp') },
  { id: 'jiosaavn', name: 'JioSaavn', icon: assetUrl('assets/icons/ic_music_jiosaavn.jpg') },
  { id: 'gaana', name: 'Gaana', icon: assetUrl('assets/icons/ic_music_gaana.webp') },
  { id: 'karamoe', name: 'Karaoke Mugen', icon: assetUrl('assets/icons/ic_music_karamoe.png') },
];

export const MusicView: React.FC = () => {
  const {
    settings,
    updateSettings,
    playMusicTrack,
    musicTrack,
    musicIsPlaying,
    likedTracks,
    toggleLikeMusicTrack,
  } = useApp();

  const [sections, setSections] = useState<MusicHomeSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MusicBrowseItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [activePlaylist, setActivePlaylist] = useState<MusicPlaylist | null>(null);
  const [loadingPlaylist, setLoadingPlaylist] = useState(false);
  const [showLikedOnly, setShowLikedOnly] = useState(false);

  const source = settings.musicSource;

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setActivePlaylist(null);
    void fetchMusicHome(source, ac.signal)
      .then(setSections)
      .catch(() => setSections([]))
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [source]);

  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    const ac = new AbortController();
    setSearching(true);
    const t = window.setTimeout(async () => {
      try {
        const res = await searchMusicApi(source, searchQuery.trim(), ac.signal);
        setSearchResults(res);
      } catch {
        // ignore
      } finally {
        setSearching(false);
      }
    }, 320);

    return () => {
      window.clearTimeout(t);
      ac.abort();
    };
  }, [searchQuery, source]);

  const openPlaylist = async (pl: MusicPlaylist) => {
    setLoadingPlaylist(true);
    setActivePlaylist(pl);
    try {
      const full = await fetchMusicPlaylist(pl.source, pl.id, pl.isAlbum);
      if (full) setActivePlaylist(full);
    } finally {
      setLoadingPlaylist(false);
    }
  };

  const renderTrackRow = (track: MusicTrack, queue: MusicTrack[]) => {
    const isCurr = musicTrack?.id === track.id && musicTrack?.source === track.source;
    const liked = likedTracks.some((t) => t.id === track.id && t.source === track.source);
    return (
      <div
        key={`${track.source}-${track.id}`}
        className={`glass-panel group flex items-center gap-3 rounded-2xl p-2.5 transition hover:border-white/25 hover:bg-white/10 ${
          isCurr ? 'ring-1 ring-white/30 bg-white/15' : ''
        }`}
      >
        <button
          type="button"
          onClick={() => void playMusicTrack(track, queue)}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-zinc-900">
            {track.artworkUrl ? (
              <img src={track.artworkUrl} alt={track.title} className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-zinc-500">
                <Disc3 className="h-6 w-6" />
              </div>
            )}
            <div
              className={`absolute inset-0 flex items-center justify-center bg-black/50 transition ${
                isCurr && musicIsPlaying ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              <Play className="h-5 w-5 fill-white text-white" />
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-white">{track.title}</div>
            <div className="truncate text-xs text-zinc-400">
              {track.artist}
              {track.album ? ` • ${track.album}` : ''}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => toggleLikeMusicTrack(track)}
          className="p-2 text-zinc-400 transition hover:text-rose-400"
          aria-label="Like song"
        >
          <Heart className={`h-4 w-4 ${liked ? 'fill-rose-500 text-rose-500' : ''}`} />
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-6 pb-20">
      {/* Header & Source Selector */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="accent-btn flex h-11 w-11 items-center justify-center rounded-2xl text-white">
            <Music className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-2xl font-black text-white">DLIX Music</h1>
            <p className="text-xs text-zinc-400">Multi-source streaming with live synced lyrics</p>
          </div>
        </div>

        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
          {MUSIC_SOURCES.map((src) => {
            const active = source === src.id && !showLikedOnly;
            return (
              <button
                key={src.id}
                type="button"
                onClick={() => {
                  setShowLikedOnly(false);
                  updateSettings({ musicSource: src.id });
                }}
                className={`flex shrink-0 items-center gap-2 rounded-2xl px-3 py-2 text-xs font-bold transition ${
                  active ? 'accent-btn text-white' : 'glass-pill text-zinc-300'
                }`}
              >
                <img src={src.icon} alt={src.name} className="h-5 w-5 rounded-md object-cover" />
                <span>{src.name}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setShowLikedOnly((v) => !v)}
            className={`flex shrink-0 items-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-bold transition ${
              showLikedOnly ? 'accent-btn text-white' : 'glass-pill text-zinc-300'
            }`}
          >
            <Heart className="h-4 w-4" />
            <span>Liked ({likedTracks.length})</span>
          </button>
        </div>
      </div>

      {/* Music Search */}
      <div className="glass-panel flex items-center gap-3 rounded-2xl px-4 py-2.5">
        <Search className="h-4 w-4 text-zinc-400" />
        <input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={`Search songs, artists, albums on ${source}...`}
          className="w-full bg-transparent text-sm text-white placeholder-zinc-500 focus:outline-none"
        />
        {searchQuery && (
          <button type="button" onClick={() => setSearchQuery('')} className="text-zinc-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Playlist View */}
      {activePlaylist ? (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => setActivePlaylist(null)}
            className="glass-pill flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white"
          >
            <ArrowLeft className="h-4 w-4" /> Back
          </button>

          <div className="glass-panel flex flex-col gap-5 rounded-3xl p-5 sm:flex-row sm:items-center">
            <img
              src={activePlaylist.artworkUrl || assetUrl('assets/dlix-logo.svg')}
              alt={activePlaylist.title}
              className="h-32 w-32 rounded-2xl object-cover shadow-xl"
            />
            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-widest text-zinc-400">
                {activePlaylist.isAlbum ? 'Album' : 'Playlist'}
              </div>
              <h2 className="font-display text-2xl font-black text-white">{activePlaylist.title}</h2>
              <p className="text-sm text-zinc-400">{activePlaylist.subtitle}</p>
              {activePlaylist.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => void playMusicTrack(activePlaylist.tracks[0], activePlaylist.tracks)}
                  className="accent-btn inline-flex items-center gap-2 rounded-2xl px-5 py-2 text-xs font-bold text-white"
                >
                  <Play className="h-4 w-4 fill-white" /> Play All
                </button>
              )}
            </div>
          </div>

          {loadingPlaylist ? (
            <div className="flex justify-center py-14">
              <Loader2 className="h-7 w-7 animate-spin text-zinc-400" />
            </div>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2">
              {activePlaylist.tracks.map((tr) => renderTrackRow(tr, activePlaylist.tracks))}
            </div>
          )}
        </div>
      ) : showLikedOnly ? (
        <div className="space-y-3">
          <h2 className="font-display text-lg font-bold text-white">Liked Songs</h2>
          {likedTracks.length === 0 ? (
            <div className="glass-panel rounded-3xl p-12 text-center text-sm text-zinc-400">
              Tap the heart icon on any track to save it here.
            </div>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2">
              {likedTracks.map((tr) => renderTrackRow(tr, likedTracks))}
            </div>
          )}
        </div>
      ) : searchQuery.trim() ? (
        searching ? (
          <div className="flex justify-center py-16">
            <Loader2 className="h-7 w-7 animate-spin text-zinc-400" />
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {searchResults.map((item, idx) =>
              item.kind === 'track' && item.track ? (
                renderTrackRow(
                  item.track,
                  searchResults.map((x) => x.track).filter((x): x is MusicTrack => Boolean(x)),
                )
              ) : item.playlist ? (
                <button
                  key={`${item.playlist.id}-${idx}`}
                  type="button"
                  onClick={() => void openPlaylist(item.playlist!)}
                  className="glass-panel flex items-center gap-3 rounded-2xl p-2.5 text-left hover:bg-white/10"
                >
                  <img
                    src={item.playlist.artworkUrl || assetUrl('assets/dlix-logo.svg')}
                    alt={item.playlist.title}
                    className="h-12 w-12 rounded-xl object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-white">{item.playlist.title}</div>
                    <div className="truncate text-xs text-zinc-400">Playlist • {item.playlist.subtitle}</div>
                  </div>
                  <ListMusic className="h-4 w-4 text-zinc-400" />
                </button>
              ) : null,
            )}
          </div>
        )
      ) : loading ? (
        <div className="flex justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-zinc-400" />
        </div>
      ) : (
        <div className="space-y-8">
          {sections.map((sec) => {
            const tracksInSec = sec.items.map((i) => i.track).filter((t): t is MusicTrack => Boolean(t));
            return (
              <section key={sec.title} className="space-y-3">
                <h2 className="font-display text-lg font-bold text-white">{sec.title}</h2>
                <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-2">
                  {sec.items.map((item, idx) => {
                    if (item.kind === 'track' && item.track) {
                      const tr = item.track;
                      return (
                        <button
                          key={`${tr.id}-${idx}`}
                          type="button"
                          onClick={() => void playMusicTrack(tr, tracksInSec)}
                          className="glass-panel group w-40 shrink-0 rounded-2xl p-2.5 text-left transition hover:-translate-y-0.5 hover:border-white/25"
                        >
                          <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-zinc-900">
                            {tr.artworkUrl ? (
                              <img src={tr.artworkUrl} alt={tr.title} className="h-full w-full object-cover" />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-zinc-500">
                                <Disc3 className="h-10 w-10" />
                              </div>
                            )}
                            <div className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition group-hover:opacity-100">
                              <Play className="h-7 w-7 fill-white text-white" />
                            </div>
                          </div>
                          <div className="mt-2 truncate text-xs font-bold text-white">{tr.title}</div>
                          <div className="truncate text-[11px] text-zinc-400">{tr.artist}</div>
                        </button>
                      );
                    }
                    if (item.playlist) {
                      const pl = item.playlist;
                      return (
                        <button
                          key={`${pl.id}-${idx}`}
                          type="button"
                          onClick={() => void openPlaylist(pl)}
                          className="glass-panel group w-40 shrink-0 rounded-2xl p-2.5 text-left transition hover:-translate-y-0.5 hover:border-white/25"
                        >
                          <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-zinc-900">
                            <img
                              src={pl.artworkUrl || assetUrl('assets/dlix-logo.svg')}
                              alt={pl.title}
                              className="h-full w-full object-cover"
                            />
                          </div>
                          <div className="mt-2 truncate text-xs font-bold text-white">{pl.title}</div>
                          <div className="truncate text-[11px] text-zinc-400">{pl.subtitle || 'Playlist'}</div>
                        </button>
                      );
                    }
                    return null;
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
