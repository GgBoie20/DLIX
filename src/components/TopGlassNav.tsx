import React, { useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  Home,
  Music,
  Radio,
  Search,
  Settings,
} from 'lucide-react';
import type { ProviderId } from '@shared/types';
import { useApp, type MainTab } from '../context/AppContext';
import { assetUrl } from '../lib/assets';

const PROVIDERS: Array<{ id: ProviderId; name: string; tag: string; icon: string }> = [
  { id: 'moviebox', name: 'MovieBox', tag: 'Fast Multi-CDN HD', icon: assetUrl('assets/icons/ic_provider_moviebox.png') },
  { id: 'castle', name: 'Castle', tag: 'Dual Audio & HD', icon: assetUrl('assets/icons/ic_provider_castle.png') },
  { id: 'pikashow', name: 'PikaShow', tag: 'Bollywood & Series', icon: assetUrl('assets/icons/ic_ott_pikashow.jpg') },
  { id: 'anifam', name: 'AniFam', tag: 'Anime Sub & Dub', icon: assetUrl('assets/icons/ic_provider_anifam.png') },
  { id: 'mxplayer', name: 'MX Player', tag: 'Indian & Regional', icon: assetUrl('assets/icons/ic_ott_mxplayer.png') },
  { id: 'music', name: 'Music Hub', tag: 'Hi-Fi & Lyrics', icon: assetUrl('assets/icons/ic_provider_music.webp') },
];

export const TopGlassNav: React.FC = () => {
  const {
    settings,
    switchProvider,
    activeTab,
    setActiveTab,
    setSelectedOtt,
    setActiveCatalogSection,
    setIsCommandSearchOpen,
  } = useApp();
  const [providerMenuOpen, setProviderMenuOpen] = useState(false);

  const currentProvider = PROVIDERS.find((p) => p.id === settings.activeProvider) ?? PROVIDERS[0];

  const navItems: Array<{ id: MainTab; label: string; icon: React.ReactNode }> = [
    { id: 'home', label: 'Discover', icon: <Home className="h-4 w-4" /> },
    { id: 'search', label: 'Search', icon: <Search className="h-4 w-4" /> },
    { id: 'livetv', label: 'Live TV', icon: <Radio className="h-4 w-4" /> },
    { id: 'music', label: 'Music', icon: <Music className="h-4 w-4" /> },
    { id: 'library', label: 'Library', icon: <Bookmark className="h-4 w-4" /> },
  ];

  const handleNav = (id: MainTab) => {
    setSelectedOtt(null);
    setActiveCatalogSection(null);
    setActiveTab(id);
  };

  return (
    <>
      {/* Desktop / Tablet Floating Glass Header */}
      <header className="fixed inset-x-0 top-0 z-40 px-3 pt-3 sm:px-6">
        <div className="glass-panel mx-auto flex max-w-7xl items-center justify-between gap-3 rounded-2xl px-4 py-2.5">
          {/* Brand */}
          <button
            type="button"
            onClick={() => handleNav('home')}
            className="group flex items-center gap-2.5 text-left transition hover:opacity-95"
          >
            <img
              src={assetUrl('assets/dlix-logo.svg')}
              alt="DLIX"
              className="h-10 w-10 object-contain drop-shadow-[0_6px_12px_rgba(255,76,109,0.3)] transition-transform duration-300 [transform:perspective(200px)_rotateY(-8deg)_rotateX(4deg)] group-hover:scale-105 group-hover:[transform:perspective(200px)_rotateY(0deg)_rotateX(0deg)]"
            />
            <div className="leading-tight">
              <span className="font-display text-lg font-extrabold tracking-tight text-white">
                DL<span style={{ color: 'var(--accent-secondary)' }}>IX</span>
              </span>
              <span className="hidden text-[10px] font-medium uppercase tracking-widest text-zinc-400 sm:block">
                Cinema Glass
              </span>
            </div>
          </button>

          {/* Center Navigation Links (Desktop) */}
          <nav className="hidden items-center gap-1 rounded-xl bg-white/[0.04] p-1 md:flex">
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNav(item.id)}
                  className={`flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all ${
                    isActive
                      ? 'bg-white/15 text-white shadow-sm ring-1 ring-white/15'
                      : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.id === 'livetv' && (
                    <span className="inline-block h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Controls: Quick Search, Provider Switcher, Settings */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsCommandSearchOpen(true)}
              className="glass-pill hidden items-center gap-2 rounded-xl px-3 py-1.5 text-xs text-zinc-300 sm:flex"
              title="Quick Search (Ctrl+K)"
            >
              <Search className="h-3.5 w-3.5 text-zinc-400" />
              <span className="text-zinc-400">Quick search...</span>
              <kbd className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-300">
                Ctrl K
              </kbd>
            </button>

            {/* Icon-Only Streaming Source Switcher */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setProviderMenuOpen((v) => !v)}
                title={currentProvider.name}
                aria-label={`Streaming source: ${currentProvider.name}`}
                className="glass-pill flex items-center gap-1.5 rounded-xl p-1.5 text-white transition hover:bg-white/15"
              >
                <img
                  src={currentProvider.icon}
                  alt={currentProvider.name}
                  className="h-6 w-6 rounded-lg object-cover"
                />
                <ChevronDown className={`h-3.5 w-3.5 text-zinc-400 transition ${providerMenuOpen ? 'rotate-180' : ''}`} />
              </button>

              {providerMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setProviderMenuOpen(false)}
                  />
                  <div className="glass-panel-strong absolute right-0 z-50 mt-2 flex items-center gap-1.5 rounded-2xl p-2 shadow-2xl">
                    {PROVIDERS.map((p) => {
                      const active = p.id === settings.activeProvider;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          title={p.name}
                          aria-label={p.name}
                          onClick={() => {
                            switchProvider(p.id);
                            setProviderMenuOpen(false);
                          }}
                          className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                            active
                              ? 'bg-white/20 ring-2 ring-white/50 scale-105 shadow-lg'
                              : 'opacity-80 hover:opacity-100 hover:bg-white/10'
                          }`}
                        >
                          <img src={p.icon} alt={p.name} className="h-8 w-8 rounded-lg object-cover" />
                          {active && (
                            <span
                              className="absolute -bottom-0.5 h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: 'var(--accent-primary)' }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => handleNav('settings')}
              aria-label="Settings"
              className={`glass-pill flex h-9 w-9 items-center justify-center rounded-xl transition ${
                activeTab === 'settings' ? 'ring-1 ring-white/30 bg-white/15 text-white' : 'text-zinc-300'
              }`}
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Floating Bottom Glass Dock */}
      <nav className="fixed inset-x-0 bottom-0 z-40 px-3 pb-3 md:hidden">
        <div className="glass-panel-strong mx-auto flex max-w-md items-center justify-around rounded-2xl px-2 py-1.5">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`flex flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 text-[11px] font-medium transition ${
                  isActive ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <span style={isActive ? { color: 'var(--accent-secondary)' } : undefined}>{item.icon}</span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
};
