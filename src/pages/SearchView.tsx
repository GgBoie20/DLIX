import React, { useEffect, useState } from 'react';
import { Film, Loader2, Search, Sparkles, TrendingUp, Tv, X } from 'lucide-react';
import type { MovieSubject } from '@shared/types';
import { fetchSearchSuggestions, searchContent } from '../lib/api';
import { useApp } from '../context/AppContext';
import { MovieCard } from '../components/MovieCard';

export const SearchView: React.FC = () => {
  const { settings } = useApp();
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [results, setResults] = useState<MovieSubject[]>([]);
  const [filterType, setFilterType] = useState<'all' | 'movie' | 'tv'>('all');
  const [sortBy, setSortBy] = useState<'latest' | 'rating'>('latest');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const list = await fetchSearchSuggestions(
          query,
          settings.activeProvider,
          settings.regionIso,
          ac.signal,
        );
        setSuggestions(list);
      } catch {
        // ignore
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [query, settings.activeProvider, settings.regionIso]);

  const executeSearch = async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setQuery(clean);
    setSubmittedQuery(clean);
    setPage(1);
    setLoading(true);
    try {
      const items = await searchContent(clean, settings.activeProvider, settings.regionIso, 1);
      setResults(items);
    } finally {
      setLoading(false);
    }
  };

  const loadMore = async () => {
    if (!submittedQuery) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    try {
      const more = await searchContent(submittedQuery, settings.activeProvider, settings.regionIso, nextPage);
      if (more.length) {
        setResults((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...more.filter((x) => !seen.has(x.id))];
        });
        setPage(nextPage);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const displayed = results
    .filter((item) => {
      if (filterType === 'movie') return !item.isTvShow;
      if (filterType === 'tv') return item.isTvShow;
      return true;
    })
    .slice()
    .sort((a, b) => {
      const parseYear = (y: string | null | undefined) => {
        const m = String(y ?? '').match(/\b(19|20)\d{2}\b/);
        return m ? parseInt(m[0], 10) : 0;
      };
      const parseRating = (r: string | null | undefined) => {
        const n = parseFloat(String(r ?? ''));
        return Number.isFinite(n) ? n : 0;
      };
      if (sortBy === 'rating') {
        const rDiff = parseRating(b.rating) - parseRating(a.rating);
        return rDiff !== 0 ? rDiff : parseYear(b.year) - parseYear(a.year);
      }
      const yDiff = parseYear(b.year) - parseYear(a.year);
      return yDiff !== 0 ? yDiff : parseRating(b.rating) - parseRating(a.rating);
    });

  return (
    <div className="space-y-6">
      {/* Search Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void executeSearch(query);
        }}
        className="glass-panel flex items-center gap-3 rounded-2xl px-4 py-3"
      >
        <Search className="h-5 w-5 text-zinc-400" />
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!e.target.value.trim()) {
              setSubmittedQuery('');
              setResults([]);
            }
          }}
          placeholder={`Search movies, series, actors on ${settings.activeProvider}...`}
          className="w-full bg-transparent text-sm text-white placeholder-zinc-500 focus:outline-none sm:text-base"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setSubmittedQuery('');
              setResults([]);
            }}
            className="glass-pill rounded-lg p-1 text-zinc-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        )}
        <button type="submit" className="accent-btn rounded-xl px-4 py-2 text-xs font-bold text-white sm:text-sm">
          Search
        </button>
      </form>

      {!submittedQuery ? (
        <div className="glass-panel space-y-4 rounded-3xl p-5 sm:p-6">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <TrendingUp className="h-4 w-4" style={{ color: 'var(--accent-secondary)' }} />
            <span>{query.trim() ? 'Matching Suggestions' : 'Trending Right Now'}</span>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {suggestions.map((s, idx) => (
              <button
                key={s}
                type="button"
                onClick={() => void executeSearch(s)}
                className="flex items-center gap-3 rounded-2xl border border-white/5 bg-white/[0.04] px-4 py-3 text-left transition hover:border-white/20 hover:bg-white/10"
              >
                <span
                  className="font-display text-base font-extrabold"
                  style={idx < 3 ? { color: 'var(--accent-secondary)' } : { color: '#71717a' }}
                >
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <span className="truncate text-sm font-medium text-zinc-100">{s}</span>
              </button>
            ))}
          </div>
        </div>
      ) : loading ? (
        <div className="flex flex-col items-center justify-center gap-3 py-24 text-zinc-400">
          <Loader2 className="h-8 w-8 animate-spin" />
          <span className="text-sm">Searching across catalogs...</span>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm text-zinc-300">
              <Sparkles className="h-4 w-4" style={{ color: 'var(--accent-secondary)' }} />
              <span>
                Showing <strong className="text-white">{displayed.length}</strong> results for "{submittedQuery}"
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {([
                { id: 'all', label: 'All', icon: null },
                { id: 'movie', label: 'Movies', icon: <Film className="h-3.5 w-3.5" /> },
                { id: 'tv', label: 'Series', icon: <Tv className="h-3.5 w-3.5" /> },
              ] as const).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilterType(f.id)}
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                    filterType === f.id ? 'accent-btn text-white' : 'glass-pill text-zinc-300'
                  }`}
                >
                  {f.icon}
                  <span>{f.label}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSortBy((s) => (s === 'latest' ? 'rating' : 'latest'))}
                className="glass-pill rounded-xl px-3 py-1.5 text-xs font-semibold text-amber-300"
                title="Toggle sort order"
              >
                {sortBy === 'latest' ? 'Sort: Latest Year' : 'Sort: Top Rated'}
              </button>
            </div>
          </div>

          {displayed.length === 0 ? (
            <div className="glass-panel rounded-3xl p-14 text-center text-sm text-zinc-400">
              No results matched your search. Try switching streaming source in the top bar.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {displayed.map((movie) => (
                  <MovieCard key={movie.id} movie={movie} />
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
                  <span>{loadingMore ? 'Loading more...' : 'Load More Results'}</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
