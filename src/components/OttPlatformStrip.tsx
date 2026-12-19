import React from 'react';
import type { OttPlatform } from '@shared/types';
import { assetUrl } from '../lib/assets';

export const OttPlatformStrip: React.FC<{
  platforms: OttPlatform[];
  onSelect: (platform: OttPlatform) => void;
}> = ({ platforms, onSelect }) => {
  if (!platforms.length) return null;

  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-semibold uppercase tracking-widest text-zinc-400">
          OTT Streaming Hubs
        </span>
      </div>

      <div className="no-scrollbar flex items-center gap-3 overflow-x-auto pb-1">
        {platforms.map((platform) => (
          <button
            key={platform.id}
            type="button"
            onClick={() => onSelect(platform)}
            className="glass-panel group flex shrink-0 items-center gap-2.5 rounded-2xl p-2 pr-3.5 transition-all hover:-translate-y-0.5 hover:border-white/25 hover:bg-white/10"
          >
            <img
              src={assetUrl(platform.icon)}
              alt={platform.name}
              className="h-10 w-10 rounded-xl object-cover shadow-md transition group-hover:scale-105"
            />
            <span className="text-xs font-semibold text-zinc-200 group-hover:text-white">
              {platform.name}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
};
