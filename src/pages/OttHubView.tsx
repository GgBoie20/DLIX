import React, { useEffect, useState } from 'react';
import { ArrowLeft, Loader2, Search, X } from 'lucide-react';
import type { MovieSubject, OttPlatform } from '@shared/types';
import { fetchOttHub, searchContent, type OttHubResponse } from '../lib/api';
import { assetUrl } from '../lib/assets';
import { useApp } from '../context/AppContext';
import { HeroCarousel } from '../components/HeroCarousel';
import { HorizontalShelf, MovieCard } from '../components/MovieCard';

export const OttHubView: React.FC<{
  platform: OttPlatform;
  onBack: () => void;
}> = ({ platform, onBack }) => {
  const { settings } = useApp();
  const [hub, setHub] = useState<OttHubResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MovieSubject[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    void fetchOttHub(platform.id, settings.activeProvider, ac.signal)
      .then(setHub)
      .catch(() => {})
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [platform.id, settings.activeProvider]);

  useEffect(() => {
    if (!query.trim()) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    const ac = new AbortController();
    setSearching(true);
    const t = window.setTimeout(async () => {
      try {
        const res = await searchContent(
          query.trim(),
          settings.activeProvider,
          settings.regionIso,
          1,
          platform.id,
          ac.signal,
        );
        setSearchResults(res);
      } catch {
        // ignore
      } finally {
        setSearching(false);
      }
    }, 350);

    return () => {
      window.clearTimeout(t);
      ac.abort();
    };
  }, [query, platform.id, settings.activeProvider, settings.regionIso]);

  const heroSlides = [...(hub?.topMovies ?? []).slice(0, 3), ...(hub?.topShows ?? []).slice(0, 3)];

  return (
    <div className={`space-y-8 rounded-3xl bg-gradient-to-b ${platform.bgGradient} p-4 sm:p-6`}>
      {/* Top OTT Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="glass-pill flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>
          <img src={assetUrl(platform.icon)} alt={platform.name} className="h-11 w-11 rounded-2xl object-cover shadow-lg" />
          <div>
            <h1 className="font-display text-2xl font-black text-white">{platform.name} Hub</h1>
            <p className="text-xs text-zinc-400">Curated movies, series, and trending genres</p>
          </div>
        </div>

        <div className="glass-pill flex w-full items-center gap-2 rounded-2xl px-3.5 py-2 sm:w-72">
          <Search className="h-4 w-4 text-zinc-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search in ${platform.name}...`}
            className="w-full bg-transparent text-sm text-white placeholder-zinc-500 focus:outline-none"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="text-zinc-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {query.trim() ? (
        searching ? (
          <div className="flex justify-center py-20">
            <Loader2 className="h-7 w-7 animate-spin text-zinc-400" />
          </div>
        ) : searchResults.length === 0 ? (
          <div className="glass-panel rounded-2xl p-12 text-center text-sm text-zinc-400">
            No titles found for "{query}"
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {searchResults.map((item) => (
              <MovieCard key={item.id} movie={item} />
            ))}
          </div>
        )
      ) : loading ? (
        <div className="flex justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-zinc-400" />
        </div>
      ) : (
        <div className="space-y-8">
          {heroSlides.length > 0 && <HeroCarousel items={heroSlides} />}
          <HorizontalShelf title={`Top Movies on ${platform.name}`} items={hub?.topMovies ?? []} />
          <HorizontalShelf title={`Top Series on ${platform.name}`} items={hub?.topShows ?? []} />
          <HorizontalShelf title="Recently Released" items={hub?.recentMovies ?? []} />
          <HorizontalShelf title="Top Rated Shows" items={hub?.popularShows ?? []} />
          <HorizontalShelf title="Action & Adventure" items={hub?.action ?? []} />
          <HorizontalShelf title="Comedy" items={hub?.comedy ?? []} />
          <HorizontalShelf title="Drama" items={hub?.drama ?? []} />
          <HorizontalShelf title="Thriller & Mystery" items={hub?.thriller ?? []} />
        </div>
      )}
    </div>
  );
};
