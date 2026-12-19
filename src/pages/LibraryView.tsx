import React, { useState } from 'react';
import { Bookmark, Clock, Play, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { MovieCard } from '../components/MovieCard';

export const LibraryView: React.FC = () => {
  const {
    watchlist,
    history,
    removeHistoryItem,
    clearHistory,
    startPlayback,
    setSelectedSubject,
  } = useApp();

  const [tab, setTab] = useState<'watchlist' | 'history'>('watchlist');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-2xl font-black text-white">Your Library</h1>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('watchlist')}
            className={`flex items-center gap-2 rounded-2xl px-4 py-2 text-xs font-bold transition ${
              tab === 'watchlist' ? 'accent-btn text-white' : 'glass-pill text-zinc-300'
            }`}
          >
            <Bookmark className="h-4 w-4" />
            <span>Watchlist ({watchlist.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('history')}
            className={`flex items-center gap-2 rounded-2xl px-4 py-2 text-xs font-bold transition ${
              tab === 'history' ? 'accent-btn text-white' : 'glass-pill text-zinc-300'
            }`}
          >
            <Clock className="h-4 w-4" />
            <span>History ({history.length})</span>
          </button>
        </div>
      </div>

      {tab === 'watchlist' ? (
        watchlist.length === 0 ? (
          <div className="glass-panel rounded-3xl p-14 text-center text-sm text-zinc-400">
            Your watchlist is empty. Click the bookmark button on any movie or series to save it here.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {watchlist.map((movie) => (
              <MovieCard key={movie.id} movie={movie} />
            ))}
          </div>
        )
      ) : history.length === 0 ? (
        <div className="glass-panel rounded-3xl p-14 text-center text-sm text-zinc-400">
          No watch history yet. Movies and episodes you stream will appear here automatically.
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={clearHistory}
              className="glass-pill flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-rose-400 hover:bg-rose-500/15"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear All History
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {history.map((item) => {
              const pct =
                item.durationMs > 0 ? Math.min(100, (item.positionMs / item.durationMs) * 100) : 0;
              return (
                <div
                  key={item.subjectId}
                  className="glass-panel flex items-center gap-3.5 rounded-2xl p-3"
                >
                  <button
                    type="button"
                    onClick={() =>
                      void startPlayback({
                        subject: {
                          id: item.subjectId,
                          name: item.name,
                          poster: item.poster,
                          description: '',
                          rating: null,
                          year: null,
                          genres: [],
                          isTvShow: item.isTvShow,
                          totalSeasons: 1,
                          duration: null,
                          cast: [],
                          dubs: [],
                          seasonList: [],
                          resourceDetectors: [],
                          provider: item.provider,
                        },
                        season: item.season,
                        episode: item.episode,
                        episodeTitle: item.episodeTitle,
                        resumeIfSaved: true,
                      })
                    }
                    className="relative h-20 w-14 shrink-0 overflow-hidden rounded-xl"
                  >
                    <img src={item.poster} alt={item.name} className="h-full w-full object-cover" />
                    <div className="absolute inset-0 flex items-center justify-center bg-black/45">
                      <Play className="h-4 w-4 fill-white text-white" />
                    </div>
                  </button>

                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedSubject({
                          id: item.subjectId,
                          name: item.name,
                          poster: item.poster,
                          description: '',
                          rating: null,
                          year: null,
                          genres: [],
                          isTvShow: item.isTvShow,
                          totalSeasons: 1,
                          duration: null,
                          cast: [],
                          dubs: [],
                          seasonList: [],
                          resourceDetectors: [],
                          provider: item.provider,
                        })
                      }
                      className="block w-full truncate text-left text-sm font-bold text-white hover:underline"
                    >
                      {item.name}
                    </button>
                    <div className="mt-0.5 truncate text-xs text-zinc-400">
                      {item.isTvShow ? `S${item.season} E${item.episode} • ${item.episodeTitle}` : 'Movie'}
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(4, pct)}%`,
                          backgroundColor: 'var(--accent-primary)',
                        }}
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => removeHistoryItem(item.subjectId)}
                    aria-label="Delete item"
                    className="p-2 text-zinc-500 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
