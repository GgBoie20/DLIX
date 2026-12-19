import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Disc3,
  Heart,
  Loader2,
  Mic2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import type { MusicLyrics } from '@shared/types';
import { fetchLyrics } from '../lib/api';
import { assetUrl } from '../lib/assets';
import { useApp } from '../context/AppContext';

function fmtAudio(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const MusicMiniPlayer: React.FC = () => {
  const {
    musicTrack,
    musicIsPlaying,
    musicIsBuffering,
    musicTimeSec,
    musicDurationSec,
    musicFullPlayerOpen,
    setMusicFullPlayerOpen,
    toggleMusicPlayPause,
    seekMusicTo,
    nextMusicTrack,
    prevMusicTrack,
    likedTracks,
    toggleLikeMusicTrack,
  } = useApp();

  const [lyrics, setLyrics] = useState<MusicLyrics | null>(null);
  const [loadingLyrics, setLoadingLyrics] = useState(false);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!musicTrack) {
      setLyrics(null);
      return;
    }
    setLoadingLyrics(true);
    void fetchLyrics(musicTrack.title, musicTrack.artist, musicTrack.durationSec || musicDurationSec)
      .then(setLyrics)
      .catch(() => setLyrics(null))
      .finally(() => setLoadingLyrics(false));
  }, [musicTrack?.id, musicTrack?.source]);

  const activeLyricIndex = useMemo(() => {
    if (!lyrics?.syncedLines.length) return -1;
    const ms = musicTimeSec * 1000;
    let idx = -1;
    for (let i = 0; i < lyrics.syncedLines.length; i++) {
      if (lyrics.syncedLines[i].timeMs <= ms) idx = i;
      else break;
    }
    return idx;
  }, [lyrics, musicTimeSec]);

  useEffect(() => {
    if (musicFullPlayerOpen && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIndex, musicFullPlayerOpen]);

  if (!musicTrack) return null;

  const isLiked = likedTracks.some(
    (t) => t.id === musicTrack.id && t.source === musicTrack.source,
  );
  const totalSec = musicDurationSec || musicTrack.durationSec || 0;
  const pct = totalSec > 0 ? Math.min(100, (musicTimeSec / totalSec) * 100) : 0;

  return (
    <>
      {/* Floating Mini-Player */}
      {!musicFullPlayerOpen && (
        <div className="fixed bottom-20 left-3 right-3 z-40 md:bottom-5 md:left-auto md:right-6 md:w-[400px]">
          <div className="glass-panel-strong overflow-hidden rounded-2xl shadow-2xl">
            <div className="h-0.5 w-full bg-white/10">
              <div
                className="h-full transition-all duration-150"
                style={{ width: `${pct}%`, backgroundColor: 'var(--accent-primary)' }}
              />
            </div>

            <div className="flex items-center gap-3 p-2.5">
              <button
                type="button"
                onClick={() => setMusicFullPlayerOpen(true)}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                {musicTrack.artworkUrl ? (
                  <img
                    src={musicTrack.artworkUrl}
                    alt={musicTrack.title}
                    className="h-11 w-11 shrink-0 rounded-xl object-cover"
                  />
                ) : (
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/10 text-zinc-400">
                    <Disc3 className="h-6 w-6" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold text-white">{musicTrack.title}</div>
                  <div className="truncate text-xs text-zinc-400">{musicTrack.artist}</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => toggleLikeMusicTrack(musicTrack)}
                className="p-1.5 text-zinc-400 hover:text-rose-400"
              >
                <Heart className={`h-4 w-4 ${isLiked ? 'fill-rose-500 text-rose-500' : ''}`} />
              </button>

              <button
                type="button"
                onClick={toggleMusicPlayPause}
                className="accent-btn flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white"
              >
                {musicIsBuffering ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : musicIsPlaying ? (
                  <Pause className="h-4 w-4 fill-white" />
                ) : (
                  <Play className="h-4 w-4 fill-white ml-0.5" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Glass Player & Synced Lyrics */}
      {musicFullPlayerOpen && (
        <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-[#06070d]/95 p-5 backdrop-blur-2xl sm:p-8">
          {musicTrack.artworkUrl && (
            <div
              className="pointer-events-none fixed inset-0 opacity-25 blur-3xl"
              style={{
                backgroundImage: `url(${musicTrack.artworkUrl})`,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
              }}
            />
          )}

          <div className="relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col gap-8">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setMusicFullPlayerOpen(false)}
                className="glass-pill flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white"
              >
                <ChevronDown className="h-4 w-4" /> Minimize
              </button>
              <span className="glass-pill rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wider text-zinc-300">
                {musicTrack.source}
              </span>
            </div>

            <div className="grid flex-1 items-center gap-8 md:grid-cols-2">
              {/* Left Cover & Transport */}
              <div className="glass-panel flex flex-col items-center rounded-3xl p-6 sm:p-8">
                <img
                  src={musicTrack.artworkUrl || assetUrl('assets/dlix-logo.svg')}
                  alt={musicTrack.title}
                  className="aspect-square w-full max-w-xs rounded-2xl object-cover shadow-2xl ring-1 ring-white/15"
                />

                <div className="mt-6 w-full text-center">
                  <h2 className="font-display text-2xl font-black text-white">{musicTrack.title}</h2>
                  <p className="mt-1 text-sm text-zinc-400">{musicTrack.artist}</p>
                </div>

                {/* Progress */}
                <div className="mt-6 w-full space-y-1.5">
                  <input
                    type="range"
                    min={0}
                    max={totalSec || 100}
                    value={musicTimeSec}
                    onChange={(e) => seekMusicTo(Number(e.target.value))}
                    className="h-1.5 w-full cursor-pointer accent-white"
                  />
                  <div className="flex justify-between font-mono text-xs text-zinc-400">
                    <span>{fmtAudio(musicTimeSec)}</span>
                    <span>{fmtAudio(totalSec)}</span>
                  </div>
                </div>

                {/* Transport Buttons */}
                <div className="mt-5 flex items-center gap-5">
                  <button
                    type="button"
                    onClick={prevMusicTrack}
                    className="glass-pill flex h-11 w-11 items-center justify-center rounded-full text-white"
                  >
                    <SkipBack className="h-5 w-5" />
                  </button>

                  <button
                    type="button"
                    onClick={toggleMusicPlayPause}
                    className="accent-btn flex h-14 w-14 items-center justify-center rounded-full text-white shadow-2xl"
                  >
                    {musicIsBuffering ? (
                      <Loader2 className="h-6 w-6 animate-spin" />
                    ) : musicIsPlaying ? (
                      <Pause className="h-6 w-6 fill-white" />
                    ) : (
                      <Play className="h-6 w-6 fill-white ml-0.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={nextMusicTrack}
                    className="glass-pill flex h-11 w-11 items-center justify-center rounded-full text-white"
                  >
                    <SkipForward className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {/* Right Synced Lyrics Panel */}
              <div className="glass-panel flex h-[420px] flex-col rounded-3xl p-6 sm:h-[480px]">
                <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-zinc-300">
                    <Mic2 className="h-4 w-4" style={{ color: 'var(--accent-secondary)' }} />
                    <span>Lyrics {lyrics?.sourceLabel ? `• ${lyrics.sourceLabel}` : ''}</span>
                  </div>
                </div>

                <div className="flex-1 space-y-2 overflow-y-auto pr-2">
                  {loadingLyrics ? (
                    <div className="flex h-full items-center justify-center text-zinc-400">
                      <Loader2 className="h-6 w-6 animate-spin" />
                    </div>
                  ) : lyrics?.syncedLines.length ? (
                    lyrics.syncedLines.map((line, i) => {
                      const active = i === activeLyricIndex;
                      return (
                        <button
                          key={`${line.timeMs}-${i}`}
                          ref={active ? activeLineRef : null}
                          type="button"
                          onClick={() => seekMusicTo(line.timeMs / 1000)}
                          className={`block w-full rounded-xl px-3 py-1.5 text-left transition ${
                            active
                              ? 'bg-white/10 font-display text-lg font-extrabold text-white'
                              : 'text-sm text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {line.text}
                        </button>
                      );
                    })
                  ) : lyrics?.plainText ? (
                    <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-zinc-300">
                      {lyrics.plainText}
                    </pre>
                  ) : (
                    <div className="flex h-full items-center justify-center text-sm text-zinc-500">
                      No lyrics found for this track.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
