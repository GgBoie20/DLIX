import React, { useEffect, useMemo, useState } from 'react';
import {
  Bookmark,
  Check,
  Clock,
  Globe,
  Loader2,
  Play,
  RotateCcw,
  Star,
  User,
  X,
} from 'lucide-react';
import type { EpisodeInfo, MovieSubject } from '@shared/types';
import { safeHexColor } from '@shared/image';
import { fetchTitleDetail } from '../lib/api';
import { useApp } from '../context/AppContext';
import { MovieCard } from './MovieCard';

export const DetailModal: React.FC = () => {
  const {
    selectedSubject,
    setSelectedSubject,
    settings,
    startPlayback,
    isInWatchlist,
    toggleWatchlist,
    getSavedPositionSec,
  } = useApp();

  const [detail, setDetail] = useState<MovieSubject | null>(null);
  const [recommendations, setRecommendations] = useState<MovieSubject[]>([]);
  const [loading, setLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedSeason, setSelectedSeason] = useState(1);
  const [selectedResourceId, setSelectedResourceId] = useState<string | undefined>(undefined);
  const [episodeFilter, setEpisodeFilter] = useState('');

  useEffect(() => {
    if (!selectedSubject) {
      setDetail(null);
      setRecommendations([]);
      setDetailError(null);
      return;
    }

    const ac = new AbortController();
    setDetail(selectedSubject);
    setRecommendations([]);
    setDetailError(null);
    setSelectedSeason(1);
    setSelectedResourceId(selectedSubject.resourceDetectors[0]?.resourceId);
    setEpisodeFilter('');
    setLoading(true);

    void (async () => {
      try {
        const res = await fetchTitleDetail(
          selectedSubject.id,
          settings.activeProvider,
          settings.regionIso,
          selectedSubject.name,
          ac.signal,
        );
        if (ac.signal.aborted) return;
        if (res.detail) {
          setDetail(res.detail);
          const firstSeason = res.detail.seasonList[0]?.season ?? 1;
          setSelectedSeason(firstSeason);
          setSelectedResourceId((curr) => curr ?? res.detail?.resourceDetectors[0]?.resourceId);
        }
        setRecommendations(res.recommendations);
      } catch (err) {
        if (ac.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return;
        }
        const rawMsg = err instanceof Error ? err.message : 'Unable to load episodes and sources';
        const isStaticPagesWithoutApi =
          !import.meta.env.VITE_API_BASE &&
          typeof window !== 'undefined' &&
          window.location.hostname.endsWith('github.io');
        if (isStaticPagesWithoutApi) {
          setDetailError(
            'Backend API URL (VITE_API_BASE) is not configured for GitHub Pages. Set VITE_API_BASE in GitHub Actions Variables to your live backend server, or run DLIX locally with "npm start".',
          );
        } else if (/failed to fetch|networkerror|load failed|timed out|abort/i.test(rawMsg)) {
          setDetailError(
            `${rawMsg}. Check that the DLIX backend server is running (Render free tier can take ~30-50s to wake up) and tap Retry.`,
          );
        } else {
          setDetailError(rawMsg);
        }
      } finally {
        if (!ac.signal.aborted) {
          setLoading(false);
        }
      }
    })();

    return () => ac.abort();
  }, [selectedSubject, settings.activeProvider, settings.regionIso, reloadToken]);

  useEffect(() => {
    if (!selectedSubject) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedSubject(null);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [selectedSubject, setSelectedSubject]);

  const activeData = detail ?? selectedSubject;
  const activeSeasonInfo = useMemo(() => {
    if (!activeData?.seasonList.length) return null;
    return activeData.seasonList.find((s) => s.season === selectedSeason) ?? activeData.seasonList[0];
  }, [activeData, selectedSeason]);

  const filteredEpisodes = useMemo(() => {
    const eps = activeSeasonInfo?.episodeList ?? [];
    if (!episodeFilter.trim()) return eps;
    const q = episodeFilter.trim().toLowerCase();
    return eps.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        `ep ${e.episode}`.includes(q) ||
        String(e.episode) === q,
    );
  }, [activeSeasonInfo, episodeFilter]);

  if (!activeData) return null;

  const inWatchlist = isInWatchlist(activeData.id);
  const ambientColor = safeHexColor(activeData.averageHue, '#e50914');
  const savedMovieSec = !activeData.isTvShow ? getSavedPositionSec(activeData.id, 1, 1) : 0;

  const playEpisode = (ep: EpisodeInfo) => {
    void startPlayback({
      subject: activeData,
      season: selectedSeason,
      episode: ep.episode,
      episodeTitle: ep.title,
      resourceId: selectedResourceId,
      resumeIfSaved: true,
    });
  };

  return (
    <div
      className="fixed inset-0 z-40 overflow-y-auto bg-black/75 p-0 backdrop-blur-xl sm:p-5 md:p-8"
      onClick={() => setSelectedSubject(null)}
    >
      <div
        className="glass-panel-strong relative mx-auto min-h-screen w-full max-w-5xl overflow-hidden sm:min-h-0 sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Backdrop Hero */}
        <div className="relative h-72 w-full overflow-hidden sm:h-96">
          <div
            className="pointer-events-none absolute -inset-10 opacity-45 blur-3xl"
            style={{ background: `radial-gradient(circle at 60% 30%, ${ambientColor}, transparent 70%)` }}
          />
          <img
            src={activeData.backdrop || activeData.poster}
            alt={activeData.name}
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0b0d15] via-[#0b0d15]/55 to-black/30" />

          <button
            type="button"
            onClick={() => setSelectedSubject(null)}
            aria-label="Close details"
            className="glass-pill absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Main Body */}
        <div className="relative -mt-28 space-y-8 px-5 pb-12 sm:-mt-32 sm:px-8">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-end">
            <img
              src={activeData.poster}
              alt={activeData.name}
              className="hidden h-56 w-38 shrink-0 rounded-2xl border border-white/15 object-cover shadow-2xl sm:block"
            />
            <div className="min-w-0 flex-1 space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                {activeData.rating && (
                  <span className="glass-pill flex items-center gap-1 rounded-full px-2.5 py-1 text-amber-400">
                    <Star className="h-3.5 w-3.5 fill-amber-400" />
                    {activeData.rating}
                  </span>
                )}
                {activeData.year && (
                  <span className="glass-pill rounded-full px-2.5 py-1 text-zinc-200">{activeData.year}</span>
                )}
                {activeData.duration && (
                  <span className="glass-pill flex items-center gap-1 rounded-full px-2.5 py-1 text-zinc-300">
                    <Clock className="h-3 w-3" />
                    {activeData.duration}
                  </span>
                )}
                <span className="glass-pill rounded-full px-2.5 py-1 text-zinc-200">
                  {activeData.isTvShow ? `${activeData.totalSeasons} Season${activeData.totalSeasons > 1 ? 's' : ''}` : 'Feature Film'}
                </span>
              </div>

              <h1 className="font-display text-2xl font-black tracking-tight text-white sm:text-4xl">
                {activeData.name}
              </h1>

              {activeData.genres.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {activeData.genres.map((g) => (
                    <span
                      key={g}
                      className="rounded-lg border border-white/10 bg-white/[0.06] px-2.5 py-0.5 text-xs text-zinc-300"
                    >
                      {g}
                    </span>
                  ))}
                </div>
              )}

              {/* Audio / Dub Selector */}
              {activeData.resourceDetectors.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="flex items-center gap-1 text-xs font-semibold text-zinc-400">
                    <Globe className="h-3.5 w-3.5" /> Audio / Source:
                  </span>
                  {activeData.resourceDetectors.map((det) => {
                    const active = selectedResourceId === det.resourceId;
                    return (
                      <button
                        key={det.resourceId}
                        type="button"
                        onClick={() => setSelectedResourceId(det.resourceId)}
                        className={`rounded-xl px-3 py-1 text-xs font-semibold transition ${
                          active
                            ? 'bg-white text-black shadow'
                            : 'glass-pill text-zinc-300 hover:text-white'
                        }`}
                      >
                        {det.name}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                {!activeData.isTvShow ? (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        void startPlayback({
                          subject: activeData,
                          resourceId: selectedResourceId,
                          resumeIfSaved: true,
                        })
                      }
                      className="accent-btn flex items-center gap-2 rounded-2xl px-6 py-3 text-sm font-bold text-white"
                    >
                      <Play className="h-4 w-4 fill-white" />
                      <span>
                        {savedMovieSec > 10
                          ? `Resume (${Math.floor(savedMovieSec / 60)}m)`
                          : 'Stream HD Now'}
                      </span>
                    </button>
                    {savedMovieSec > 10 && (
                      <button
                        type="button"
                        onClick={() =>
                          void startPlayback({
                            subject: activeData,
                            resourceId: selectedResourceId,
                            resumeIfSaved: false,
                          })
                        }
                        className="glass-pill flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold text-zinc-200"
                      >
                        <RotateCcw className="h-4 w-4" />
                        <span>Start Over</span>
                      </button>
                    )}
                  </>
                ) : (
                  activeSeasonInfo?.episodeList[0] && (
                    <button
                      type="button"
                      onClick={() => playEpisode(activeSeasonInfo.episodeList[0])}
                      className="accent-btn flex items-center gap-2 rounded-2xl px-6 py-3 text-sm font-bold text-white"
                    >
                      <Play className="h-4 w-4 fill-white" />
                      <span>Play S{selectedSeason} E{activeSeasonInfo.episodeList[0].episode}</span>
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={() => toggleWatchlist(activeData)}
                  className="glass-pill flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-semibold text-white"
                >
                  {inWatchlist ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-400" />
                      <span>In Watchlist</span>
                    </>
                  ) : (
                    <>
                      <Bookmark className="h-4 w-4" />
                      <span>Add to Watchlist</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Synopsis */}
          {activeData.description && (
            <p className="max-w-3xl text-sm leading-relaxed text-zinc-300 sm:text-base">
              {activeData.description}
            </p>
          )}

          {/* Episodes & Seasons */}
          {activeData.isTvShow && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-lg font-bold text-white mr-2">Episodes</h2>
                  {activeData.seasonList.map((s) => {
                    const active = s.season === selectedSeason;
                    return (
                      <button
                        key={s.season}
                        type="button"
                        onClick={() => setSelectedSeason(s.season)}
                        className={`rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                          active
                            ? 'accent-btn text-white'
                            : 'glass-pill text-zinc-300 hover:text-white'
                        }`}
                      >
                        Season {s.season}
                      </button>
                    );
                  })}
                </div>

                {(activeSeasonInfo?.episodeList.length ?? 0) > 6 && (
                  <input
                    value={episodeFilter}
                    onChange={(e) => setEpisodeFilter(e.target.value)}
                    placeholder="Filter episode..."
                    className="glass-pill w-44 rounded-xl px-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:ring-1 focus:ring-white/30"
                  />
                )}
              </div>

              {loading && (activeSeasonInfo?.episodeList.length ?? 0) === 0 ? (
                <div className="flex items-center gap-2 py-8 text-sm text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading episodes &amp; sources...</span>
                </div>
              ) : detailError ? (
                <div className="glass-panel rounded-2xl border border-rose-500/30 bg-rose-950/20 p-6 text-center text-sm text-rose-200">
                  <p className="font-semibold text-white">Couldn&apos;t load episodes or sources</p>
                  <p className="mt-1.5 text-xs text-rose-200/85">{detailError}</p>
                  <button
                    type="button"
                    onClick={() => setReloadToken((n) => n + 1)}
                    className="accent-btn mt-4 rounded-xl px-4 py-2 text-xs font-bold text-white"
                  >
                    Retry
                  </button>
                </div>
              ) : filteredEpisodes.length === 0 ? (
                <div className="glass-panel rounded-2xl p-6 text-center text-sm text-zinc-400">
                  <p>No episodes found for this season yet.</p>
                  <button
                    type="button"
                    onClick={() => setReloadToken((n) => n + 1)}
                    className="glass-pill mt-3 rounded-xl px-4 py-1.5 text-xs font-semibold text-zinc-200 hover:text-white"
                  >
                    Retry Fetch
                  </button>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {filteredEpisodes.map((ep) => {
                    const savedSec = getSavedPositionSec(activeData.id, selectedSeason, ep.episode);
                    return (
                      <button
                        key={`${selectedSeason}-${ep.episode}`}
                        type="button"
                        onClick={() => playEpisode(ep)}
                        className="glass-panel group flex items-center gap-3.5 rounded-2xl p-2.5 text-left transition hover:border-white/25 hover:bg-white/10"
                      >
                        <div className="relative h-16 w-28 shrink-0 overflow-hidden rounded-xl bg-zinc-900">
                          <img
                            src={ep.stillPath || activeData.backdrop || activeData.poster}
                            alt={ep.title}
                            loading="lazy"
                            className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                          />
                          <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition group-hover:opacity-100">
                            <Play className="h-6 w-6 fill-white text-white" />
                          </div>
                          {savedSec > 5 && (
                            <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1.5 py-0.5 text-[10px] font-bold text-amber-400">
                              {Math.floor(savedSec / 60)}m
                            </span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold uppercase tracking-wider text-amber-400">
                            Episode {ep.episode}
                          </div>
                          <div className="mt-0.5 truncate text-sm font-semibold text-white">
                            {ep.title}
                          </div>
                          <div className="mt-0.5 text-xs text-zinc-400">{ep.duration}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Cast / Characters */}
          {activeData.cast.length > 0 && (
            <section className="space-y-3">
              <h2 className="font-display text-lg font-bold text-white">Cast & Characters</h2>
              <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-1">
                {activeData.cast.map((person) => (
                  <div
                    key={`${person.name}-${person.role}`}
                    className="glass-panel flex w-28 shrink-0 flex-col items-center rounded-2xl p-3 text-center"
                  >
                    {person.avatar ? (
                      <img
                        src={person.avatar}
                        alt={person.name}
                        loading="lazy"
                        className="h-14 w-14 rounded-full object-cover ring-1 ring-white/20"
                      />
                    ) : (
                      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white/10 text-zinc-400">
                        <User className="h-6 w-6" />
                      </div>
                    )}
                    <div className="mt-2 w-full truncate text-xs font-semibold text-white">
                      {person.name}
                    </div>
                    <div className="w-full truncate text-[10px] text-zinc-400">{person.role}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* More Like This */}
          {recommendations.length > 0 && (
            <section className="space-y-3">
              <h2 className="font-display text-lg font-bold text-white">More Like This</h2>
              <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-2">
                {recommendations.map((rec) => (
                  <MovieCard
                    key={rec.id}
                    movie={rec}
                    onClick={() => setSelectedSubject(rec)}
                    className="w-32 shrink-0 sm:w-36"
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
