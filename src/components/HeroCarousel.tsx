import React, { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Info, Play, Plus, Star } from 'lucide-react';
import type { MovieSubject } from '@shared/types';
import { safeHexColor } from '@shared/image';
import { useApp } from '../context/AppContext';

export const HeroCarousel: React.FC<{ items: MovieSubject[] }> = ({ items }) => {
  const { setSelectedSubject, startPlayback, isInWatchlist, toggleWatchlist } = useApp();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  const slides = items.slice(0, 7);

  useEffect(() => {
    setIndex(0);
  }, [items.length]);

  useEffect(() => {
    if (slides.length <= 1 || paused) return;
    const timer = window.setInterval(() => {
      setIndex((curr) => (curr + 1) % slides.length);
    }, 5500);
    return () => window.clearInterval(timer);
  }, [slides.length, paused]);

  if (!slides.length) return null;
  const active = slides[index % slides.length];
  const inWatchlist = isInWatchlist(active.id);
  const accentGlow = safeHexColor(active.averageHue, '#e50914');

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="relative h-[430px] w-full overflow-hidden rounded-3xl border border-white/10 shadow-2xl sm:h-[500px] lg:h-[540px]"
    >
      {/* Ambient Radial Aura */}
      <div
        className="pointer-events-none absolute -inset-12 opacity-40 blur-3xl transition-colors duration-700"
        style={{
          background: `radial-gradient(circle at 70% 35%, ${accentGlow}, transparent 65%)`,
        }}
      />

      {/* Backdrop Image */}
      <img
        key={active.id}
        src={active.backdrop || active.poster}
        alt={active.name}
        className="h-full w-full object-cover object-center transition-all duration-700"
      />

      {/* Multi-stop cinematic gradients */}
      <div className="absolute inset-0 bg-gradient-to-r from-[#06070d] via-[#06070d]/65 to-transparent" />
      <div className="absolute inset-0 bg-gradient-to-t from-[#06070d] via-transparent to-black/35" />

      {/* Content Overlay */}
      <div className="absolute inset-x-0 bottom-0 flex flex-col justify-end p-5 sm:p-8 lg:max-w-2xl lg:p-11">
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs font-semibold">
          {active.rating && (
            <span className="glass-pill flex items-center gap-1 rounded-full px-2.5 py-1 text-amber-400">
              <Star className="h-3.5 w-3.5 fill-amber-400" />
              {active.rating}
            </span>
          )}
          {active.year && (
            <span className="glass-pill rounded-full px-2.5 py-1 text-zinc-200">{active.year}</span>
          )}
          <span className="glass-pill rounded-full px-2.5 py-1 text-zinc-200">
            {active.isTvShow ? 'Series' : 'Movie'}
          </span>
          {active.genres.slice(0, 3).map((g) => (
            <span key={g} className="rounded-full bg-white/10 px-2.5 py-1 text-zinc-300 backdrop-blur-md">
              {g}
            </span>
          ))}
        </div>

        <h1 className="font-display text-3xl font-black tracking-tight text-white drop-shadow-md sm:text-4xl lg:text-5xl line-clamp-2">
          {active.name}
        </h1>

        {active.description && (
          <p className="mt-2.5 line-clamp-2 max-w-xl text-sm leading-relaxed text-zinc-300 sm:text-base">
            {active.description}
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() =>
              active.isTvShow
                ? setSelectedSubject(active)
                : void startPlayback({ subject: active })
            }
            className="accent-btn flex items-center gap-2 rounded-2xl px-6 py-3 text-sm font-bold text-white"
          >
            <Play className="h-4 w-4 fill-white" />
            <span>{active.isTvShow ? 'Watch Series' : 'Play Now'}</span>
          </button>

          <button
            type="button"
            onClick={() => toggleWatchlist(active)}
            className="glass-pill flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-semibold text-white"
          >
            {inWatchlist ? (
              <>
                <Check className="h-4 w-4 text-emerald-400" />
                <span>In Watchlist</span>
              </>
            ) : (
              <>
                <Plus className="h-4 w-4" />
                <span>Watchlist</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSelectedSubject(active)}
            className="glass-pill flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold text-zinc-200"
          >
            <Info className="h-4 w-4" />
            <span className="hidden sm:inline">Details</span>
          </button>
        </div>
      </div>

      {/* Navigation Arrows & Dots */}
      {slides.length > 1 && (
        <div className="absolute bottom-5 right-5 flex items-center gap-2 sm:bottom-8 sm:right-8">
          <button
            type="button"
            onClick={() => setIndex((i) => (i - 1 + slides.length) % slides.length)}
            aria-label="Previous slide"
            className="glass-pill hidden h-9 w-9 items-center justify-center rounded-full text-white sm:flex"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <div className="glass-pill flex items-center gap-1.5 rounded-full px-3 py-2">
            {slides.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                aria-label={`Slide ${idx + 1}`}
                onClick={() => setIndex(idx)}
                className={`h-1.5 rounded-full transition-all ${
                  idx === index ? 'w-6 bg-white' : 'w-1.5 bg-white/35 hover:bg-white/60'
                }`}
              />
            ))}
          </div>

          <button
            type="button"
            onClick={() => setIndex((i) => (i + 1) % slides.length)}
            aria-label="Next slide"
            className="glass-pill hidden h-9 w-9 items-center justify-center rounded-full text-white sm:flex"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
};
