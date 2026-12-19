import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Loader2, Play, RefreshCw, WifiOff, X } from 'lucide-react';
import type { CategorySection, HomeFeedResponse, MovieSubject, RankingCategory } from '@shared/types';
import { fetchCatalogPage, fetchHomeFeed, fetchOttPlatforms } from '../lib/api';
import { ALL_CATEGORY_TABS, useApp } from '../context/AppContext';
import { HeroCarousel } from '../components/HeroCarousel';
import { HorizontalShelf, MovieCard } from '../components/MovieCard';
import { OttPlatformStrip } from '../components/OttPlatformStrip';
import { OttHubView } from './OttHubView';

const HomeSkeleton: React.FC = () => (
  <div className="space-y-8">
    <div className="skeleton-glass h-[420px] w-full rounded-3xl sm:h-[500px]" />
    <div className="flex gap-3 overflow-hidden">
      {Array.from({ length: 7 }).map((_, i) => (
        <div key={i} className="skeleton-glass h-14 w-36 shrink-0 rounded-2xl" />
      ))}
    </div>
    {Array.from({ length: 2 }).map((_, r) => (
      <div key={r} className="space-y-3">
        <div className="skeleton-glass h-6 w-48 rounded-lg" />
        <div className="flex gap-4 overflow-hidden">
          {Array.from({ length: 8 }).map((__, c) => (
            <div key={c} className="w-[155px] shrink-0 space-y-2">
              <div className="skeleton-glass aspect-[2/3] w-full rounded-2xl" />
              <div className="skeleton-glass h-4 w-3/4 rounded" />
            </div>
          ))}
        </div>
      </div>
    ))}
  </div>
);

const CatalogSectionView: React.FC<{
  section: CategorySection;
  onBack: () => void;
}> = ({ section, onBack }) => {
  const { settings } = useApp();
  const [items, setItems] = useState<MovieSubject[]>(section.items);
  const [categories, setCategories] = useState<RankingCategory[]>([]);
  const [selectedCat, setSelectedCat] = useState<string | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setPage(1);
    void fetchCatalogPage({
      provider: settings.activeProvider,
      deepLink: section.deepLink,
      rankingListId: section.rankingListId,
      categoryType: selectedCat,
      page: 1,
      region: settings.regionIso,
    })
      .then((res) => {
        if (!active) return;
        if (res.items.length > 0) setItems(res.items);
        if (res.categories.length > 0) setCategories(res.categories);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [section, settings.activeProvider, settings.regionIso, selectedCat]);

  const loadMore = async () => {
    const nextPage = page + 1;
    setLoadingMore(true);
    try {
      const res = await fetchCatalogPage({
        provider: settings.activeProvider,
        deepLink: section.deepLink,
        rankingListId: section.rankingListId,
        categoryType: selectedCat,
        page: nextPage,
        region: settings.regionIso,
      });
      if (res.items.length > 0) {
        setItems((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
        });
        setPage(nextPage);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="glass-pill flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        <h1 className="font-display text-2xl font-extrabold text-white">{section.title}</h1>
      </div>

      {categories.length > 0 && (
        <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
          {categories.map((cat) => (
            <button
              key={cat.type}
              type="button"
              onClick={() => setSelectedCat(cat.type)}
              className={`shrink-0 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
                selectedCat === cat.type ? 'accent-btn text-white' : 'glass-pill text-zinc-300'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="flex justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-zinc-400" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {items.map((item) => (
              <MovieCard key={item.id} movie={item} />
            ))}
          </div>
          <div className="flex justify-center pt-4">
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadMore()}
              className="glass-pill flex items-center gap-2 rounded-2xl px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {loadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{loadingMore ? 'Loading...' : 'Load More Titles'}</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
};

export const HomeView: React.FC = () => {
  const {
    settings,
    activeCategoryId,
    setActiveCategoryId,
    selectedOtt,
    setSelectedOtt,
    activeCatalogSection,
    setActiveCatalogSection,
    history,
    removeHistoryItem,
    startPlayback,
  } = useApp();

  const [feed, setFeed] = useState<HomeFeedResponse | null>(null);
  const [ottPlatforms, setOttPlatforms] = useState<Awaited<ReturnType<typeof fetchOttPlatforms>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const visibleTabs = useMemo(() => {
    const map = new Map(ALL_CATEGORY_TABS.map((t) => [t.id, t]));
    const configured = settings.categoryIds.map((id) => map.get(id)).filter(Boolean);
    return configured.length ? (configured as typeof ALL_CATEGORY_TABS) : ALL_CATEGORY_TABS.slice(0, 5);
  }, [settings.categoryIds]);

  useEffect(() => {
    if (settings.activeProvider === 'moviebox' || settings.activeProvider === 'castle') {
      void fetchOttPlatforms(settings.activeProvider).then(setOttPlatforms).catch(() => {});
    } else {
      setOttPlatforms([]);
    }
  }, [settings.activeProvider]);

  useEffect(() => {
    if (settings.activeProvider === 'music') return;
    const ac = new AbortController();
    setLoading(true);
    setError(null);

    void fetchHomeFeed(
      settings.activeProvider,
      activeCategoryId,
      settings.regionIso,
      ac.signal,
      reloadTick > 0,
    )
      .then((res) => {
        setFeed(res);
      })
      .catch((err) => {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Unable to load catalog');
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });

    return () => ac.abort();
  }, [settings.activeProvider, activeCategoryId, settings.regionIso, reloadTick]);

  if (selectedOtt) {
    return <OttHubView platform={selectedOtt} onBack={() => setSelectedOtt(null)} />;
  }

  if (activeCatalogSection) {
    return (
      <CatalogSectionView
        section={activeCatalogSection}
        onBack={() => setActiveCatalogSection(null)}
      />
    );
  }

  const sections = feed?.sections ?? [];
  const bannerSection = sections.find(
    (s) => s.type.includes('BANNER') || s.type.includes('SPOTLIGHT'),
  );
  const heroItems = bannerSection?.items.length
    ? bannerSection.items
    : (feed?.items ?? []).slice(0, 6);
  const shelfSections = sections.filter((s) => s !== bannerSection && s.items.length > 0);

  return (
    <div className="space-y-8">
      {/* Category Pills */}
      <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
        {visibleTabs.map((tab) => {
          const active = activeCategoryId === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveCategoryId(tab.id)}
              className={`shrink-0 rounded-2xl px-4 py-2 text-xs font-bold tracking-wide transition sm:text-sm ${
                active ? 'accent-btn text-white' : 'glass-pill text-zinc-300 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {loading && !feed ? (
        <HomeSkeleton />
      ) : error && !feed ? (
        <div className="glass-panel flex flex-col items-center justify-center rounded-3xl px-6 py-20 text-center">
          <WifiOff className="h-12 w-12 text-zinc-500" />
          <h2 className="mt-4 font-display text-xl font-bold text-white">Unable to Load Feed</h2>
          <p className="mt-1 max-w-md text-sm text-zinc-400">{error}</p>
          <button
            type="button"
            onClick={() => setReloadTick((n) => n + 1)}
            className="accent-btn mt-5 flex items-center gap-2 rounded-2xl px-5 py-2.5 text-sm font-bold text-white"
          >
            <RefreshCw className="h-4 w-4" />
            Retry
          </button>
        </div>
      ) : (
        <>
          <HeroCarousel items={heroItems} />

          {/* Continue Watching Shelf */}
          {history.length > 0 && activeCategoryId === 0 && (
            <section className="space-y-3">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                Continue Watching
              </h2>
              <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-2">
                {history.slice(0, 12).map((h) => {
                  const pct = h.durationMs > 0 ? Math.min(100, (h.positionMs / h.durationMs) * 100) : 0;
                  return (
                    <div
                      key={h.subjectId}
                      className="glass-panel group relative w-64 shrink-0 overflow-hidden rounded-2xl p-2.5 transition hover:border-white/25"
                    >
                      <button
                        type="button"
                        onClick={() => removeHistoryItem(h.subjectId)}
                        aria-label="Remove from continue watching"
                        className="absolute right-3 top-3 z-10 hidden rounded-full bg-black/70 p-1 text-zinc-300 hover:text-white group-hover:block"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void startPlayback({
                            subject: {
                              id: h.subjectId,
                              name: h.name,
                              poster: h.poster,
                              description: '',
                              rating: null,
                              year: null,
                              genres: [],
                              isTvShow: h.isTvShow,
                              totalSeasons: 1,
                              duration: null,
                              cast: [],
                              dubs: [],
                              seasonList: [],
                              resourceDetectors: [],
                              provider: h.provider,
                            },
                            season: h.season,
                            episode: h.episode,
                            episodeTitle: h.episodeTitle,
                            resumeIfSaved: true,
                          })
                        }
                        className="flex w-full items-center gap-3 text-left"
                      >
                        <div className="relative h-16 w-12 shrink-0 overflow-hidden rounded-xl">
                          <img src={h.poster} alt={h.name} className="h-full w-full object-cover" />
                          <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                            <Play className="h-4 w-4 fill-white text-white" />
                          </div>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-semibold text-white">{h.name}</div>
                          <div className="mt-0.5 truncate text-xs text-zinc-400">
                            {h.isTvShow ? `S${h.season} E${h.episode}` : 'Resume'} • {Math.floor(h.positionMs / 60000)}m
                          </div>
                          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full rounded-full"
                              style={{ width: `${Math.max(5, pct)}%`, backgroundColor: 'var(--accent-primary)' }}
                            />
                          </div>
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {ottPlatforms.length > 0 && activeCategoryId === 0 && (
            <OttPlatformStrip platforms={ottPlatforms} onSelect={setSelectedOtt} />
          )}

          {shelfSections.length > 1 ? (
            <div className="space-y-9">
              {shelfSections.map((sec) => (
                <HorizontalShelf
                  key={sec.title}
                  title={sec.title}
                  items={sec.items}
                  onViewAll={
                    sec.deepLink || sec.rankingListId
                      ? () => setActiveCatalogSection(sec)
                      : undefined
                  }
                />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {(shelfSections[0]?.items ?? feed?.items ?? []).map((item) => (
                <MovieCard key={item.id} movie={item} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};
