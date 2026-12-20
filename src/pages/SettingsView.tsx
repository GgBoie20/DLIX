import React, { useState } from 'react';
import {
  Activity,
  Check,
  Globe,
  Layers,
  Loader2,
  Palette,
  Server,
  Sliders,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { AccentTheme, AppSettings, ProviderId } from '@shared/types';
import {
  ALL_CATEGORY_TABS,
  REGION_OPTIONS,
  useApp,
} from '../context/AppContext';
import {
  clearClientApiCache,
  getApiBase,
  testBackendHealth,
} from '../lib/api';
import { assetUrl } from '../lib/assets';

const THEME_OPTIONS: Array<{ id: AccentTheme; label: string; color: string }> = [
  { id: 'dlix', label: 'DLIX 3D Glass', color: '#ff4c6d' },
  { id: 'crimson', label: 'Cinema Crimson', color: '#e50914' },
  { id: 'rose', label: 'Neon Rose', color: '#ff2a6d' },
  { id: 'cyan', label: 'Electric Cyan', color: '#0ea5e9' },
  { id: 'amber', label: 'Amber Gold', color: '#f59e0b' },
  { id: 'emerald', label: 'Neon Emerald', color: '#10b981' },
];

const PROVIDER_LIST: Array<{ id: ProviderId; name: string; desc: string; icon: string }> = [
  { id: 'moviebox', name: 'MovieBox', desc: '4K/1080p H.264 MP4 & Adaptive streams with multi-language subtitles', icon: assetUrl('assets/icons/ic_provider_moviebox.png') },
  { id: 'castle', name: 'Castle', desc: 'Fast HD streams with Hindi & regional dubs', icon: assetUrl('assets/icons/ic_provider_castle.png') },
  { id: 'pikashow', name: 'PikaShow', desc: 'Bollywood, Hollywood & Web Series with DoH CDN bypass', icon: assetUrl('assets/icons/ic_ott_pikashow.jpg') },
  { id: 'anifam', name: 'AniFam', desc: 'Dedicated Anime Sub/Dub catalog with Skip Intro', icon: assetUrl('assets/icons/ic_provider_anifam.png') },
  { id: 'mxplayer', name: 'MX Player', desc: 'Unlocked native Indian web shows & movies', icon: assetUrl('assets/icons/ic_ott_mxplayer.png') },
  { id: 'music', name: 'Music Mode', desc: 'YT Music, JioSaavn, Gaana & Karaoke Mugen', icon: assetUrl('assets/icons/ic_provider_music.webp') },
];

export const SettingsView: React.FC = () => {
  const { settings, updateSettings, switchProvider } = useApp();
  const [cacheNotice, setCacheNotice] = useState(false);

  const activeApiBase = getApiBase();
  const [apiTestStatus, setApiTestStatus] = useState<{
    testing: boolean;
    ok?: boolean;
    text?: string;
  }>({ testing: false });

  const handleTestApi = async () => {
    setApiTestStatus({ testing: true });
    const res = await testBackendHealth();
    setApiTestStatus({
      testing: false,
      ok: res.ok,
      text: res.ok
        ? `Online (${res.latencyMs}ms${res.service ? ` • ${res.service}` : ''})`
        : `Offline (${res.error || `HTTP ${res.status}`})`,
    });
  };

  const toggleCategory = (id: number) => {
    const exists = settings.categoryIds.includes(id);
    if (exists && settings.categoryIds.length <= 1) return;
    const next = exists
      ? settings.categoryIds.filter((x) => x !== id)
      : [...settings.categoryIds, id];
    updateSettings({ categoryIds: next });
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-10">
      <div>
        <h1 className="font-display text-2xl font-black text-white">Settings & Preferences</h1>
        <p className="text-xs text-zinc-400">
          Customize your streaming engine, regional catalog, playback defaults, and glass theme
        </p>
      </div>

      {/* Streaming Source */}
      <section className="glass-panel space-y-4 rounded-3xl p-5 sm:p-6">
        <div className="flex items-center gap-2 font-display text-base font-bold text-white">
          <Sparkles className="h-4 w-4" style={{ color: 'var(--accent-secondary)' }} />
          <span>Active Streaming Provider</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {PROVIDER_LIST.map((p) => {
            const active = settings.activeProvider === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => switchProvider(p.id)}
                className={`flex items-center gap-3.5 rounded-2xl p-3 text-left transition ${
                  active ? 'bg-white/15 ring-1 ring-white/25' : 'glass-pill hover:bg-white/10'
                }`}
              >
                <img src={p.icon} alt={p.name} className="h-10 w-10 rounded-xl object-cover" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-white">{p.name}</div>
                  <div className="truncate text-xs text-zinc-400">{p.desc}</div>
                </div>
                {active && <Check className="h-4 w-4 text-emerald-400" />}
              </button>
            );
          })}
        </div>
      </section>

      {/* Region & Catalog Categories */}
      <div className="grid gap-6 md:grid-cols-2">
        <section className="glass-panel space-y-4 rounded-3xl p-5 sm:p-6">
          <div className="flex items-center gap-2 font-display text-base font-bold text-white">
            <Globe className="h-4 w-4" style={{ color: 'var(--accent-secondary)' }} />
            <span>Catalog Region</span>
          </div>
          <p className="text-xs text-zinc-400">
            Select which regional catalog MovieBox routes your discovery and search requests through.
          </p>
          <select
            value={settings.regionIso}
            onChange={(e) => {
              const found = REGION_OPTIONS.find((r) => r.iso === e.target.value);
              clearClientApiCache();
              updateSettings({
                regionIso: e.target.value,
                regionCountry: found?.country ?? e.target.value,
              });
            }}
            className="glass-pill w-full rounded-xl bg-[#0e101a] px-3.5 py-2.5 text-sm font-medium text-white focus:outline-none"
          >
            {REGION_OPTIONS.map((r) => (
              <option key={r.iso} value={r.iso} className="bg-[#0e101a] text-white">
                {r.flag} {r.country} ({r.iso})
              </option>
            ))}
          </select>
        </section>

        <section className="glass-panel space-y-4 rounded-3xl p-5 sm:p-6">
          <div className="flex items-center gap-2 font-display text-base font-bold text-white">
            <Layers className="h-4 w-4" style={{ color: 'var(--accent-secondary)' }} />
            <span>Visible Home Categories</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {ALL_CATEGORY_TABS.map((cat) => {
              const enabled = settings.categoryIds.includes(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => toggleCategory(cat.id)}
                  className={`rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                    enabled ? 'accent-btn text-white' : 'glass-pill text-zinc-400'
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Playback & Subtitle Settings */}
      <section className="glass-panel space-y-5 rounded-3xl p-5 sm:p-6">
        <div className="flex items-center gap-2 font-display text-base font-bold text-white">
          <Sliders className="h-4 w-4" style={{ color: 'var(--accent-secondary)' }} />
          <span>Video Playback & Subtitles</span>
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <label className="text-xs font-semibold text-zinc-300">Preferred Stream Quality</label>
            <div className="flex flex-wrap gap-2">
              {(['Auto', '4K', '1080p', '720p', '480p', '360p'] as AppSettings['defaultQuality'][]).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => updateSettings({ defaultQuality: q })}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                    settings.defaultQuality === q ? 'accent-btn text-white' : 'glass-pill text-zinc-300'
                  }`}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-300">
              <span>Subtitle Font Size</span>
              <span className="text-white">{settings.subtitleFontSize}px</span>
            </div>
            <input
              type="range"
              min={14}
              max={28}
              value={settings.subtitleFontSize}
              onChange={(e) => updateSettings({ subtitleFontSize: Number(e.target.value) })}
              className="w-full accent-white"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-4 pt-1">
          <label className="glass-pill flex cursor-pointer items-center gap-2.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white">
            <input
              type="checkbox"
              checked={settings.skipIntroEnabled}
              onChange={(e) => updateSettings({ skipIntroEnabled: e.target.checked })}
              className="accent-rose-500"
            />
            Show Skip Intro Button
          </label>

          <label className="glass-pill flex cursor-pointer items-center gap-2.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white">
            <input
              type="checkbox"
              checked={settings.autoNextEpisode}
              onChange={(e) => updateSettings({ autoNextEpisode: e.target.checked })}
              className="accent-rose-500"
            />
            Auto-Play Next Episode
          </label>
        </div>
      </section>

      {/* Cloud Backend Status */}
      <section className="glass-panel space-y-4 rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 font-display text-base font-bold text-white">
              <Server className="h-4 w-4" style={{ color: 'var(--accent-secondary)' }} />
              <span>Cloud Streaming Backend</span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              DLIX connects directly to its cloud Node.js backend for API resolution and proxy streaming.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleTestApi()}
            disabled={apiTestStatus.testing}
            className="glass-pill flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:bg-white/15 disabled:opacity-50"
          >
            {apiTestStatus.testing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Activity className="h-3.5 w-3.5" />
            )}
            <span>Test Cloud Health</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-black/25 px-4 py-3 text-xs">
          <span className="text-zinc-400">
            Endpoint:{' '}
            <code className="text-zinc-100">
              {activeApiBase || (typeof window !== 'undefined' ? window.location.origin : 'Same Origin')}
            </code>
          </span>
          {apiTestStatus.text && (
            <span
              className={`font-semibold ${
                apiTestStatus.ok ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {apiTestStatus.text}
            </span>
          )}
        </div>
      </section>

      {/* Glass Accent Theme & Cache */}
      <div className="grid gap-6 md:grid-cols-2">
        <section className="glass-panel space-y-4 rounded-3xl p-5 sm:p-6">
          <div className="flex items-center gap-2 font-display text-base font-bold text-white">
            <Palette className="h-4 w-4" style={{ color: 'var(--accent-secondary)' }} />
            <span>Glass Accent Theme</span>
          </div>
          <div className="flex flex-wrap gap-2.5">
            {THEME_OPTIONS.map((t) => {
              const active = settings.accentTheme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => updateSettings({ accentTheme: t.id })}
                  className={`flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold ${
                    active ? 'bg-white/15 ring-1 ring-white/30 text-white' : 'glass-pill text-zinc-300'
                  }`}
                >
                  <span className="h-3.5 w-3.5 rounded-full" style={{ backgroundColor: t.color }} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="glass-panel flex flex-col justify-between space-y-4 rounded-3xl p-5 sm:p-6">
          <div>
            <div className="flex items-center gap-2 font-display text-base font-bold text-white">
              <Trash2 className="h-4 w-4 text-zinc-400" />
              <span>Performance & Cache</span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Clear cached catalog feeds if a stream link or metadata entry appears outdated.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                clearClientApiCache();
                setCacheNotice(true);
                window.setTimeout(() => setCacheNotice(false), 2500);
              }}
              className="glass-pill rounded-xl px-4 py-2 text-xs font-bold text-white hover:bg-white/15"
            >
              Clear Client Cache
            </button>
            {cacheNotice && <span className="text-xs font-semibold text-emerald-400">Cache cleared!</span>}
          </div>
        </section>
      </div>
    </div>
  );
};
