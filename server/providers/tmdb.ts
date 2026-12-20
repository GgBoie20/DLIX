import type { CastMember, EpisodeInfo, MovieSubject, OttPlatform, SeasonInfo } from '../../shared/types.js';
import { getOptimalImageUrl } from '../../shared/image.js';
import { TtlLruCache, dedupeInFlight } from '../utils/cache.js';
import { dohFetchJson } from '../utils/doh.js';
import { fetchJson } from '../utils/http.js';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_KEYS = [
  '15d2ea6d0dc1d476efbca3eba2b9bbfb',
  '3e20e76d6d210b6cb128d17d233b64dc',
  '203f18d6bdc16a8e9a1fa73a6c6da6bc',
];

let activeKeyIdx = 0;
const tmdbCache = new TtlLruCache<unknown>(300);

export const MOVIEBOX_OTT_PLATFORMS: OttPlatform[] = [
  { id: 'netflix', name: 'Netflix', icon: '/assets/icons/ic_ott_netflix.png', accentColor: '#E50914', bgGradient: 'from-red-950/70 via-[#08090f] to-[#06070d]', watchProviderId: 8, companyId: 213 },
  { id: 'prime', name: 'Prime Video', icon: '/assets/icons/ic_ott_prime.png', accentColor: '#00A8E1', bgGradient: 'from-sky-950/70 via-[#08090f] to-[#06070d]', watchProviderId: 9, companyId: 1024 },
  { id: 'hotstar', name: 'JioHotstar', icon: '/assets/icons/ic_ott_hotstar.png', accentColor: '#0B63F6', bgGradient: 'from-blue-950/70 via-[#08090f] to-[#06070d]', watchProviderId: 122 },
  { id: 'disney', name: 'Disney+', icon: '/assets/icons/ic_ott_disney.png', accentColor: '#113CCF', bgGradient: 'from-indigo-950/70 via-[#08090f] to-[#06070d]', watchProviderId: 337, companyId: 2 },
  { id: 'appletv', name: 'Apple TV+', icon: '/assets/icons/ic_ott_appletv.png', accentColor: '#E4E4E7', bgGradient: 'from-zinc-800/60 via-[#08090f] to-[#06070d]', watchProviderId: 350, networkId: 2552 },
  { id: 'hbo', name: 'HBO Max', icon: '/assets/icons/ic_ott_hbo.png', accentColor: '#9D4EDD', bgGradient: 'from-purple-950/70 via-[#08090f] to-[#06070d]', watchProviderId: 1899, networkId: 49, companyId: 174 },
  { id: 'crunchyroll', name: 'Crunchyroll', icon: '/assets/icons/ic_ott_crunchyroll.png', accentColor: '#F47521', bgGradient: 'from-orange-950/70 via-[#08090f] to-[#06070d]', watchProviderId: 283 },
  { id: 'mxplayer', name: 'MX Player', icon: '/assets/icons/ic_ott_mxplayer.png', accentColor: '#007BFF', bgGradient: 'from-blue-950/70 via-[#08090f] to-[#06070d]', watchProviderId: 515 },
  { id: 'pikashow', name: 'PikaShow', icon: '/assets/icons/ic_ott_pikashow.jpg', accentColor: '#FF2A6D', bgGradient: 'from-pink-950/70 via-[#08090f] to-[#06070d]' },
  { id: 'sonyliv', name: 'Sony LIV', icon: '/assets/icons/ic_ott_sonyliv.png', accentColor: '#8B5CF6', bgGradient: 'from-violet-950/70 via-[#08090f] to-[#06070d]', watchProviderId: 237 },
  { id: 'zee5', name: 'ZEE5', icon: '/assets/icons/ic_ott_zee5.png', accentColor: '#C026D3', bgGradient: 'from-fuchsia-950/70 via-[#08090f] to-[#06070d]', watchProviderId: 232 },
];

export const CASTLE_OTT_PLATFORMS: OttPlatform[] = [
  { id: 'netflix', name: 'Netflix', icon: '/assets/icons/ic_ott_netflix.png', accentColor: '#E50914', bgGradient: 'from-red-950/70 via-[#08090f] to-[#06070d]', castlePlatformId: 5 },
  { id: 'prime', name: 'Prime Video', icon: '/assets/icons/ic_ott_prime.png', accentColor: '#00A8E1', bgGradient: 'from-sky-950/70 via-[#08090f] to-[#06070d]', castlePlatformId: 19 },
  { id: 'hotstar', name: 'JioHotstar', icon: '/assets/icons/ic_ott_hotstar.png', accentColor: '#0B63F6', bgGradient: 'from-blue-950/70 via-[#08090f] to-[#06070d]', castlePlatformId: 22 },
  { id: 'sonyliv', name: 'Sony LIV', icon: '/assets/icons/ic_ott_sonyliv.png', accentColor: '#8B5CF6', bgGradient: 'from-violet-950/70 via-[#08090f] to-[#06070d]', castlePlatformId: 20 },
  { id: 'zee5', name: 'ZEE5', icon: '/assets/icons/ic_ott_zee5.png', accentColor: '#C026D3', bgGradient: 'from-fuchsia-950/70 via-[#08090f] to-[#06070d]', castlePlatformId: 9 },
  { id: 'mxplayer', name: 'MX Player', icon: '/assets/icons/ic_ott_mxplayer.png', accentColor: '#007BFF', bgGradient: 'from-blue-950/70 via-[#08090f] to-[#06070d]', castlePlatformId: 26 },
];

const TMDB_GENRE_NAMES: Record<number, string> = {
  28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime',
  99: 'Documentary', 18: 'Drama', 10751: 'Family', 14: 'Fantasy', 36: 'History',
  27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Sci-Fi',
  10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western',
  10759: 'Action & Adventure', 10765: 'Sci-Fi & Fantasy', 10768: 'War & Politics',
};

interface TmdbRawItem {
  id: number;
  title?: string | null;
  name?: string | null;
  original_title?: string | null;
  original_name?: string | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  overview?: string | null;
  vote_average?: number | null;
  release_date?: string | null;
  first_air_date?: string | null;
  genre_ids?: number[];
  media_type?: string;
}

interface TmdbDetailRaw extends TmdbRawItem {
  runtime?: number | null;
  episode_run_time?: number[];
  genres?: Array<{ id: number; name: string }>;
  number_of_seasons?: number | null;
  seasons?: Array<{
    season_number?: number;
    episode_count?: number;
    name?: string;
  }>;
  credits?: {
    cast?: Array<{
      name?: string;
      character?: string;
      profile_path?: string | null;
    }>;
  };
  recommendations?: {
    results?: TmdbRawItem[];
  };
}

interface TmdbSeasonRaw {
  season_number?: number;
  episodes?: Array<{
    episode_number?: number;
    name?: string;
    overview?: string;
    runtime?: number | null;
    still_path?: string | null;
  }>;
}

interface TmdbPagedResponse {
  results?: TmdbRawItem[];
}

async function tmdbRequest<T = TmdbPagedResponse>(
  endpoint: string,
  params: Record<string, string> = {},
): Promise<T | null> {
  const cacheKey = `${endpoint}|${JSON.stringify(params)}`;
  const cached = tmdbCache.get(cacheKey) as T | undefined;
  if (cached) return cached;

  return dedupeInFlight(`tmdb:${cacheKey}`, async () => {
    for (let offset = 0; offset < TMDB_KEYS.length; offset++) {
      const idx = (activeKeyIdx + offset) % TMDB_KEYS.length;
      const url = new URL(`${TMDB_BASE}/${endpoint.replace(/^\//, '')}`);
      url.searchParams.set('api_key', TMDB_KEYS[idx]);
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, v);
      }

      let res: { ok: boolean; status: number; data: T | null } | null = null;
      try {
        res = await fetchJson<T>(url.toString(), {
          timeoutMs: 7000,
          headers: { Accept: 'application/json' },
        });
      } catch {
        res = null;
      }

      // Bypass ISP DNS blocks / timeouts via DoH fallback (1.1.1.1 / 8.8.8.8)
      if (!res?.ok || !res.data) {
        try {
          const dohRes = await dohFetchJson<T>(url.toString(), {
            timeoutMs: 9000,
            headers: { Accept: 'application/json' },
          });
          res = { ok: dohRes.ok, status: dohRes.status, data: dohRes.data };
        } catch {
          res = null;
        }
      }

      if (res?.ok && res.data) {
        activeKeyIdx = idx;
        tmdbCache.set(cacheKey, res.data, 10 * 60 * 1000);
        return res.data;
      }
      // Don't burn through keys on 400/404 validation errors
      if (res?.status === 400 || res?.status === 404) return null;
    }
    return null;
  });
}

function mapTmdbItem(item: TmdbRawItem, forcedIsTv?: boolean): MovieSubject | null {
  const title = (item.title ?? item.name ?? item.original_title ?? item.original_name ?? '').trim();
  if (!title || title === 'null' || !item.poster_path) return null;

  const isTv = forcedIsTv ?? item.media_type === 'tv';
  const dateStr = (item.release_date || item.first_air_date || '').trim();
  const year = dateStr.length >= 4 ? dateStr.slice(0, 4) : null;
  const rating = item.vote_average && item.vote_average > 0 ? item.vote_average.toFixed(1) : null;

  return {
    id: `tmdb_${item.id}`,
    name: title,
    poster: getOptimalImageUrl(`https://image.tmdb.org/t/p/w500${item.poster_path}`, 360),
    backdrop: item.backdrop_path
      ? getOptimalImageUrl(`https://image.tmdb.org/t/p/w1280${item.backdrop_path}`, 1080)
      : undefined,
    description: item.overview?.trim() || '',
    rating,
    year,
    genres: (item.genre_ids ?? []).map((id) => TMDB_GENRE_NAMES[id]).filter(Boolean),
    isTvShow: isTv,
    totalSeasons: 1,
    duration: null,
    cast: [],
    dubs: [],
    seasonList: [],
    resourceDetectors: [],
    provider: 'tmdb',
  };
}

function buildDiscoverParams(platform: OttPlatform, isTv: boolean, extra: Record<string, string> = {}): Record<string, string> {
  const params: Record<string, string> = {
    sort_by: 'popularity.desc',
    include_adult: 'false',
    page: '1',
    ...extra,
  };

  if (platform.watchProviderId) {
    params.with_watch_providers = String(platform.watchProviderId);
    params.watch_region = ['hotstar', 'sonyliv', 'zee5', 'mxplayer'].includes(platform.id) ? 'IN' : 'US';
  }
  // Fix from Android bug: TMDB `discover/movie` ignores `with_networks`; only send `with_networks` on TV and use `with_companies` on movies!
  if (isTv && platform.networkId) {
    params.with_networks = String(platform.networkId);
  } else if (!isTv && platform.companyId) {
    params.with_companies = String(platform.companyId);
  }
  return params;
}

export async function getTmdbOttHubData(platformId: string) {
  const platform = MOVIEBOX_OTT_PLATFORMS.find((p) => p.id === platformId) ?? MOVIEBOX_OTT_PLATFORMS[0];
  const todayIso = new Date().toISOString().slice(0, 10);

  const [moviesRes, showsRes, recentRes, popularRes, actionRes, comedyRes, dramaRes, thrillerRes] =
    await Promise.all([
      tmdbRequest('discover/movie', buildDiscoverParams(platform, false)),
      tmdbRequest('discover/tv', buildDiscoverParams(platform, true)),
      tmdbRequest(
        'discover/movie',
        buildDiscoverParams(platform, false, {
          sort_by: 'primary_release_date.desc',
          'primary_release_date.lte': todayIso,
          'vote_count.gte': '20',
        }),
      ),
      tmdbRequest('discover/tv', buildDiscoverParams(platform, true, { sort_by: 'vote_average.desc', 'vote_count.gte': '100' })),
      tmdbRequest('discover/movie', buildDiscoverParams(platform, false, { with_genres: '28' })),
      tmdbRequest('discover/movie', buildDiscoverParams(platform, false, { with_genres: '35' })),
      tmdbRequest('discover/tv', buildDiscoverParams(platform, true, { with_genres: '18' })),
      tmdbRequest('discover/movie', buildDiscoverParams(platform, false, { with_genres: '53' })),
    ]);

  const mapList = (res: TmdbPagedResponse | null, isTv: boolean) =>
    (res?.results ?? []).map((item) => mapTmdbItem(item, isTv)).filter((x): x is MovieSubject => x !== null);

  return {
    platform,
    topMovies: mapList(moviesRes, false),
    topShows: mapList(showsRes, true),
    recentMovies: mapList(recentRes, false),
    popularShows: mapList(popularRes, true),
    action: mapList(actionRes, false),
    comedy: mapList(comedyRes, false),
    drama: mapList(dramaRes, true),
    thriller: mapList(thrillerRes, false),
  };
}

export async function searchTmdb(query: string, animeOnly = false): Promise<MovieSubject[]> {
  if (!query.trim()) return [];
  const [movRes, tvRes] = await Promise.all([
    tmdbRequest('search/movie', { query, include_adult: 'false', page: '1' }),
    tmdbRequest('search/tv', { query, include_adult: 'false', page: '1' }),
  ]);
  const combined = [
    ...(movRes?.results ?? []).map((r) => mapTmdbItem(r, false)),
    ...(tvRes?.results ?? []).map((r) => mapTmdbItem(r, true)),
  ].filter((x): x is MovieSubject => x !== null);

  if (animeOnly) {
    return combined.filter((item) => item.genres.includes('Animation'));
  }
  return combined;
}

export async function searchTmdbSuggestions(query: string, animeOnly = false): Promise<string[]> {
  const results = await searchTmdb(query, animeOnly);
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const r of results) {
    const k = r.name.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      titles.push(r.name);
      if (titles.length >= 12) break;
    }
  }
  return titles;
}

export async function searchTmdbPosterFallback(title: string): Promise<string | null> {
  if (!title.trim()) return null;
  const multi = await tmdbRequest('search/multi', { query: title, include_adult: 'false', page: '1' });
  const hit = (multi?.results ?? []).find((r) => Boolean(r.poster_path));
  return hit?.poster_path ? getOptimalImageUrl(`https://image.tmdb.org/t/p/w500${hit.poster_path}`, 360) : null;
}

export async function getTmdbDetailMeta(
  rawId: string,
  isTvHint?: boolean,
): Promise<{ detail: MovieSubject | null; recommendations: MovieSubject[] }> {
  const cleanId = rawId.replace(/^tmdb_(?:tv_|movie_)?/i, '').trim();
  if (!cleanId || !/^\d+$/.test(cleanId)) {
    return { detail: null, recommendations: [] };
  }

  const order: Array<'movie' | 'tv'> = /^tmdb_tv_/i.test(rawId)
    ? ['tv', 'movie']
    : /^tmdb_movie_/i.test(rawId)
      ? ['movie', 'tv']
      : isTvHint
        ? ['tv', 'movie']
        : ['movie', 'tv'];

  let mediaType: 'movie' | 'tv' = order[0];
  let detailRaw: TmdbDetailRaw | null = null;

  for (const kind of order) {
    const res = await tmdbRequest<TmdbDetailRaw>(`${kind}/${cleanId}`, {
      append_to_response: 'credits,recommendations',
    });
    if (res?.id) {
      mediaType = kind;
      detailRaw = res;
      break;
    }
  }

  if (!detailRaw) {
    return { detail: null, recommendations: [] };
  }

  const base = mapTmdbItem(detailRaw, mediaType === 'tv');
  if (!base) {
    return { detail: null, recommendations: [] };
  }

  const genres = (detailRaw.genres ?? []).map((g) => g.name).filter(Boolean);
  const cast: CastMember[] = (detailRaw.credits?.cast ?? [])
    .slice(0, 12)
    .map((c): CastMember | null => {
      const name = c.name?.trim();
      if (!name) return null;
      return {
        name,
        role: c.character?.trim() || 'Cast',
        avatar: c.profile_path ? getOptimalImageUrl(`https://image.tmdb.org/t/p/w185${c.profile_path}`, 185) : '',
      };
    })
    .filter((x): x is CastMember => x !== null);

  const runtimeMin = detailRaw.runtime || detailRaw.episode_run_time?.[0];
  const duration = runtimeMin && runtimeMin > 0 ? `${runtimeMin} min` : base.duration;

  const seasonList: SeasonInfo[] = [];
  if (mediaType === 'tv') {
    const validSeasons = (detailRaw.seasons ?? []).filter(
      (s) => Number(s.season_number ?? 0) > 0 && Number(s.episode_count ?? 0) > 0,
    );
    // Fetch rich episode names & stills for the first 3 seasons concurrently; synthesize Episode 1..N for any additional seasons
    const loadedSeasons = await Promise.all(
      validSeasons.slice(0, 15).map(async (s, idx): Promise<SeasonInfo> => {
        const sNum = Number(s.season_number ?? idx + 1);
        const epCount = Math.min(Number(s.episode_count ?? 0), 200);
        let episodeList: EpisodeInfo[] = [];

        if (idx < 3) {
          const sData = await tmdbRequest<TmdbSeasonRaw>(`tv/${cleanId}/season/${sNum}`);
          if (sData?.episodes?.length) {
            episodeList = sData.episodes.map((ep, epIdx) => {
              const epNum = Number(ep.episode_number ?? epIdx + 1) || epIdx + 1;
              return {
                episode: epNum,
                title: ep.name?.trim() || `Episode ${epNum}`,
                duration: ep.runtime && ep.runtime > 0 ? `${ep.runtime} min` : duration || '45 min',
                stillPath: ep.still_path
                  ? getOptimalImageUrl(`https://image.tmdb.org/t/p/w500${ep.still_path}`, 360)
                  : base.backdrop || base.poster,
              };
            });
          }
        }

        if (episodeList.length === 0) {
          episodeList = Array.from({ length: epCount }, (_, epIdx) => ({
            episode: epIdx + 1,
            title: `Episode ${epIdx + 1}`,
            duration: duration || '45 min',
            stillPath: base.backdrop || base.poster,
          }));
        }

        return {
          season: sNum,
          episodeList,
          resolutions: [1080, 720, 480],
          resolutionEpCounts: {},
        };
      }),
    );
    seasonList.push(...loadedSeasons.sort((a, b) => a.season - b.season));
  }

  const recommendations = (detailRaw.recommendations?.results ?? [])
    .map((item) => mapTmdbItem(item, item.media_type ? item.media_type === 'tv' : mediaType === 'tv'))
    .filter((x): x is MovieSubject => x !== null)
    .slice(0, 15);

  return {
    detail: {
      ...base,
      genres: genres.length > 0 ? genres : base.genres,
      duration,
      cast,
      totalSeasons: Math.max(detailRaw.number_of_seasons ?? 1, seasonList.length, 1),
      seasonList,
    },
    recommendations,
  };
}
