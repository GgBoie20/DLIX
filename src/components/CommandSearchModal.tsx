import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Loader2, Search, TrendingUp, X } from 'lucide-react';
import type { MovieSubject } from '@shared/types';
import { fetchSearchSuggestions, searchContent } from '../lib/api';
import { useApp } from '../context/AppContext';

export const CommandSearchModal: React.FC = () => {
  const {
    isCommandSearchOpen,
    setIsCommandSearchOpen,
    settings,
    setSelectedSubject,
    setActiveTab,
  } = useApp();

  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [results, setResults] = useState<MovieSubject[]>([]);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isCommandSearchOpen) {
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [isCommandSearchOpen]);

  useEffect(() => {
    if (!isCommandSearchOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsCommandSearchOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [isCommandSearchOpen, setIsCommandSearchOpen]);

  useEffect(() => {
    if (!isCommandSearchOpen) return;
    const ac = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        setLoading(true);
        if (!query.trim()) {
          setResults([]);
          const sug = await fetchSearchSuggestions('', settings.activeProvider, settings.regionIso, ac.signal);
          setSuggestions(sug);
        } else {
          const [sug, res] = await Promise.all([
            fetchSearchSuggestions(query, settings.activeProvider, settings.regionIso, ac.signal),
            searchContent(query, settings.activeProvider, settings.regionIso, 1, undefined, ac.signal),
          ]);
          setSuggestions(sug);
          setResults(res.slice(0, 8));
        }
      } catch {
        // ignore abort
      } finally {
        setLoading(false);
      }
    }, 260);

    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [isCommandSearchOpen, query, settings.activeProvider, settings.regionIso]);

  if (!isCommandSearchOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 px-4 pt-16 backdrop-blur-md sm:pt-24"
      onClick={() => setIsCommandSearchOpen(false)}
    >
      <div
        className="glass-panel-strong w-full max-w-2xl overflow-hidden rounded-3xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3.5">
          <Search className="h-5 w-5 text-zinc-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search movies, series, anime on ${settings.activeProvider.toUpperCase()}...`}
            className="w-full bg-transparent text-sm text-white placeholder-zinc-500 focus:outline-none sm:text-base"
          />
          {loading && <Loader2 className="h-4 w-4 animate-spin text-zinc-400" />}
          <button
            type="button"
            onClick={() => setIsCommandSearchOpen(false)}
            className="glass-pill rounded-lg p-1.5 text-zinc-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto p-4 space-y-4">
          {results.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-zinc-400">
                <span>
                  Instant Results <span className="text-zinc-500">• Latest First</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setIsCommandSearchOpen(false);
                    setActiveTab('search');
                  }}
                  className="flex items-center gap-1 text-zinc-300 hover:text-white"
                >
                  Open Full Search <ArrowRight className="h-3 w-3" />
                </button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {results.map((movie) => (
                  <button
                    key={movie.id}
                    type="button"
                    onClick={() => {
                      setIsCommandSearchOpen(false);
                      setSelectedSubject(movie);
                    }}
                    className="flex items-center gap-3 rounded-2xl border border-white/5 bg-white/[0.04] p-2 text-left transition hover:border-white/20 hover:bg-white/10"
                  >
                    <img
                      src={movie.poster}
                      alt={movie.name}
                      className="h-14 w-10 shrink-0 rounded-xl object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-white">{movie.name}</div>
                      <div className="mt-0.5 text-xs text-zinc-400">
                        {[movie.year, movie.rating ? `★ ${movie.rating}` : null, movie.isTvShow ? 'Series' : 'Movie']
                          .filter(Boolean)
                          .join(' • ')}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {suggestions.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                <TrendingUp className="h-3.5 w-3.5" style={{ color: 'var(--accent-secondary)' }} />
                <span>{query.trim() ? 'Suggestions' : 'Trending Searches'}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setQuery(s)}
                    className="glass-pill rounded-full px-3 py-1.5 text-xs font-medium text-zinc-200"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
