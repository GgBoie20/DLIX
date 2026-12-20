import type {
  CastMember,
  CategorySection,
  EpisodeInfo,
  MovieSubject,
  PlayInfo,
  StreamItem,
  SubtitleItem,
} from '../../shared/types.js';
import { TtlLruCache, dedupeInFlight } from '../utils/cache.js';
import { fetchJson } from '../utils/http.js';
import { buildStreamProxyUrl } from '../utils/proxy.js';
import { annotateProviderPlayInfo } from '../utils/playbackResolver.js';

const ANIFAM_BASE = 'https://anifam.net';
const anifamCache = new TtlLruCache<unknown>(300);

const ANIFAM_HEADERS = {
  Accept: 'application/json',
  'x-app-version': '20',
  'x-app-platform': 'android',
  'User-Agent': 'okhttp/4.12.0',
};

interface AniFamRawAnime {
  id: number;
  title?: string;
  name?: string;
  title_jp?: string;
  poster?: string;
  banner?: string;
  type?: string;
  sub?: number;
  dub?: number;
  eps?: number;
  rating?: string;
  duration?: string;
  status?: string;
  score?: number;
  synopsis?: string;
  genres?: Array<{ id: number; slug: string; name: string }>;
  characters?: Array<{ name?: string; role?: string; image?: string }>;
  recommended?: AniFamRawAnime[];
  related?: AniFamRawAnime[];
}

interface AniFamHomeRaw {
  spotlight?: AniFamRawAnime[];
  trending?: AniFamRawAnime[];
  latest?: AniFamRawAnime[];
  new_releases?: AniFamRawAnime[];
  top_airing?: AniFamRawAnime[];
  most_popular?: AniFamRawAnime[];
  completed?: AniFamRawAnime[];
  top_movies?: AniFamRawAnime[];
}

interface AniFamEpisodeRaw {
  id: number;
  number?: number;
  title?: string;
  has_sub?: boolean | number | string;
  has_dub?: boolean | number | string;
}

interface AniFamPlaySourceRaw {
  server?: string;
  server_id?: number;
  url?: string;
  media_headers?: Record<string, string>;
  qualities?: Array<{ height?: number }>;
  subtitles?: Array<{ lang?: string; label?: string; url?: string }>;
  skip?: { intro?: number[]; outro?: number[] };
}

function resolveAniFamImg(path?: string | null): string {
  if (!path) return '';
  if (path.includes('default.jpg')) return '';
  if (path.startsWith('http')) return path;
  return `${ANIFAM_BASE}${path}`;
}

function mapAniFamItem(item: AniFamRawAnime): MovieSubject {
  const dubs: string[] = [];
  if ((item.sub ?? 0) > 0) dubs.push('Sub');
  if ((item.dub ?? 0) > 0) dubs.push('Dub');
  if (!dubs.length) dubs.push('Sub');

  const displayName = item.title?.trim() || item.name?.trim() || item.title_jp?.trim() || `Anime #${item.id}`;
  const poster = resolveAniFamImg(item.poster);
  const backdrop = resolveAniFamImg(item.banner) || poster;
  const score = item.score && item.score > 0 ? item.score.toFixed(1) : null;

  const genres = item.genres?.length
    ? item.genres.map((g) => g.name)
    : [item.type, item.status].filter((x): x is string => Boolean(x && x.trim()));

  const cast: CastMember[] = (item.characters ?? []).map((c) => ({
    name: c.name?.trim() || 'Unknown',
    role: c.role?.trim() || 'Character',
    avatar: resolveAniFamImg(c.image),
  }));

  return {
    id: `anifam_${item.id}`,
    name: displayName,
    poster,
    backdrop,
    description: item.synopsis?.trim() || '',
    rating: score,
    year: item.type || 'Anime',
    genres,
    isTvShow: item.type?.toLowerCase() !== 'movie',
    totalSeasons: 1,
    duration: item.duration || null,
    cast,
    dubs,
    seasonList: [],
    resourceDetectors: [
      { resourceId: 'sub', name: 'Subbed (Japanese)' },
      ...((item.dub ?? 0) > 0 ? [{ resourceId: 'dub', name: 'English Dub' }] : []),
    ],
    provider: 'anifam',
  };
}

export async function getAniFamHomeSections(): Promise<CategorySection[]> {
  const cached = anifamCache.get('home') as CategorySection[] | undefined;
  if (cached) return cached;

  return dedupeInFlight('anifam:home', async () => {
    const { ok, data } = await fetchJson<AniFamHomeRaw>(`${ANIFAM_BASE}/api/v1/app/home`, {
      timeoutMs: 12000,
      headers: ANIFAM_HEADERS,
    });
    if (!ok || !data) return [];

    const makeSection = (title: string, type: string, list: AniFamRawAnime[] = [], deepLink = ''): CategorySection => ({
      title,
      type,
      items: list.map(mapAniFamItem),
      deepLink,
      rankingListId: '',
    });

    const sections: CategorySection[] = [
      makeSection('Spotlight', 'BANNER', data.spotlight),
      makeSection('Trending Anime', 'SUBJECTS_MOVIE', data.trending, 'anifam://browse?sort=trending'),
      makeSection('Latest Episodes', 'SUBJECTS_MOVIE', data.latest, 'anifam://browse?sort=latest'),
      makeSection('Top Airing', 'SUBJECTS_MOVIE', data.top_airing, 'anifam://browse?status=airing'),
      makeSection('Most Popular', 'SUBJECTS_MOVIE', data.most_popular, 'anifam://browse?sort=popular'),
      makeSection('New Releases', 'SUBJECTS_MOVIE', data.new_releases, 'anifam://browse?sort=newest'),
      makeSection('Top Movies', 'SUBJECTS_MOVIE', data.top_movies, 'anifam://browse?type=movie'),
      makeSection('Completed Series', 'SUBJECTS_MOVIE', data.completed, 'anifam://browse?status=completed'),
    ].filter((s) => s.items.length > 0);

    anifamCache.set('home', sections, 5 * 60 * 1000);
    return sections;
  });
}

export async function browseAniFam(params: {
  type?: string;
  sort?: string;
  status?: string;
  genre?: string;
  page?: number;
}): Promise<MovieSubject[]> {
  const url = new URL(`${ANIFAM_BASE}/api/v1/app/browse`);
  if (params.type) url.searchParams.set('type', params.type);
  if (params.sort) url.searchParams.set('sort', params.sort);
  if (params.status) url.searchParams.set('status', params.status);
  if (params.genre) url.searchParams.set('genre', params.genre);
  url.searchParams.set('page', String(params.page ?? 1));

  const cacheKey = `browse:${url.search}`;
  const cached = anifamCache.get(cacheKey) as MovieSubject[] | undefined;
  if (cached) return cached;

  const { ok, data } = await fetchJson<{ data?: AniFamRawAnime[] }>(url.toString(), {
    timeoutMs: 12000,
    headers: ANIFAM_HEADERS,
  });
  if (!ok || !data?.data) return [];
  const mapped = data.data.map(mapAniFamItem);
  anifamCache.set(cacheKey, mapped, 5 * 60 * 1000);
  return mapped;
}

export async function searchAniFam(query: string, page = 1): Promise<MovieSubject[]> {
  if (!query.trim()) return [];
  const url = `${ANIFAM_BASE}/api/v1/app/search?q=${encodeURIComponent(query.trim())}&page=${page}`;
  const { ok, data } = await fetchJson<{ data?: AniFamRawAnime[] }>(url, {
    timeoutMs: 10000,
    headers: ANIFAM_HEADERS,
  });
  if (!ok || !data?.data) return [];
  return data.data.map(mapAniFamItem);
}

export async function getAniFamDetail(subjectId: string): Promise<{
  detail: MovieSubject | null;
  recommendations: MovieSubject[];
}> {
  const cleanId = Number(subjectId.replace(/^anifam_/, ''));
  if (!Number.isFinite(cleanId)) return { detail: null, recommendations: [] };

  const cacheKey = `detail:${cleanId}`;
  const cached = anifamCache.get(cacheKey) as { detail: MovieSubject; recommendations: MovieSubject[] } | undefined;
  if (cached) return cached;

  return dedupeInFlight(`anifam:detail:${cleanId}`, async () => {
    const [detailRes, epsRes] = await Promise.all([
      fetchJson<AniFamRawAnime>(`${ANIFAM_BASE}/api/v1/app/anime/${cleanId}`, {
        timeoutMs: 12000,
        headers: ANIFAM_HEADERS,
      }),
      fetchJson<{ data?: AniFamEpisodeRaw[] }>(`${ANIFAM_BASE}/api/v1/app/anime/${cleanId}/episodes`, {
        timeoutMs: 12000,
        headers: ANIFAM_HEADERS,
      }),
    ]);

    if (!detailRes.ok || !detailRes.data) {
      return { detail: null, recommendations: [] };
    }

    const baseSubject = mapAniFamItem(detailRes.data);
    const episodes: EpisodeInfo[] = (epsRes.data?.data ?? []).map((ep) => ({
      episode: Math.max(1, Math.round(ep.number ?? 1)),
      title: ep.title?.trim() || `Episode ${Math.round(ep.number ?? 1)}`,
      duration: baseSubject.duration || '24 min',
      stillPath: baseSubject.backdrop || baseSubject.poster,
      episodeId: String(ep.id),
    }));

    const detail: MovieSubject = {
      ...baseSubject,
      seasonList: [
        {
          season: 1,
          episodeList: episodes,
          resolutions: [1080, 720, 480],
          resolutionEpCounts: {},
        },
      ],
    };

    const recommendations = [...(detailRes.data.recommended ?? []), ...(detailRes.data.related ?? [])]
      .slice(0, 15)
      .map(mapAniFamItem);

    const payload = { detail, recommendations };
    anifamCache.set(cacheKey, payload, 10 * 60 * 1000);
    return payload;
  });
}

export async function getAniFamPlayInfo(
  subjectId: string,
  episodeNumber = 1,
  resourceId?: string,
): Promise<PlayInfo> {
  const { detail } = await getAniFamDetail(subjectId);
  const episodes = detail?.seasonList[0]?.episodeList ?? [];
  const ep = episodes.find((e) => e.episode === episodeNumber) ?? episodes[0];
  if (!ep?.episodeId) return { streamList: [], subTitleList: [] };

  const epId = Number(ep.episodeId);
  const preferredTrack = resourceId === 'dub' ? 'dub' : 'sub';

  const { ok, data } = await fetchJson<{
    sources?: AniFamPlaySourceRaw[];
  }>(`${ANIFAM_BASE}/api/v1/app/episodes/${epId}/play`, {
    method: 'POST',
    timeoutMs: 12000,
    headers: { ...ANIFAM_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({ track: preferredTrack }),
  });

  if (!ok || !data?.sources?.length) return { streamList: [], subTitleList: [] };

  // Resolve sources without url concurrently instead of duplicate sequential resolve loops
  const resolvedSources = await Promise.all(
    data.sources.slice(0, 4).map(async (src): Promise<AniFamPlaySourceRaw | null> => {
      if (src.url) return src;
      if (!src.server_id) return null;
      const res = await fetchJson<AniFamPlaySourceRaw>(`${ANIFAM_BASE}/api/v1/app/episodes/${epId}/resolve`, {
        method: 'POST',
        timeoutMs: 10000,
        headers: { ...ANIFAM_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ server_id: src.server_id, track: preferredTrack }),
      });
      return res.ok && res.data?.url ? res.data : null;
    }),
  );

  const streamList: StreamItem[] = [];
  const subTitleList: SubtitleItem[] = [];
  let skipIntroStartSec: number | null = null;
  let skipIntroEndSec: number | null = null;
  let skipOutroStartSec: number | null = null;
  let skipOutroEndSec: number | null = null;

  for (const src of resolvedSources) {
    if (!src?.url) continue;
    const headers = src.media_headers ?? { Referer: `${ANIFAM_BASE}/` };
    const serverLabel = src.server ? `Auto (${src.server})` : 'Auto (HLS)';
    streamList.push({
      quality: serverLabel,
      rawUrl: src.url,
      url: buildStreamProxyUrl(src.url, { headers }),
      headers,
      format: 'hls',
    });

    for (const sub of src.subtitles ?? []) {
      if (sub.url) {
        subTitleList.push({
          language: sub.label || sub.lang || 'English',
          langCode: sub.lang,
          url: `/api/proxy/subtitle?u=${encodeURIComponent(sub.url)}`,
          format: 'vtt',
          source: 'AniFam',
        });
      }
    }

    if (src.skip?.intro && src.skip.intro.length >= 2 && skipIntroStartSec === null) {
      skipIntroStartSec = src.skip.intro[0];
      skipIntroEndSec = src.skip.intro[1];
    }
    if (src.skip?.outro && src.skip.outro.length >= 2 && skipOutroStartSec === null) {
      skipOutroStartSec = src.skip.outro[0];
      skipOutroEndSec = src.skip.outro[1];
    }
  }

  return annotateProviderPlayInfo('anifam', {
    streamList,
    subTitleList,
    skipIntroStartSec,
    skipIntroEndSec,
    skipOutroStartSec,
    skipOutroEndSec,
    provider: 'anifam',
  });
}
