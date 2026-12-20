import type {
  CountryItem,
  HomeFeedResponse,
  LiveChannelPlayData,
  MovieSubject,
  MusicBrowseItem,
  MusicHomeSection,
  MusicLyrics,
  MusicPlaylist,
  MusicSource,
  OttPlatform,
  PlayInfo,
  ProviderId,
  RankingCategory,
  UnifiedChannel,
} from '@shared/types';
import { TtlLruCache } from './clientCache';

const clientCache = new TtlLruCache<unknown>(250);
const DEFAULT_API_BASE = ((import.meta.env?.VITE_API_BASE as string | undefined) ?? '').replace(/\/+$/, '');
const LS_API_BASE_KEY = 'dlix_api_base_override';
const LS_STREAM_RELAY_KEY = 'dlix_stream_relay_base';

function normalizeUrlBase(raw?: string | null): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, ''));
    }
  } catch {
    // invalid URL ignored
  }
  return '';
}

export function getDefaultApiBase(): string {
  return DEFAULT_API_BASE;
}

export function getApiBase(): string {
  if (typeof window === 'undefined') return DEFAULT_API_BASE;
  try {
    const stored = normalizeUrlBase(localStorage.getItem(LS_API_BASE_KEY));
    return stored || DEFAULT_API_BASE;
  } catch {
    return DEFAULT_API_BASE;
  }
}

export function setApiBaseOverride(rawUrl: string): string {
  const normalized = normalizeUrlBase(rawUrl);
  if (typeof window !== 'undefined') {
    try {
      if (!normalized || normalized === DEFAULT_API_BASE) {
        localStorage.removeItem(LS_API_BASE_KEY);
      } else {
        localStorage.setItem(LS_API_BASE_KEY, normalized);
      }
    } catch {
      // ignore storage errors
    }
  }
  clientCache.clear();
  return normalized || DEFAULT_API_BASE;
}

export function getStreamRelayBase(): string {
  if (typeof window === 'undefined') return '';
  try {
    return normalizeUrlBase(localStorage.getItem(LS_STREAM_RELAY_KEY));
  } catch {
    return '';
  }
}

export function setStreamRelayBase(rawUrl: string): string {
  const normalized = normalizeUrlBase(rawUrl);
  if (typeof window !== 'undefined') {
    try {
      if (!normalized) {
        localStorage.removeItem(LS_STREAM_RELAY_KEY);
      } else {
        localStorage.setItem(LS_STREAM_RELAY_KEY, normalized);
      }
    } catch {
      // ignore storage errors
    }
  }
  clientCache.clear();
  return normalized;
}

export async function testBackendHealth(baseOverride?: string): Promise<{
  ok: boolean;
  status: number;
  latencyMs: number;
  service?: string;
  error?: string;
}> {
  const base = baseOverride !== undefined ? normalizeUrlBase(baseOverride) : getApiBase();
  const target = base ? `${base}/api/health` : '/api/health';
  const t0 = performance.now();
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(10000) });
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    const json = (await res.json().catch(() => null)) as { ok?: boolean; service?: string } | null;
    if (res.ok && json?.ok) {
      return { ok: true, status: res.status, latencyMs, service: json.service };
    }
    return {
      ok: false,
      status: res.status,
      latencyMs,
      error: `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      error: err instanceof Error ? err.message : 'Unreachable',
    };
  }
}

export async function testStreamRelayHealth(relayUrl: string): Promise<{
  ok: boolean;
  status: number;
  latencyMs: number;
  error?: string;
}> {
  const base = normalizeUrlBase(relayUrl);
  if (!base) {
    return { ok: false, status: 0, latencyMs: 0, error: 'Enter a valid https:// Worker URL' };
  }
  const t0 = performance.now();
  try {
    const res = await fetch(`${base}/`, { signal: AbortSignal.timeout(8000) });
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    if (res.ok) return { ok: true, status: res.status, latencyMs };
    return { ok: false, status: res.status, latencyMs, error: `HTTP ${res.status}` };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      error: err instanceof Error ? err.message : 'Unreachable',
    };
  }
}

function rewriteProxyString(value: string, apiBase: string, streamRelayBase: string): string {
  if (!value.startsWith('/api/')) return value;

  if (streamRelayBase && value.startsWith('/api/proxy/stream')) {
    try {
      const parsed = new URL(value, 'https://local.host');
      const targetUrl = parsed.searchParams.get('u') ?? '';
      if (targetUrl) {
        const targetHost = new URL(targetUrl).hostname.toLowerCase();
        if (/(?:^|\.)hakunaymatata\.com$/i.test(targetHost)) {
          return `${streamRelayBase}${parsed.search}`;
        }
      }
    } catch {
      // fall through to standard apiBase prefixing
    }
  }

  return apiBase ? `${apiBase}${value}` : value;
}

function prefixProxyUrls<T>(value: T): T {
  const apiBase = getApiBase();
  const streamRelayBase = getStreamRelayBase();
  if ((!apiBase && !streamRelayBase) || value == null) return value;
  if (typeof value === 'string') {
    return rewriteProxyString(value, apiBase, streamRelayBase) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => prefixProxyUrls(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = prefixProxyUrls(v);
    }
    return out as T;
  }
  return value;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const apiBase = getApiBase();
  const targetUrl = apiBase && url.startsWith('/api') ? `${apiBase}${url}` : url;
  const res = await fetch(targetUrl, init);
  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    if (!contentType.includes('application/json') && res.status === 404) {
      throw new Error(
        'Streaming backend API is not reachable on this static host. Configure your Backend API URL in Settings, set VITE_API_BASE, or run locally with `npm start`.',
      );
    }
    const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error((body as { error?: string }).error || `Request failed (${res.status})`);
  }
  if (!contentType.includes('application/json')) {
    throw new Error(
      'Streaming backend API returned non-JSON output. Check your Backend API URL in Settings or ensure the Node server is running.',
    );
  }
  const data = (await res.json()) as T;
  return prefixProxyUrls(data);
}

export function clearClientApiCache(): void {
  clientCache.clear();
}

export async function fetchHomeFeed(
  provider: ProviderId,
  categoryId: number,
  region: string,
  signal?: AbortSignal,
  force = false,
): Promise<HomeFeedResponse> {
  const key = `home:${provider}:${categoryId}:${region}`;
  if (!force) {
    const hit = clientCache.get(key) as HomeFeedResponse | undefined;
    if (hit) return hit;
  }
  const data = await apiFetch<HomeFeedResponse>(
    `/api/home?provider=${encodeURIComponent(provider)}&categoryId=${categoryId}&region=${encodeURIComponent(region)}`,
    { signal },
  );
  if (data.sections.length || data.items.length) {
    clientCache.set(key, data, 5 * 60 * 1000);
  }
  return data;
}

export async function fetchCatalogPage(params: {
  provider: ProviderId;
  deepLink?: string;
  rankingListId?: string;
  categoryType?: string;
  page?: number;
  region?: string;
}): Promise<{ items: MovieSubject[]; categories: RankingCategory[] }> {
  const qs = new URLSearchParams({
    provider: params.provider,
    deepLink: params.deepLink ?? '',
    rankingListId: params.rankingListId ?? '',
    page: String(params.page ?? 1),
    region: params.region ?? 'IN',
  });
  if (params.categoryType) qs.set('categoryType', params.categoryType);
  return apiFetch(`/api/catalog?${qs.toString()}`);
}

export async function fetchOttPlatforms(provider: ProviderId): Promise<OttPlatform[]> {
  const key = `ottPlatforms:${provider}`;
  const hit = clientCache.get(key) as OttPlatform[] | undefined;
  if (hit) return hit;
  const list = await apiFetch<OttPlatform[]>(`/api/ott/platforms?provider=${encodeURIComponent(provider)}`);
  clientCache.set(key, list, 30 * 60 * 1000);
  return list;
}

export interface OttHubResponse {
  platform: OttPlatform;
  topMovies: MovieSubject[];
  topShows: MovieSubject[];
  recentMovies: MovieSubject[];
  popularShows: MovieSubject[];
  action: MovieSubject[];
  comedy: MovieSubject[];
  drama: MovieSubject[];
  thriller: MovieSubject[];
}

export async function fetchOttHub(platformId: string, provider: ProviderId, signal?: AbortSignal): Promise<OttHubResponse> {
  const key = `ottHub:${provider}:${platformId}`;
  const hit = clientCache.get(key) as OttHubResponse | undefined;
  if (hit) return hit;
  const data = await apiFetch<OttHubResponse>(
    `/api/ott/hub/${encodeURIComponent(platformId)}?provider=${encodeURIComponent(provider)}`,
    { signal },
  );
  clientCache.set(key, data, 10 * 60 * 1000);
  return data;
}

export async function searchContent(
  query: string,
  provider: ProviderId,
  region: string,
  page = 1,
  ottId?: string,
  signal?: AbortSignal,
): Promise<MovieSubject[]> {
  const qs = new URLSearchParams({
    q: query,
    provider,
    region,
    page: String(page),
  });
  if (ottId) qs.set('ottId', ottId);
  const res = await apiFetch<{ items: MovieSubject[] }>(`/api/search?${qs.toString()}`, { signal });
  return res.items;
}

export async function fetchSearchSuggestions(
  query: string,
  provider: ProviderId,
  region: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const qs = new URLSearchParams({ q: query, provider, region });
  const res = await apiFetch<{ suggestions: string[] }>(`/api/search/suggestions?${qs.toString()}`, { signal });
  return res.suggestions;
}

export async function fetchTitleDetail(
  subjectId: string,
  provider: ProviderId,
  region: string,
  titleHint?: string,
  signal?: AbortSignal,
): Promise<{ detail: MovieSubject | null; recommendations: MovieSubject[] }> {
  const key = `detail:${subjectId}:${provider}:${region}`;
  const hit = clientCache.get(key) as { detail: MovieSubject | null; recommendations: MovieSubject[] } | undefined;
  if (hit) return hit;
  const qs = new URLSearchParams({ provider, region });
  if (titleHint) qs.set('title', titleHint);
  const data = await apiFetch<{ detail: MovieSubject | null; recommendations: MovieSubject[] }>(
    `/api/detail/${encodeURIComponent(subjectId)}?${qs.toString()}`,
    { signal },
  );
  if (data.detail) clientCache.set(key, data, 10 * 60 * 1000);
  return data;
}

export async function fetchPlayInfo(params: {
  subjectId: string;
  provider: ProviderId;
  region: string;
  season?: number;
  episode?: number;
  resourceId?: string;
  titleHint?: string;
  signal?: AbortSignal;
}): Promise<PlayInfo> {
  const qs = new URLSearchParams({
    provider: params.provider,
    region: params.region,
    season: String(params.season ?? 1),
    episode: String(params.episode ?? 1),
  });
  if (params.resourceId) qs.set('resourceId', params.resourceId);
  if (params.titleHint) qs.set('title', params.titleHint);

  return apiFetch<PlayInfo>(`/api/play/${encodeURIComponent(params.subjectId)}?${qs.toString()}`, {
    signal: params.signal,
  });
}

// ==================== LIVE TV ====================
export async function fetchLiveCountries(): Promise<CountryItem[]> {
  const hit = clientCache.get('live:countries') as CountryItem[] | undefined;
  if (hit) return hit;
  const res = await apiFetch<{ countries: CountryItem[] }>('/api/livetv/countries');
  clientCache.set('live:countries', res.countries, 60 * 60 * 1000);
  return res.countries;
}

export async function fetchLiveChannels(country: string, force = false, signal?: AbortSignal): Promise<UnifiedChannel[]> {
  const key = `live:ch:${country}`;
  if (!force) {
    const hit = clientCache.get(key) as UnifiedChannel[] | undefined;
    if (hit) return hit;
  }
  const res = await apiFetch<{ channels: UnifiedChannel[] }>(
    `/api/livetv/channels?country=${encodeURIComponent(country)}&force=${force ? '1' : '0'}`,
    { signal },
  );
  if (res.channels.length) clientCache.set(key, res.channels, 30 * 60 * 1000);
  return res.channels;
}

export async function resolveLiveChannel(channel: UnifiedChannel): Promise<LiveChannelPlayData> {
  return apiFetch<LiveChannelPlayData>('/api/livetv/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(channel),
  });
}

// ==================== MUSIC ====================
export async function fetchMusicHome(source: MusicSource, signal?: AbortSignal): Promise<MusicHomeSection[]> {
  const key = `music:home:${source}`;
  const hit = clientCache.get(key) as MusicHomeSection[] | undefined;
  if (hit) return hit;
  const res = await apiFetch<{ sections: MusicHomeSection[] }>(
    `/api/music/home?source=${encodeURIComponent(source)}`,
    { signal },
  );
  if (res.sections.length) clientCache.set(key, res.sections, 10 * 60 * 1000);
  return res.sections;
}

export async function searchMusicApi(source: MusicSource, query: string, signal?: AbortSignal): Promise<MusicBrowseItem[]> {
  const res = await apiFetch<{ items: MusicBrowseItem[] }>(
    `/api/music/search?source=${encodeURIComponent(source)}&q=${encodeURIComponent(query)}`,
    { signal },
  );
  return res.items;
}

export async function fetchMusicPlaylist(source: MusicSource, id: string, isAlbum = false): Promise<MusicPlaylist | null> {
  const res = await apiFetch<{ playlist: MusicPlaylist | null }>(
    `/api/music/playlist?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&isAlbum=${isAlbum ? '1' : '0'}`,
  );
  return res.playlist;
}

export async function resolveMusicStream(source: MusicSource, id: string): Promise<string | null> {
  const res = await apiFetch<{ streamUrl: string | null }>(
    `/api/music/stream?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`,
  );
  return res.streamUrl;
}

export async function fetchLyrics(title: string, artist: string, durationSec: number): Promise<MusicLyrics | null> {
  const qs = new URLSearchParams({
    title,
    artist,
    duration: String(Math.round(durationSec)),
  });
  const res = await apiFetch<{ lyrics: MusicLyrics | null }>(`/api/music/lyrics?${qs.toString()}`);
  return res.lyrics;
}
