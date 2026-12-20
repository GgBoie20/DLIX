import crypto from 'node:crypto';
import type {
  CastMember,
  CategorySection,
  EpisodeInfo,
  MovieSubject,
  PlayInfo,
  SeasonInfo,
  StreamItem,
  SubtitleItem,
} from '../../shared/types.js';
import { TtlLruCache, dedupeInFlight } from '../utils/cache.js';
import { cleanString, fetchJson, fetchText } from '../utils/http.js';
import { buildStreamProxyUrl } from '../utils/proxy.js';
import { annotateProviderPlayInfo } from '../utils/playbackResolver.js';

const BASE_URL = 'https://api.mxplayer.in/v1/web';
const SEO_URL = 'https://seo.mxplayer.in/v1/api/seo';
const HOME_TAB_ID = '87c3ddc974dcf12294e9412bec44b097';
const CLOUDFRONT_BASE = 'https://d3sgzbosmwirao.cloudfront.net';
const USER_ID = crypto.randomUUID();

const mxCache = new TtlLruCache<unknown>(350);
const itemMetaCache = new TtlLruCache<Record<string, unknown>>(500);

const MX_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://www.mxplayer.in/',
  Origin: 'https://www.mxplayer.in',
};

function appendMxParams(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.searchParams.set('device-density', '2');
  url.searchParams.set('platform', 'com.mxplay.desktop');
  url.searchParams.set('content-languages', 'hi,en,ta,te,ml,kn,mr,bn');
  url.searchParams.set('kids-mode-enabled', 'false');
  url.searchParams.set('userid', USER_ID);
  return url.toString();
}

function resolveMxImage(raw?: unknown): string {
  const s = cleanString(raw);
  if (!s) return '';
  if (s.startsWith('http://') || s.startsWith('https://')) {
    return s
      .replace('https://isa-1.mxplay.com', CLOUDFRONT_BASE)
      .replace('https://isa-2.mxplay.com', CLOUDFRONT_BASE)
      .replace('https://qqcdn.mxplay.com', CLOUDFRONT_BASE);
  }
  return s.startsWith('/') ? `${CLOUDFRONT_BASE}${s}` : `${CLOUDFRONT_BASE}/${s}`;
}

function extractImageFromInfo(item: Record<string, unknown>): { poster: string; backdrop: string } {
  const info = (item.imageInfo as Array<Record<string, unknown>> | undefined) ?? [];
  let poster = '';
  let backdrop = '';

  for (const img of info) {
    const type = cleanString(img.type).toLowerCase();
    const url = resolveMxImage(img.url);
    if (!url) continue;
    if ((type.includes('portrait') || type.includes('poster')) && !poster) poster = url;
    else if ((type.includes('landscape') || type.includes('bigpic') || type.includes('banner')) && !backdrop) {
      backdrop = url;
    }
  }

  const fallbackImg = resolveMxImage(item.image);
  return {
    poster: poster || fallbackImg || backdrop,
    backdrop: backdrop || poster || fallbackImg,
  };
}

function mapMxItem(item: Record<string, unknown>): MovieSubject | null {
  const id = cleanString(item.id);
  const title = cleanString(item.title || item.name);
  if (!id || !title) return null;

  itemMetaCache.set(id, item, 60 * 60 * 1000);

  const type = cleanString(item.type).toLowerCase();
  const webUrl = cleanString(item.webUrl);
  const childCount = Number(item.childCount ?? 0);
  const isTvShow =
    ['tvshow', 'series', 'season', 'show'].includes(type) ||
    webUrl.includes('/show/') ||
    childCount > 0 ||
    Boolean(item.firstVideo);

  const { poster, backdrop } = extractImageFromInfo(item);
  const genresRaw = (item.genres as unknown[] | undefined) ?? [];
  const genres = genresRaw.map(cleanString).filter(Boolean);

  const releaseDate = cleanString(item.releaseDate);
  const year = releaseDate.length >= 4 ? releaseDate.slice(0, 4) : null;
  const ratingNum = Number(item.rating ?? 0);
  const rating = Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum.toFixed(1) : null;
  const durationSec = Number(item.duration ?? 0);
  const duration = Number.isFinite(durationSec) && durationSec > 60 ? `${Math.round(durationSec / 60)} min` : null;

  const castList: CastMember[] = [];
  const contributors = (item.contributors as Array<Record<string, unknown>> | undefined) ?? [];
  for (const c of contributors.slice(0, 12)) {
    const cName = cleanString(c.name);
    if (!cName) continue;
    castList.push({
      name: cName,
      role: cleanString(c.type || c.role) || 'Cast',
      avatar: resolveMxImage(c.image),
    });
  }

  return {
    id: `mxplayer_${id}`,
    name: title,
    poster,
    backdrop,
    description: cleanString(item.description),
    rating,
    year,
    genres,
    isTvShow,
    totalSeasons: 1,
    duration,
    cast: castList,
    dubs: ((item.languages as unknown[] | undefined) ?? []).map(cleanString).filter(Boolean),
    seasonList: [],
    resourceDetectors: [],
    provider: 'mxplayer',
  };
}

function parseStreamUrls(streamObj?: Record<string, unknown>): { hls?: string; dash?: string } {
  if (!streamObj) return {};
  const hlsObj = streamObj.hls as Record<string, unknown> | undefined;
  const dashObj = streamObj.dash as Record<string, unknown> | undefined;
  const thirdParty = streamObj.thirdParty as Record<string, unknown> | undefined;
  const altBalaji = streamObj.altBalaji as Record<string, unknown> | undefined;
  const mxplay = streamObj.mxplay as Record<string, unknown> | undefined;
  const mxHls = mxplay?.hls as Record<string, unknown> | undefined;
  const mxDash = mxplay?.dash as Record<string, unknown> | undefined;

  const fix = (v: unknown) => {
    const s = cleanString(v);
    if (!s) return '';
    return s.startsWith('http') ? s : s.startsWith('/') ? `${CLOUDFRONT_BASE}${s}` : `${CLOUDFRONT_BASE}/${s}`;
  };

  const hls =
    fix(hlsObj?.high) ||
    fix(hlsObj?.base) ||
    fix(hlsObj?.main) ||
    fix(thirdParty?.hlsUrl) ||
    fix(altBalaji?.hlsUrl) ||
    fix(mxHls?.high);

  const dash =
    fix(dashObj?.high) ||
    fix(dashObj?.base) ||
    fix(dashObj?.main) ||
    fix(thirdParty?.dashUrl) ||
    fix(altBalaji?.dashUrl) ||
    fix(mxDash?.high);

  return { hls: hls || undefined, dash: dash || undefined };
}

export async function getMxPlayerHomeSections(): Promise<CategorySection[]> {
  const cached = mxCache.get('home') as CategorySection[] | undefined;
  if (cached) return cached;

  return dedupeInFlight('mx:home', async () => {
    const sections: CategorySection[] = [];
    let nextCursor = '';

    for (let page = 0; page < 3; page++) {
      const url = new URL(`${BASE_URL}/home/tab/${HOME_TAB_ID}`);
      url.searchParams.set('pageSize', page === 0 ? '5' : '6');
      if (nextCursor) url.searchParams.set('next', nextCursor);

      const { ok, data } = await fetchJson<{
        sections?: Array<{ name?: string; style?: string; items?: Record<string, unknown>[] }>;
        next?: string;
      }>(appendMxParams(url.toString()), { timeoutMs: 12000, headers: MX_HEADERS });

      if (!ok || !data?.sections) break;

      for (const sec of data.sections) {
        const items = (sec.items ?? []).map(mapMxItem).filter((x): x is MovieSubject => x !== null);
        if (items.length > 0) {
          sections.push({
            title: cleanString(sec.name) || 'Featured',
            type: cleanString(sec.style).toUpperCase().includes('BANNER') ? 'BANNER' : 'SUBJECTS_MOVIE',
            items,
            deepLink: '',
            rankingListId: '',
          });
        }
      }

      if (!data.next) break;
      nextCursor = data.next;
    }

    if (sections.length > 0) {
      mxCache.set('home', sections, 5 * 60 * 1000);
    }
    return sections;
  });
}

export async function searchMxPlayer(query: string): Promise<MovieSubject[]> {
  if (!query.trim()) return [];
  const url = appendMxParams(`${BASE_URL}/search/resultv2?query=${encodeURIComponent(query.trim())}`);
  const { ok, data } = await fetchJson<{
    sections?: Array<{ items?: Record<string, unknown>[] }>;
  }>(url, {
    method: 'POST',
    timeoutMs: 10000,
    headers: { ...MX_HEADERS, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!ok || !data?.sections) return [];

  const seen = new Set<string>();
  const results: MovieSubject[] = [];
  for (const sec of data.sections) {
    for (const raw of sec.items ?? []) {
      const mapped = mapMxItem(raw);
      if (mapped && !seen.has(mapped.id)) {
        seen.add(mapped.id);
        results.push(mapped);
      }
    }
  }
  return results;
}

async function resolveMxSeasons(rawId: string, meta?: Record<string, unknown>): Promise<Array<{ number: number; id: string }>> {
  const url = appendMxParams(`${BASE_URL}/detail/tab/tvshowseasons?type=tvshow&id=${encodeURIComponent(rawId)}`);
  const { ok, data } = await fetchJson<{ items?: Array<Record<string, unknown>> }>(url, {
    timeoutMs: 10000,
    headers: MX_HEADERS,
  });

  if (ok && data?.items?.length) {
    return data.items
      .map((s, idx) => {
        const sId = cleanString(s.id);
        const sNum = Number(s.seasonNo ?? s.season_no ?? 0) || idx + 1;
        return sId ? { number: sNum, id: sId } : null;
      })
      .filter((x): x is { number: number; id: string } => x !== null)
      .sort((a, b) => a.number - b.number);
  }

  // Fallback via SEO endpoint if webUrl exists
  const webUrl = cleanString(meta?.webUrl);
  if (webUrl) {
    const seoRes = await fetchJson<{ data?: { id?: string; redirect?: string } }>(
      appendMxParams(`${SEO_URL}/get-url-details?url=${encodeURIComponent(webUrl)}`),
      { timeoutMs: 8000, headers: MX_HEADERS },
    );
    const sid = cleanString(seoRes.data?.data?.id);
    if (sid) return [{ number: 1, id: sid }];
  }

  return [];
}

async function fetchMxSeasonEpisodes(seasonId: string): Promise<{
  episodes: EpisodeInfo[];
  streams: Map<number, { hls?: string; dash?: string }>;
}> {
  const episodes: EpisodeInfo[] = [];
  const streams = new Map<number, { hls?: string; dash?: string }>();
  let next = '';

  // Uncapped pagination up to 20 pages safely
  for (let p = 0; p < 20; p++) {
    const url = new URL(`${BASE_URL}/detail/tab/tvshowepisodes`);
    url.searchParams.set('type', 'season');
    url.searchParams.set('id', seasonId);
    url.searchParams.set('sortOrder', '0');
    if (next) url.searchParams.set('next', next);

    const { ok, data } = await fetchJson<{
      items?: Array<Record<string, unknown>>;
      next?: string;
    }>(appendMxParams(url.toString()), { timeoutMs: 10000, headers: MX_HEADERS });

    if (!ok || !data?.items?.length) break;

    for (const ep of data.items) {
      const epNum = Number(ep.sequence ?? ep.episodeNo ?? 0) || episodes.length + 1;
      const { backdrop, poster } = extractImageFromInfo(ep);
      const durSec = Number(ep.duration ?? 0);
      episodes.push({
        episode: epNum,
        title: cleanString(ep.title) || `Episode ${epNum}`,
        duration: durSec > 60 ? `${Math.round(durSec / 60)} min` : '24 min',
        stillPath: backdrop || poster,
        episodeId: cleanString(ep.id),
      });
      streams.set(epNum, parseStreamUrls(ep.stream as Record<string, unknown> | undefined));
    }

    if (!data.next) break;
    next = data.next;
  }

  return { episodes, streams };
}

export async function getMxPlayerDetail(subjectId: string): Promise<{
  detail: MovieSubject | null;
  recommendations: MovieSubject[];
}> {
  const rawId = subjectId.replace(/^mxplayer_/, '');
  const cacheKey = `detail:${rawId}`;
  const cached = mxCache.get(cacheKey) as { detail: MovieSubject; recommendations: MovieSubject[] } | undefined;
  if (cached) return cached;

  return dedupeInFlight(`mx:detail:${rawId}`, async () => {
    let meta = itemMetaCache.get(rawId);
    if (!meta) {
      const vidRes = await fetchJson<Record<string, unknown>>(
        appendMxParams(`${BASE_URL}/detail/video?type=tvshow&id=${encodeURIComponent(rawId)}`),
        { timeoutMs: 10000, headers: MX_HEADERS },
      );
      if (vidRes.ok && vidRes.data?.id) {
        meta = vidRes.data;
      } else {
        const movRes = await fetchJson<Record<string, unknown>>(
          appendMxParams(`${BASE_URL}/detail/video?type=movie&id=${encodeURIComponent(rawId)}`),
          { timeoutMs: 10000, headers: MX_HEADERS },
        );
        if (movRes.ok && movRes.data) meta = movRes.data;
      }
    }

    if (!meta) return { detail: null, recommendations: [] };

    const mapped = mapMxItem(meta);
    if (!mapped) return { detail: null, recommendations: [] };

    // Always try season resolution for TV shows even on cold-start cache miss!
    let seasonList: SeasonInfo[] = [];
    if (mapped.isTvShow) {
      const seasons = await resolveMxSeasons(rawId, meta);
      const loaded = await Promise.all(
        seasons.map(async (s) => {
          const { episodes } = await fetchMxSeasonEpisodes(s.id);
          return {
            season: s.number,
            episodeList: episodes,
            resolutions: [1080, 720, 480],
            resolutionEpCounts: {},
          } satisfies SeasonInfo;
        }),
      );
      seasonList = loaded.filter((s) => s.episodeList.length > 0);
    }

    const relType = mapped.isTvShow ? 'tv_show' : 'movie';
    const relRes = await fetchJson<{ items?: Array<Record<string, unknown>> }>(
      appendMxParams(`${BASE_URL}/detail/tab/tvshowrelated_shows?type=${relType}&id=${encodeURIComponent(rawId)}`),
      { timeoutMs: 8000, headers: MX_HEADERS },
    );
    const recommendations = (relRes.data?.items ?? [])
      .map(mapMxItem)
      .filter((x): x is MovieSubject => x !== null)
      .slice(0, 15);

    const result = {
      detail: {
        ...mapped,
        seasonList,
        totalSeasons: Math.max(1, seasonList.length),
      },
      recommendations,
    };

    // Cache metadata for 15 minutes (never permanently!)
    mxCache.set(cacheKey, result, 15 * 60 * 1000);
    return result;
  });
}

async function parseMxHlsTracks(masterUrl: string): Promise<{
  subtitles: SubtitleItem[];
  audioLabels: string[];
}> {
  const subtitles: SubtitleItem[] = [];
  const audioLabels: string[] = [];
  try {
    const { ok, text, finalUrl } = await fetchText(masterUrl, {
      timeoutMs: 8000,
      headers: {
        'User-Agent': MX_HEADERS['User-Agent'],
        Referer: 'https://www.mxplayer.in/',
      },
    });
    if (!ok || !text.includes('#EXTM3U')) return { subtitles, audioLabels };

    for (const line of text.split('\n')) {
      if (!line.startsWith('#EXT-X-MEDIA:')) continue;
      const typeMatch = line.match(/TYPE=([^,\s]+)/);
      const nameMatch = line.match(/NAME="([^"]+)"/);
      const langMatch = line.match(/LANGUAGE="([^"]+)"/);
      const uriMatch = line.match(/URI="([^"]+)"/);

      if (typeMatch?.[1] === 'AUDIO' && nameMatch?.[1]) {
        audioLabels.push(nameMatch[1]);
      } else if (typeMatch?.[1] === 'SUBTITLES' && uriMatch?.[1]) {
        const subUrl = new URL(uriMatch[1], finalUrl).toString();
        subtitles.push({
          language: nameMatch?.[1] || langMatch?.[1] || 'English',
          langCode: langMatch?.[1],
          url: `/api/proxy/subtitle?u=${encodeURIComponent(subUrl)}`,
          format: 'vtt',
          source: 'MX Player',
        });
      }
    }
  } catch {
    // ignore master parse errors
  }
  return { subtitles, audioLabels };
}

export async function getMxPlayerPlayInfo(
  subjectId: string,
  seasonNumber = 1,
  episodeNumber = 1,
): Promise<PlayInfo> {
  const rawId = subjectId.replace(/^mxplayer_/, '');
  const { detail } = await getMxPlayerDetail(subjectId);

  let hlsUrl: string | undefined;
  let dashUrl: string | undefined;

  if (detail?.isTvShow) {
    const seasons = await resolveMxSeasons(rawId, itemMetaCache.get(rawId));
    const targetSeason = seasons.find((s) => s.number === seasonNumber) ?? seasons[0];
    if (targetSeason) {
      const { streams } = await fetchMxSeasonEpisodes(targetSeason.id);
      const found = streams.get(episodeNumber) ?? streams.values().next().value;
      hlsUrl = found?.hls;
      dashUrl = found?.dash;
    }
  }

  if (!hlsUrl && !dashUrl) {
    for (const t of ['movie', 'tvshow', 'video']) {
      const res = await fetchJson<Record<string, unknown>>(
        appendMxParams(`${BASE_URL}/detail/video?type=${t}&id=${encodeURIComponent(rawId)}`),
        { timeoutMs: 8000, headers: MX_HEADERS },
      );
      if (res.ok && res.data?.stream) {
        const parsed = parseStreamUrls(res.data.stream as Record<string, unknown>);
        hlsUrl = parsed.hls;
        dashUrl = parsed.dash;
        if (hlsUrl || dashUrl) break;
      }
    }
  }

  const headers = { Referer: 'https://www.mxplayer.in/', Origin: 'https://www.mxplayer.in' };
  const streamList: StreamItem[] = [];
  if (hlsUrl) {
    streamList.push({
      quality: 'Auto (HLS)',
      rawUrl: hlsUrl,
      url: buildStreamProxyUrl(hlsUrl, { headers }),
      headers,
      format: 'hls',
    });
  }
  if (dashUrl) {
    streamList.push({
      quality: 'Auto (DASH)',
      rawUrl: dashUrl,
      url: buildStreamProxyUrl(dashUrl, { headers }),
      headers,
      format: 'dash',
    });
  }

  const parsedTracks = hlsUrl ? await parseMxHlsTracks(hlsUrl) : { subtitles: [], audioLabels: [] };
  return annotateProviderPlayInfo('mxplayer', {
    streamList,
    subTitleList: parsedTracks.subtitles,
    provider: 'mxplayer',
  });
}
