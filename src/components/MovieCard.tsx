import React, { useMemo, useRef, useState } from 'react';
import { Bookmark, Check, ChevronLeft, ChevronRight, Play, Star } from 'lucide-react';
import type { MovieSubject } from '@shared/types';
import { safeHexColor } from '@shared/image';
import { decodeBlurHashToDataUrl } from '../lib/blurhash';
import { useApp } from '../context/AppContext';

export const MovieCard: React.FC<{
  movie: MovieSubject;
  onClick?: () => void;
  className?: string;
}> = ({ movie, onClick, className = '' }) => {
  const { setSelectedSubject, isInWatchlist, toggleWatchlist } = useApp();
  const [loaded, setLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);

  const blurUrl = useMemo(() => decodeBlurHashToDataUrl(movie.blurHash, 18, 26), [movie.blurHash]);
  const ambientColor = useMemo(() => safeHexColor(movie.averageHue, '#131624'), [movie.averageHue]);
  const inWatchlist = isInWatchlist(movie.id);

  const handleOpen = () => {
    if (onClick) onClick();
    else setSelectedSubject(movie);
  };

  return (
    <div
      onClick={handleOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpen();
        }
      }}
      className={`group relative flex cursor-pointer flex-col text-left focus:outline-none ${className}`}
    >
      <div
        className="relative aspect-[2/3] w-full overflow-hidden rounded-2xl border border-white/10 bg-[#121420] shadow-lg transition-all duration-300 group-hover:-translate-y-1 group-hover:scale-[1.03] group-hover:border-white/25 group-hover:shadow-2xl"
        style={{
          backgroundColor: ambientColor,
          backgroundImage: blurUrl ? `url(${blurUrl})` : undefined,
          backgroundSize: 'cover',
        }}
      >
        {!imgError && movie.poster ? (
          <img
            src={movie.poster}
            alt={movie.name}
            loading="lazy"
            decoding="async"
            onLoad={() => setLoaded(true)}
            onError={() => setImgError(true)}
            className={`h-full w-full object-cover transition-opacity duration-300 ${
              loaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-zinc-800/80 to-zinc-950 p-3 text-center">
            <span className="font-display text-sm font-bold text-zinc-300 line-clamp-3">{movie.name}</span>
          </div>
        )}

        {/* Top Badges */}
        <div className="pointer-events-none absolute inset-x-2 top-2 flex items-center justify-between gap-1">
          {movie.rating ? (
            <span className="flex items-center gap-1 rounded-lg bg-black/60 px-2 py-0.5 text-[11px] font-bold text-amber-400 backdrop-blur-md ring-1 ring-white/15">
              <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
              {movie.rating}
            </span>
          ) : (
            <span />
          )}

          {movie.isTvShow && (
            <span className="rounded-lg bg-black/60 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-zinc-200 backdrop-blur-md ring-1 ring-white/15">
              Series
            </span>
          )}
        </div>

        {/* Glass Hover Overlay */}
        <div className="absolute inset-0 flex flex-col justify-end bg-gradient-to-t from-black/90 via-black/30 to-transparent p-3 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
          <div className="flex items-center justify-between gap-2">
            <span className="accent-btn flex h-9 w-9 items-center justify-center rounded-full text-white">
              <Play className="h-4 w-4 fill-white" />
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleWatchlist(movie);
              }}
              aria-label={inWatchlist ? 'Remove from watchlist' : 'Add to watchlist'}
              className="glass-pill flex h-9 w-9 items-center justify-center rounded-full text-white"
            >
              {inWatchlist ? (
                <Check className="h-4 w-4 text-emerald-400" />
              ) : (
                <Bookmark className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </div>

      <div className="mt-2.5 px-0.5">
        <h3 className="truncate text-sm font-semibold text-zinc-100 transition group-hover:text-white">
          {movie.name}
        </h3>
        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-400">
          {movie.year && <span>{movie.year}</span>}
          {movie.year && movie.genres[0] && <span>•</span>}
          {movie.genres[0] && <span className="truncate">{movie.genres[0]}</span>}
        </div>
      </div>
    </div>
  );
};

export const HorizontalShelf: React.FC<{
  title: string;
  items: MovieSubject[];
  onViewAll?: () => void;
}> = ({ title, items, onViewAll }) => {
  const rowRef = useRef<HTMLDivElement | null>(null);

  if (!items.length) return null;

  const scrollBy = (dir: -1 | 1) => {
    if (!rowRef.current) return;
    rowRef.current.scrollBy({ left: dir * 560, behavior: 'smooth' });
  };

  return (
    <section className="relative space-y-3">
      <div className="flex items-center justify-between px-1">
        <h2 className="font-display text-lg font-bold tracking-tight text-white sm:text-xl">
          {title}
        </h2>
        <div className="flex items-center gap-2">
          <div className="hidden items-center gap-1 sm:flex">
            <button
              type="button"
              onClick={() => scrollBy(-1)}
              aria-label="Scroll left"
              className="glass-pill flex h-8 w-8 items-center justify-center rounded-full text-zinc-300"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollBy(1)}
              aria-label="Scroll right"
              className="glass-pill flex h-8 w-8 items-center justify-center rounded-full text-zinc-300"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          {onViewAll && (
            <button
              type="button"
              onClick={onViewAll}
              className="glass-pill flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold text-zinc-200"
            >
              <span>View All</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div
        ref={rowRef}
        className="no-scrollbar flex gap-3.5 overflow-x-auto pb-2 scroll-smooth sm:gap-4"
      >
        {items.map((item) => (
          <MovieCard
            key={item.id}
            movie={item}
            className="w-[138px] shrink-0 sm:w-[162px] md:w-[176px]"
          />
        ))}
      </div>
    </section>
  );
};
