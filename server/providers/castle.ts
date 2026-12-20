import crypto from 'node:crypto';
import type {
  CastMember,
  CategorySection,
  EpisodeInfo,
  MovieSubject,
  PlayInfo,
  ResourceDetector,
  SeasonInfo,
  StreamItem,
  SubtitleItem,
} from '../../shared/types.js';
import { TtlLruCache, dedupeInFlight } from '../utils/cache.js';
import { dohFetchJson, dohFetchText } from '../utils/doh.js';
import { cleanString, fetchJson, fetchText, fetchWithTimeout } from '../utils/http.js';
import { buildStreamProxyUrl, registerVirtualM3u8Resolver } from '../utils/proxy.js';
import { annotateProviderPlayInfo } from '../utils/playbackResolver.js';
import { deduplicateSubtitles } from '../utils/subtitles.js';

const BASE_URLS = [
  'https://api.hwnou.com',
  'https://api.flucn.com',
  'https://api.fszcxy.com',
  'https://api.castlemov.in',
];

const CHANNEL = 'IndiaA';
const CLIENT_TYPE = '1';
const LANG = 'en-US';
const PACKAGE_NAME = 'com.external.castle';
const APK_SIGN_KEY = 'ED0955EB04E67A1D9F3305B95454FED485261475';
const JNI_SUFFIX = 'T!BgJB';
const JNI_SUFFIX_TV = 'w4rQ=n';

const KNOWN_LANGUAGE_IDS: Record<string, string> = {
  english: '1003',
  hindi: '1018',
  tamil: '1033',
  telugu: '1037',
  malayalam: '1039',
  kannada: '1035',
  marathi: '1038',
  punjabi: '1063',
  bengali: '1041',
  japanese: '1004',
  korean: '1005',
  chinese: '1002',
};

let activeBaseUrl: string | null = null;
let activeAesKey: Buffer | null = null;
let activeTvAesKey: Buffer | null = null;

const castleCache = new TtlLruCache<unknown>(350);
const expandedPlaylists = new TtlLruCache<string>(100);
const segmentCountsCache = new TtlLruCache<number>(150);

// Register virtual in-memory expanded preview playlists with the stream proxy
registerVirtualM3u8Resolver((url) => {
  return expandedPlaylists.get(url) ?? expandedPlaylists.get(url.split('?')[0]) ?? null;
});

function deriveAesKey(rawB64: string, suffix: string): Buffer {
  const b1 = Buffer.from(rawB64, 'base64');
  const b2 = Buffer.from(suffix, 'utf8');
  return Buffer.concat([b1, b2]).subarray(0, 16);
}

function decryptPayload(cipherB64: string, useTvKey = false): Record<string, unknown> | null {
  const trimmed = cipherB64.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  const keys = useTvKey ? [activeTvAesKey, activeAesKey] : [activeAesKey, activeTvAesKey];
  for (const key of keys) {
    if (!key) continue;
    try {
      const decipher = crypto.createDecipheriv('aes-128-cbc', key, key);
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(trimmed, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      return JSON.parse(decrypted) as Record<string, unknown>;
    } catch {
      // try next key
    }
  }
  return null;
}

async function ensureKeysInitialized(forceRefresh = false): Promise<boolean> {
  if (!forceRefresh && activeBaseUrl && activeAesKey) return true;

  return dedupeInFlight('castle:keys', async () => {
    if (!forceRefresh && activeBaseUrl && activeAesKey) return true;

    for (const host of BASE_URLS) {
      try {
        const mobUrl = `${host}/v0.1/system/getSecurityKey/1?channel=${CHANNEL}&clientType=${CLIENT_TYPE}&lang=${LANG}`;
        let mobRes: { ok: boolean; data: { code?: number; data?: string } | null } | null = await fetchJson<{
          code?: number;
          data?: string;
        }>(mobUrl, {
          timeoutMs: 8000,
          headers: { 'User-Agent': 'okhttp/4.9.0' },
        }).catch(() => null);
        if (!mobRes?.ok || !mobRes.data?.data) {
          mobRes = await dohFetchJson<{ code?: number; data?: string }>(mobUrl, {
            timeoutMs: 8000,
            headers: { 'User-Agent': 'okhttp/4.9.0' },
          }).catch(() => null);
        }
        if (!mobRes?.ok || mobRes.data?.code !== 200 || !mobRes.data?.data) continue;

        activeAesKey = deriveAesKey(mobRes.data.data, JNI_SUFFIX);
        activeBaseUrl = host;

        // Fetch TV key best-effort without trapping future calls in re-init loops
        try {
          const tvUrl = `${host}/v0.1/system/getSecurityKey/6?channel=${CHANNEL}&clientType=6&lang=${LANG}`;
          const tvRes = await fetchJson<{ code?: number; data?: string }>(tvUrl, {
            timeoutMs: 6000,
            headers: { 'User-Agent': 'okhttp/4.9.0' },
          });
          if (tvRes.ok && tvRes.data?.code === 200 && tvRes.data?.data) {
            activeTvAesKey = deriveAesKey(tvRes.data.data, JNI_SUFFIX_TV);
          }
        } catch {
          // non-fatal
        }
        return true;
      } catch {
        // try next host
      }
    }
    return false;
  });
}

async function castleFetchWithFailover(
  method: 'GET' | 'POST',
  endpoint: string,
  params: Record<string, string> = {},
  bodyObj?: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  if (!(await ensureKeysInitialized())) return null;
  if (!activeBaseUrl) return null;

  const cleanEndpoint = endpoint.replace(/^\//, '');
  const startIdx = Math.max(0, BASE_URLS.indexOf(activeBaseUrl));

  for (let offset = 0; offset < BASE_URLS.length; offset++) {
    const host = BASE_URLS[(startIdx + offset) % BASE_URLS.length];
    if (host !== activeBaseUrl) {
      // Refresh key for failover host
      try {
        const keyUrl = `${host}/v0.1/system/getSecurityKey/1?channel=${CHANNEL}&clientType=${CLIENT_TYPE}&lang=${LANG}`;
        const kr = await fetchJson<{ code?: number; data?: string }>(keyUrl, {
          timeoutMs: 6000,
          headers: { 'User-Agent': 'okhttp/4.9.0' },
        }).catch(() => dohFetchJson<{ code?: number; data?: string }>(keyUrl, { timeoutMs: 6000, headers: { 'User-Agent': 'okhttp/4.9.0' } }));
        if (kr?.ok && kr.data?.code === 200 && kr.data?.data) {
          activeAesKey = deriveAesKey(kr.data.data, JNI_SUFFIX);
          activeBaseUrl = host;
        } else {
          continue;
        }
      } catch {
        continue;
      }
    }

    const url = new URL(`${host}/${cleanEndpoint}`);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }
    url.searchParams.set('channel', CHANNEL);
    url.searchParams.set('clientType', CLIENT_TYPE);
    url.searchParams.set('lang', LANG);
    url.searchParams.set('packageName', PACKAGE_NAME);

    const headers: Record<string, string> = {
      'User-Agent': 'okhttp/4.9.0',
      ...(method === 'POST' ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    };
    const body = method === 'POST' ? JSON.stringify(bodyObj ?? {}) : undefined;

    try {
      const res = await fetchText(url.toString(), { method, timeoutMs: 10000, headers, body });
      if (res.ok && res.text) {
        const decoded = decryptPayload(res.text);
        if (decoded) return decoded;
      }
    } catch {
      // Try DoH fallback on same host before rotating host pool
      try {
        const dohRes = await dohFetchText(url.toString(), { method, timeoutMs: 10000, headers, body });
        if (dohRes.ok && dohRes.text) {
          const decoded = decryptPayload(dohRes.text);
          if (decoded) return decoded;
        }
      } catch {
        // rotate to next host
      }
    }
  }
  return null;
}

async function castleGet(endpoint: string, params: Record<string, string> = {}): Promise<Record<string, unknown> | null> {
  return castleFetchWithFailover('GET', endpoint, params);
}

async function castlePost(
  endpoint: string,
  params: Record<string, string> = {},
  bodyObj: Record<string, unknown> = {},
): Promise<Record<string, unknown> | null> {
  return castleFetchWithFailover('POST', endpoint, params, bodyObj);
}

function mapCastleItem(item: Record<string, unknown>): MovieSubject | null {
  const rawId = cleanString(item.movieId) || cleanString(item.redirectId) || cleanString(item.id);
  if (!rawId || rawId === '0') return null;

  const title = cleanString(item.title ?? item.name);
  if (!title) return null;

  const poster = cleanString(item.coverImage ?? item.cover ?? item.verticalCover ?? item.horizontalCover);
  const backdrop = cleanString(item.horizontalCover ?? item.banner ?? item.coverImage) || poster;
  const movieType = Number(item.movieType ?? 0);
  const isTvShow = movieType === 1 || Number(item.episodeCount ?? 0) > 1 || Number(item.seasonCount ?? 0) > 0;

  const scoreNum = Number(item.score ?? 0);
  const rating = Number.isFinite(scoreNum) && scoreNum > 0 ? scoreNum.toFixed(1) : null;

  // Fix Android bug: never stuff "Movie"/"TV Series" into year field!
  const publishTime = Number(item.publishTime ?? 0);
  let year: string | null = null;
  if (Number.isFinite(publishTime) && publishTime > 0) {
    const y = new Date(publishTime > 1e12 ? publishTime : publishTime * 1000).getUTCFullYear();
    if (y >= 1900 && y <= 2100) year = String(y);
  }
  if (!year) {
    const rawYear = cleanString(item.year ?? item.releaseYear);
    if (/^\d{4}$/.test(rawYear)) year = rawYear;
  }

  const tags = ((item.tags as Array<Record<string, unknown>> | undefined) ?? [])
    .map((t) => cleanString(t.name))
    .filter(Boolean);

  return {
    id: `castle_${rawId}`,
    name: title,
    poster,
    backdrop,
    description: cleanString(item.briefIntroduction ?? item.description),
    rating,
    year,
    genres: tags,
    isTvShow,
    totalSeasons: Math.max(1, Number(item.seasonCount ?? 1) || 1),
    duration: null,
    cast: [],
    dubs: [],
    seasonList: [],
    resourceDetectors: [],
    provider: 'castle',
  };
}

export async function getCastleCategorySections(categoryId = 0): Promise<CategorySection[]> {
  const cacheKey = `home:${categoryId}`;
  const cached = castleCache.get(cacheKey) as CategorySection[] | undefined;
  if (cached) return cached;

  return dedupeInFlight(`castle:${cacheKey}`, async () => {
    const sections: CategorySection[] = [];

    if (categoryId === 0) {
      const [page1, page2] = await Promise.all([
        castleGet('film-api/v0.1/category/home', { locationId: '1001', mode: '1', page: '1', size: '30' }),
        castleGet('film-api/v0.1/category/home', { locationId: '1001', mode: '1', page: '2', size: '30' }),
      ]);

      for (const json of [page1, page2]) {
        const rows = ((json?.data as Record<string, unknown> | undefined)?.rows as Array<Record<string, unknown>>) ?? [];
        for (const row of rows) {
          const rTitle = cleanString(row.name ?? row.title) || 'Featured';
          const contents = (row.contents as Array<Record<string, unknown>> | undefined) ?? [];
          const items = contents.map(mapCastleItem).filter((x): x is MovieSubject => x !== null);
          if (items.length > 0) {
            sections.push({
              title: rTitle,
              type: rTitle.toLowerCase().includes('banner') ? 'BANNER' : 'SUBJECTS_MOVIE',
              items,
              deepLink: '',
              rankingListId: '',
            });
          }
        }
      }
    } else {
      const typeMap: Record<number, { title: string; typeId?: number; genreId?: number }> = {
        2: { title: 'Popular Movies', typeId: 2 },
        5: { title: 'Popular Series', typeId: 1 },
        8: { title: 'Anime & Animation', genreId: 1007 },
        18: { title: 'Asian & K-Drama', genreId: 1004 },
      };
      const cfg = typeMap[categoryId] ?? { title: 'Movies', typeId: 2 };
      const items = await getCastleFilteredContent({ typeId: cfg.typeId, genreId: cfg.genreId, page: 1, size: 40 });
      if (items.length > 0) {
        sections.push({
          title: cfg.title,
          type: 'SUBJECTS_MOVIE',
          items,
          deepLink: '',
          rankingListId: '',
        });
      }
    }

    if (sections.length > 0) castleCache.set(cacheKey, sections, 5 * 60 * 1000);
    return sections;
  });
}

export async function getCastleFilteredContent(opts: {
  platformId?: number;
  typeId?: number;
  genreId?: number;
  page?: number;
  size?: number;
}): Promise<MovieSubject[]> {
  const params: Record<string, string> = {
    mode: '0',
    page: String(opts.page ?? 1),
    size: String(opts.size ?? 30),
  };
  let idx = 0;
  if (opts.typeId != null) {
    params[`items[${idx}].level`] = '1';
    params[`items[${idx}].value`] = String(opts.typeId);
    idx++;
  }
  if (opts.genreId != null) {
    params[`items[${idx}].level`] = '4';
    params[`items[${idx}].value`] = String(opts.genreId);
    idx++;
  }
  if (opts.platformId != null) {
    params[`items[${idx}].level`] = '8';
    params[`items[${idx}].value`] = String(opts.platformId);
  }

  const json = await castleGet('film-api/v1.1.0/movie/getMovieBySearchCondition', params);
  const rows = ((json?.data as Record<string, unknown> | undefined)?.rows as Array<Record<string, unknown>>) ?? [];
  return rows.map(mapCastleItem).filter((x): x is MovieSubject => x !== null);
}

export async function getCastleOttHubData(platformId: number) {
  const [all, movies, shows, action, comedy, drama, thriller] = await Promise.all([
    getCastleFilteredContent({ platformId, page: 1, size: 30 }),
    getCastleFilteredContent({ platformId, typeId: 2, size: 20 }),
    getCastleFilteredContent({ platformId, typeId: 1, size: 20 }),
    getCastleFilteredContent({ platformId, genreId: 1003, size: 20 }),
    getCastleFilteredContent({ platformId, genreId: 1006, size: 20 }),
    getCastleFilteredContent({ platformId, genreId: 1004, size: 20 }),
    getCastleFilteredContent({ platformId, genreId: 1005, size: 20 }),
  ]);

  return {
    topMovies: movies.length ? movies : all.filter((x) => !x.isTvShow),
    topShows: shows.length ? shows : all.filter((x) => x.isTvShow),
    recentMovies: all.slice(0, 15),
    popularShows: shows.slice(0, 15),
    action,
    comedy,
    drama,
    thriller,
  };
}

export async function searchCastle(query: string, page = 1): Promise<MovieSubject[]> {
  if (!query.trim()) return [];
  const json = await castleGet('film-api/v1.1.0/movie/searchByKeyword', {
    keyword: query.trim(),
    mode: '1',
    page: String(page),
    size: '30',
  });
  const rows = ((json?.data as Record<string, unknown> | undefined)?.rows as Array<Record<string, unknown>>) ?? [];
  return rows.map(mapCastleItem).filter((x): x is MovieSubject => x !== null);
}

export async function getCastleDetail(subjectId: string): Promise<{
  detail: MovieSubject | null;
  recommendations: MovieSubject[];
}> {
  const cleanId = subjectId.replace(/^castle_/, '');
  const cacheKey = `detail:${cleanId}`;
  const cached = castleCache.get(cacheKey) as { detail: MovieSubject; recommendations: MovieSubject[] } | undefined;
  if (cached) return cached;

  return dedupeInFlight(`castle:${cacheKey}`, async () => {
    const [detailJson, recJson] = await Promise.all([
      castleGet('film-api/v1.9.9/movie', { movieId: cleanId }),
      castleGet('film-api/v0.1/movie/getRecommend', { movieId: cleanId, mode: '1', rating: '0' }),
    ]);

    const data = detailJson?.data as Record<string, unknown> | undefined;
    if (!data) return { detail: null, recommendations: [] };

    const base = mapCastleItem(data);
    if (!base) return { detail: null, recommendations: [] };

    const actors = ((data.actors as Array<Record<string, unknown>> | undefined) ?? [])
      .map((a): CastMember | null => {
        const name = cleanString(a.name);
        return name ? { name, role: cleanString(a.role) || 'Cast', avatar: cleanString(a.avatar) } : null;
      })
      .filter((x): x is CastMember => x !== null);

    // Fix Android bug: process BOTH `seasons` array (all seasons!) AND `episodes` (current season) without `else if` hiding Seasons 2+!
    const rawSeasons = (data.seasons as Array<Record<string, unknown>> | undefined) ?? [];
    const currentEpsRaw = (data.episodes as Array<Record<string, unknown>> | undefined) ?? [];

    const mapEpisodes = (arr: Array<Record<string, unknown>>): EpisodeInfo[] =>
      arr.map((ep, idx) => {
        const epNum = Number(ep.number ?? 0) || idx + 1;
        return {
          episode: epNum,
          title: cleanString(ep.title) || `Episode ${epNum}`,
          duration: '45 min',
          stillPath: cleanString(ep.cover) || base.backdrop || base.poster,
          episodeId: cleanString(ep.id),
        };
      });

    const seasonList: SeasonInfo[] = [];
    if (rawSeasons.length > 0) {
      // Fetch season details concurrently for up to 10 seasons
      const loadedSeasons = await Promise.all(
        rawSeasons.slice(0, 10).map(async (sObj) => {
          const sNum = Number(sObj.number ?? 1) || 1;
          const sMovId = cleanString(sObj.movieId) || cleanId;
          if (sMovId === cleanId && currentEpsRaw.length > 0) {
            return {
              season: sNum,
              episodeList: mapEpisodes(currentEpsRaw),
              resolutions: [1080, 720, 480],
              resolutionEpCounts: {},
            } satisfies SeasonInfo;
          }
          const sJson = await castleGet('film-api/v1.9.9/movie', { movieId: sMovId });
          const sEps = ((sJson?.data as Record<string, unknown> | undefined)?.episodes as Array<Record<string, unknown>>) ?? [];
          return {
            season: sNum,
            episodeList: mapEpisodes(sEps),
            resolutions: [1080, 720, 480],
            resolutionEpCounts: {},
          } satisfies SeasonInfo;
        }),
      );
      seasonList.push(...loadedSeasons.filter((s) => s.episodeList.length > 0).sort((a, b) => a.season - b.season));
    } else if (currentEpsRaw.length > 0) {
      seasonList.push({
        season: 1,
        episodeList: mapEpisodes(currentEpsRaw),
        resolutions: [1080, 720, 480],
        resolutionEpCounts: {},
      });
    }

    const detectors: ResourceDetector[] = [];
    const seenDet = new Set<string>();
    const firstTracks = (currentEpsRaw[0]?.tracks as Array<Record<string, unknown>> | undefined) ?? [];
    for (const t of firstTracks) {
      const langId = cleanString(t.languageId);
      const langName = cleanString(t.languageName);
      if (langId && langName && !seenDet.has(langId)) {
        seenDet.add(langId);
        detectors.push({ resourceId: langId, name: langName });
      }
    }

    const recRows = ((recJson?.data as Record<string, unknown> | undefined)?.rows as Array<Record<string, unknown>>) ?? [];
    const recommendations = recRows.map(mapCastleItem).filter((x): x is MovieSubject => x !== null).slice(0, 15);

    const payload = {
      detail: {
        ...base,
        isTvShow: base.isTvShow || seasonList.length > 1 || (seasonList[0]?.episodeList.length ?? 0) > 1,
        totalSeasons: Math.max(1, seasonList.length),
        cast: actors,
        dubs: detectors.map((d) => d.name),
        seasonList,
        resourceDetectors: detectors,
      },
      recommendations,
    };
    castleCache.set(cacheKey, payload, 10 * 60 * 1000);
    return payload;
  });
}

async function headExists(url: string): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(url, {
      method: 'HEAD',
      timeoutMs: 5000,
      headers: { 'User-Agent': 'okhttp/4.9.0' },
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Safely expands truncated Castle preview m3u8 playlists in memory with a strict upper bound,
 * zero-padded segment preservation, and per-resolution cache keys.
 */
async function expandPreviewPlaylist(previewUrl: string): Promise<string | null> {
  const existing = expandedPlaylists.get(previewUrl);
  if (existing) return existing;

  try {
    const { ok, text } = await fetchText(previewUrl, {
      timeoutMs: 8000,
      headers: { 'User-Agent': 'okhttp/4.9.0' },
    });
    if (!ok || !text) return null;

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const segLines = lines.filter((l) => !l.startsWith('#'));
    if (!segLines.length) return null;

    const lastSeg = segLines[segLines.length - 1];
    const match = lastSeg.match(/^(.*?)(\d+)\.(jpg|ts|mp4|aac)(\?.*)?$/i);
    if (!match) return null;

    const basePart = match[1];
    const rawNumStr = match[2];
    const padWidth = rawNumStr.length;
    const lastNum = parseInt(rawNumStr, 10);
    const ext = match[3];
    const query = match[4] ?? '';

    const formatSeg = (n: number) => `${basePart}${String(n).padStart(padWidth, '0')}.${ext}${query}`;

    // Cache key includes resolution path so 1080p vs 720p vs 480p never collide!
    const countKey = basePart;
    let finalSeg = segmentCountsCache.get(countKey);

    if (finalSeg === undefined) {
      if (!(await headExists(formatSeg(lastNum + 1)))) return null;

      // Exponential search with strict MAX_SEGMENTS = 10000 cap (fixes infinite loop risk!)
      const MAX_SEGMENTS = 10000;
      const step = 400;
      let low = lastNum;
      let high = Math.min(lastNum + step, MAX_SEGMENTS);

      while (high <= MAX_SEGMENTS && (await headExists(formatSeg(high)))) {
        low = high;
        if (high === MAX_SEGMENTS) break;
        high = Math.min(high + step, MAX_SEGMENTS);
      }

      while (low < high) {
        const mid = Math.floor((low + high + 1) / 2);
        if (await headExists(formatSeg(mid))) low = mid;
        else high = mid - 1;
      }

      finalSeg = low;
      segmentCountsCache.set(countKey, finalSeg, 60 * 60 * 1000);
    }

    let sumDur = 0;
    let countDur = 0;
    for (const l of lines) {
      if (l.startsWith('#EXTINF:')) {
        const d = parseFloat(l.slice(8).split(',')[0]);
        if (Number.isFinite(d) && d > 0) {
          sumDur += d;
          countDur++;
        }
      }
    }
    const avgDur = countDur > 0 ? (sumDur / countDur).toFixed(6) : '3.018000';
    const extinf = `#EXTINF:${avgDur},`;

    const out = lines.filter((l) => l !== '#EXT-X-ENDLIST');
    for (let n = lastNum + 1; n <= finalSeg; n++) {
      out.push(extinf, formatSeg(n));
    }
    out.push('#EXT-X-ENDLIST');

    const fullM3u8 = out.join('\n');
    expandedPlaylists.set(previewUrl, fullM3u8, 30 * 60 * 1000);
    expandedPlaylists.set(previewUrl.split('?')[0], fullM3u8, 30 * 60 * 1000);
    return fullM3u8;
  } catch {
    return null;
  }
}

export async function getCastlePlayInfo(
  movieId: string,
  seasonNumber = 1,
  episodeNumber = 1,
  resourceId?: string,
): Promise<PlayInfo> {
  const cleanId = movieId.replace(/^castle_/, '');
  const detailJson = await castleGet('film-api/v1.9.9/movie', { movieId: cleanId });
  const dataObj = detailJson?.data as Record<string, unknown> | undefined;
  if (!dataObj) return { streamList: [], subTitleList: [] };

  let targetMovieId = cleanId;
  const seasonsArr = (dataObj.seasons as Array<Record<string, unknown>> | undefined) ?? [];
  const matchedSeason = seasonsArr.find((s) => Number(s.number) === seasonNumber);
  if (matchedSeason?.movieId) targetMovieId = cleanString(matchedSeason.movieId) || cleanId;

  const targetData =
    targetMovieId !== cleanId
      ? ((await castleGet('film-api/v1.9.9/movie', { movieId: targetMovieId }))?.data as Record<string, unknown> | undefined) ?? dataObj
      : dataObj;

  const epsArr = (targetData.episodes as Array<Record<string, unknown>> | undefined) ?? [];
  const foundEp = epsArr.find((e) => Number(e.number) === episodeNumber) ?? epsArr[0];
  const epId = cleanString(foundEp?.id) || targetMovieId;

  let langId: string | undefined;
  if (resourceId) {
    if (/^\d+$/.test(resourceId)) {
      langId = resourceId;
    } else {
      const tracks = (foundEp?.tracks as Array<Record<string, unknown>> | undefined) ?? [];
      const foundTrack = tracks.find(
        (t) =>
          cleanString(t.languageName).toLowerCase() === resourceId.toLowerCase() ||
          cleanString(t.abbreviate).toLowerCase() === resourceId.toLowerCase(),
      );
      langId = cleanString(foundTrack?.languageId) || KNOWN_LANGUAGE_IDS[resourceId.toLowerCase()];
    }
  }

  const castleHeaders = { 'User-Agent': 'okhttp/4.9.0' };
  const makeVideoBody = (resolutionCode: string) => ({
    mode: '1',
    appMarket: 'GuanWang',
    clientType: CLIENT_TYPE,
    woolUser: 'false',
    apkSignKey: APK_SIGN_KEY,
    androidVersion: '13',
    movieId: targetMovieId,
    episodeId: epId,
    isNewUser: 'true',
    resolution: resolutionCode,
    packageName: PACKAGE_NAME,
    ...(langId ? { languageId: langId } : {}),
  });

  // Query Castle's signed endpoints for 1080p (3), 720p (2), and 480p (1) in parallel
  // (Rewriting /720/ -> /1080/ or /480/ breaks CDN path signatures and returns 403!)
  const [res1080, res720, res480] = await Promise.all([
    castlePost('film-api/v2.0.1/movie/getVideo2', {}, makeVideoBody('3')),
    castlePost('film-api/v2.0.1/movie/getVideo2', {}, makeVideoBody('2')),
    castlePost('film-api/v2.0.1/movie/getVideo2', {}, makeVideoBody('1')),
  ]);

  const rawCandidates = [
    { requestedRes: 1080, data: res1080?.data as Record<string, unknown> | undefined },
    { requestedRes: 720, data: res720?.data as Record<string, unknown> | undefined },
    { requestedRes: 480, data: res480?.data as Record<string, unknown> | undefined },
  ];

  const detectCastleResFromUrl = (url: string): number => {
    const m = url.match(/\/(2160|1080|720|480|360)p?\//i);
    return m ? parseInt(m[1], 10) : 0;
  };

  const formatCastleSize = (rawBytes: unknown): string | undefined => {
    const bytes = Number(rawBytes);
    if (!Number.isFinite(bytes) || bytes <= 0) return undefined;
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
    return undefined;
  };

  const resCodeByHeight: Record<number, number> = { 1080: 3, 720: 2, 480: 1 };

  const seenUrls = new Set<string>();
  const byActualRes = new Map<
    number,
    { actualRes: number; url: string; isPreview: boolean; size?: string }
  >();
  let primarySubData: Record<string, unknown> | undefined;

  for (const item of rawCandidates) {
    const vUrl = cleanString(item.data?.videoUrl);
    if (!vUrl || seenUrls.has(vUrl)) continue;
    seenUrls.add(vUrl);
    if (!primarySubData && item.data?.subtitles) primarySubData = item.data;

    // Castle often silently downgrades unauthenticated res=3 requests to /720/ or /480/
    // (or returns the same 480p preview from another CDN mirror). Trust the actual URL path!
    const urlRes = detectCastleResFromUrl(vUrl);
    const actualRes = urlRes > 0 ? urlRes : item.requestedRes;
    const isPreview = Boolean(item.data?.isPreview) || vUrl.includes('index_preview');

    const videosMeta = (item.data?.videos as Array<Record<string, unknown>> | undefined) ?? [];
    const targetCode = resCodeByHeight[actualRes];
    const matchedMeta = targetCode
      ? videosMeta.find((v) => Number(v.resolution) === targetCode)
      : undefined;
    const size = formatCastleSize(matchedMeta?.size);

    const existing = byActualRes.get(actualRes);
    if (!existing || (existing.isPreview && !isPreview)) {
      byActualRes.set(actualRes, { actualRes, url: vUrl, isPreview, size });
    }
  }

  const validCandidates = Array.from(byActualRes.values()).sort((a, b) => b.actualRes - a.actualRes);
  if (validCandidates.length === 0) return { streamList: [], subTitleList: [] };

  const expandedResults = await Promise.all(
    validCandidates.map((c) => (c.isPreview ? expandPreviewPlaylist(c.url) : Promise.resolve(null))),
  );

  const streamList: StreamItem[] = validCandidates.map((c, idx) => {
    const labelBase = c.actualRes >= 2160 ? '4K' : `${c.actualRes}p`;
    const isStillPreview = c.isPreview && !expandedResults[idx];
    return {
      quality: isStillPreview ? `${labelBase} (Preview)` : labelBase,
      rawUrl: c.url,
      url: buildStreamProxyUrl(c.url, { headers: castleHeaders }),
      size: c.size,
      headers: castleHeaders,
      format: c.url.toLowerCase().includes('.mp4') ? 'mp4' : 'hls',
    };
  });

  const subsRaw = (primarySubData?.subtitles as Array<Record<string, unknown>> | undefined) ?? [];
  const subTitleList: SubtitleItem[] = subsRaw
    .map((s): SubtitleItem | null => {
      const u = cleanString(s.url);
      if (!u) return null;
      return {
        language: cleanString(s.title) || 'English',
        url: `/api/proxy/subtitle?u=${encodeURIComponent(u)}`,
        format: 'vtt',
        source: 'Castle',
      };
    })
    .filter((x): x is SubtitleItem => x !== null);

  return annotateProviderPlayInfo('castle', {
    streamList,
    subTitleList: deduplicateSubtitles(subTitleList),
    resolvedTitle: cleanString(dataObj.title ?? dataObj.name) || undefined,
    provider: 'castle',
  });
}
