import React, { Suspense, lazy } from 'react';
import { Loader2, X } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import { TopGlassNav } from './components/TopGlassNav';
import { CommandSearchModal } from './components/CommandSearchModal';
import { DetailModal } from './components/DetailModal';
import { HomeView } from './pages/HomeView';

const VideoPlayerModal = lazy(() =>
  import('./components/VideoPlayerModal').then((m) => ({ default: m.VideoPlayerModal })),
);
const MusicMiniPlayer = lazy(() =>
  import('./components/MusicMiniPlayer').then((m) => ({ default: m.MusicMiniPlayer })),
);
const SearchView = lazy(() =>
  import('./pages/SearchView').then((m) => ({ default: m.SearchView })),
);
const LiveTvView = lazy(() =>
  import('./pages/LiveTvView').then((m) => ({ default: m.LiveTvView })),
);
const MusicView = lazy(() =>
  import('./pages/MusicView').then((m) => ({ default: m.MusicView })),
);
const LibraryView = lazy(() =>
  import('./pages/LibraryView').then((m) => ({ default: m.LibraryView })),
);
const SettingsView = lazy(() =>
  import('./pages/SettingsView').then((m) => ({ default: m.SettingsView })),
);

const TabFallback: React.FC = () => (
  <div className="flex items-center justify-center py-24 text-zinc-400">
    <Loader2 className="h-7 w-7 animate-spin" />
  </div>
);

const AppShell: React.FC = () => {
  const {
    activeTab,
    isResolvingPlayer,
    resolvingLabel,
    playerResolveError,
    clearPlayerError,
    switchProviderFromUnavailable,
    settings,
    playerSession,
    musicTrack,
  } = useApp();

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-[#070612] text-zinc-100">
      {/* Ambient 3D Glass Backdrop Glows (DLIX Indigo + Coral-Rose) */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div
          className="absolute -left-36 -top-36 h-[460px] w-[460px] rounded-full opacity-25 blur-[150px]"
          style={{ background: 'var(--accent-secondary)' }}
        />
        <div
          className="absolute -right-32 top-1/4 h-[440px] w-[440px] rounded-full opacity-25 blur-[155px]"
          style={{ background: 'var(--accent-primary)' }}
        />
        <div className="absolute -bottom-24 left-1/3 h-[360px] w-[360px] rounded-full bg-[#3b00c9]/20 blur-[145px]" />
      </div>

      <TopGlassNav />

      <main className="relative z-10 mx-auto max-w-7xl px-3 pb-28 pt-20 sm:px-6 md:pb-14 md:pt-24">
        <Suspense fallback={<TabFallback />}>
          {activeTab === 'home' && <HomeView />}
          {activeTab === 'search' && <SearchView />}
          {activeTab === 'livetv' && <LiveTvView />}
          {activeTab === 'music' && <MusicView />}
          {activeTab === 'library' && <LibraryView />}
          {activeTab === 'settings' && <SettingsView />}
        </Suspense>
      </main>

      <CommandSearchModal />
      <DetailModal />

      {playerSession && (
        <Suspense fallback={null}>
          <VideoPlayerModal />
        </Suspense>
      )}

      {musicTrack && (
        <Suspense fallback={null}>
          <MusicMiniPlayer />
        </Suspense>
      )}

      {/* Stream Resolution Overlay */}
      {isResolvingPlayer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md">
          <div className="glass-panel-strong flex items-center gap-4 rounded-3xl px-6 py-4 shadow-2xl">
            <Loader2 className="h-6 w-6 animate-spin" style={{ color: 'var(--accent-secondary)' }} />
            <div>
              <div className="font-display text-sm font-bold text-white">Resolving High-Speed Stream</div>
              <div className="text-xs text-zinc-400">{resolvingLabel}</div>
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking Stream Error Banner */}
      {playerResolveError && (
        <div className="fixed bottom-24 left-1/2 z-50 w-full max-w-lg -translate-x-1/2 px-4 md:bottom-8">
          <div className="glass-panel-strong space-y-2.5 rounded-2xl border-rose-500/40 px-4 py-3.5 text-sm text-white shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 font-display text-xs font-bold text-white sm:text-sm">
                  <span>{playerResolveError.title}</span>
                  {playerResolveError.httpStatus && (
                    <span className="rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
                      HTTP {playerResolveError.httpStatus}
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed text-rose-200">{playerResolveError.message}</p>
              </div>
              <button
                type="button"
                onClick={clearPlayerError}
                className="rounded-lg p-1 text-zinc-400 hover:text-white"
                aria-label="Dismiss playback notice"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {playerResolveError.suggestSwitchProvider && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <span className="text-[11px] font-medium text-zinc-400">Switch source:</span>
                {(
                  [
                    { id: 'castle', label: 'Castle' },
                    { id: 'pikashow', label: 'PikaShow' },
                    { id: 'anifam', label: 'AniFam' },
                  ] as const
                )
                  .filter((opt) => opt.id !== (playerResolveError.provider ?? settings.activeProvider))
                  .map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => switchProviderFromUnavailable(opt.id)}
                      className="rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-white/20"
                    >
                      {opt.label}
                    </button>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const App: React.FC = () => (
  <AppProvider>
    <AppShell />
  </AppProvider>
);

export default App;
