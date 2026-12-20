import crypto from 'node:crypto';
import type {
  CastMember,
  CategorySection,
  EpisodeInfo,
  HomeFeedResponse,
  MovieSubject,
  PlayInfo,
  RankingCategory,
  ResourceDetector,
  SeasonInfo,
  StreamItem,
  SubtitleItem,
} from '../../shared/types.js';
import { getOptimalImageUrl, safeHexColor } from '../../shared/image.js';
import { TtlLruCache, dedupeInFlight } from '../utils/cache.js';
import { cleanString, fetchText, fetchWithTimeout } from '../utils/http.js';
import { buildStreamProxyUrl, parseCookieHeaderToHeaders, parseSignedUrlExpiry } from '../utils/proxy.js';
import { annotateProviderPlayInfo } from '../utils/playbackResolver.js';
import { deduplicateSubtitles, fetchOpenSubtitleFallback } from '../utils/subtitles.js';

// H5 Web API constants (delivers direct 4K/1080p/720p/480p H.264 MP4 streams!)
const H5_API_BASE = 'https://h5-api.aoneroom.com';
const H5_FALLBACK_DOMAIN = 'https://mzfi.me';
const NMB_SITE_ORIGIN = 'https://themoviebox.xyz';
const H5_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const H5_UUID = crypto.randomUUID();
const h5DomainCache = new TtlLruCache<string>(4);
const h5GuestTokenCache = new TtlLruCache<string>(2);
let officialBffBlockedUntil = 0;

const HOST_POOL = [
  'https://apig.inmoviebox.com',
  'https://api6.aoneroom.com',
  'https://api5.aoneroom.com',
  'https://api4.aoneroom.com',
  'https://api4sg.aoneroom.com',
  'https://api3.aoneroom.com',
  'https://api6sg.aoneroom.com',
  'https://api.inmoviebox.com',
];

const RETRY_STATUS_CODES = new Set([403, 406, 407, 429, 500, 502, 503, 504]);
const STOCK_CERT_SHA256 = '03d4b741632d136bc23e2de4c6adcdb7712f1980b619c183221801730bbd0410';
const CLIENT_VERSION_NAME = '4.0.03.0930.03';
const CLIENT_VERSION_CODE = 50020132;
const SIGN_KEY_B64 = '76iRl07s0xSN9jqmEWAt79EBJZulIQIsV64FZr2O';
const VISITOR_LOGIN_ENDPOINT = '/wefeed-mobile-bff/user-api/visitor-login';

const REGION_TIMEZONES: Record<string, string> = {
  IN: 'Asia/Kolkata',
  US: 'America/New_York', // Fixed from Android bug where US mapped to Australia/Sydney!
  GB: 'Europe/London',
  UK: 'Europe/London',
  AU: 'Australia/Sydney',
  CA: 'America/Toronto',
  DE: 'Europe/Berlin',
  NL: 'Europe/Amsterdam',
  FR: 'Europe/Paris',
  IT: 'Europe/Rome',
  MX: 'America/Mexico_City',
  ID: 'Asia/Jakarta',
  PH: 'Asia/Manila',
  MY: 'Asia/Kuala_Lumpur',
  BR: 'America/Sao_Paulo',
  RU: 'Europe/Moscow',
  KE: 'Africa/Nairobi',
  NG: 'Africa/Lagos',
  CI: 'Africa/Abidjan',
  DZ: 'Africa/Algiers',
  PK: 'Asia/Karachi',
  BD: 'Asia/Dhaka',
  JP: 'Asia/Tokyo',
  KR: 'Asia/Seoul',
};

const REGION_LANGS: Record<string, string> = {
  BR: 'pt', RU: 'ru', FR: 'fr', CI: 'fr', IT: 'it', MX: 'es',
  ID: 'id', DE: 'de', NL: 'nl', MY: 'ms', DZ: 'ar', PK: 'ur', BD: 'bn',
};

const REGION_ACCEPT_LANG: Record<string, string> = {
  IN: 'en-IN,hi-IN;q=0.9,en;q=0.8',
  US: 'en-US,en;q=0.9',
  AU: 'en-AU,en;q=0.9',
  DE: 'de-DE,de;q=0.9,en;q=0.8',
  NL: 'nl-NL,nl;q=0.9,en;q=0.8',
  FR: 'fr-FR,fr;q=0.9,en;q=0.8',
  IT: 'it-IT,it;q=0.9,en;q=0.8',
  MX: 'es-MX,es;q=0.9,en;q=0.8',
  ID: 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
  PH: 'en-PH,fil-PH;q=0.9,en;q=0.8',
  MY: 'ms-MY,ms;q=0.9,en;q=0.8',
  BR: 'pt-BR,pt;q=0.9,en;q=0.8',
  RU: 'ru-RU,ru;q=0.9,en;q=0.8',
  PK: 'ur-PK,en-PK;q=0.9,en;q=0.8',
  BD: 'bn-BD,en-BD;q=0.9,en;q=0.8',
};

const REGION_IP_PREFIX: Record<string, string> = {
  IN: '49.36',
  US: '104.28',
  GB: '81.130',
  AU: '101.160',
  DE: '85.214',
  NL: '145.14',
  FR: '51.15',
  IT: '151.15',
  MX: '189.130',
  ID: '103.10',
  PH: '112.198',
  MY: '175.136',
  BR: '177.136',
  RU: '95.173',
  KE: '197.237',
  NG: '102.89',
  CI: '160.154',
  DZ: '197.112',
  PK: '111.119',
  BD: '103.242',
};

const DEVICE_ID_SEED = crypto.randomUUID().replace(/-/g, '');
const GAID_SEED = crypto.randomUUID();
let activeHostIdx = 0;

const regionalVisitorTokens = new Map<string, string>();
const apiResponseCache = new TtlLruCache<Record<string, unknown>>(450);

const ADULT_TITLE_REGEX =
  /(?:^|[\s(\[\-_/,:])(18\+|18yo|r-?18|nc-?17|xxx|porn|porno|pornography|hentai|erotic|erotica|nsfw|softcore|hardcore|onlyfans|brazzers|pornhub|xvideos|xnxx|uncensored|sextape|sex\s*tape|kooku|altbalaji|altt|primeflix|fliz|voovi|besharams|nuefliks|hotshots|moodx|xtramood|kamukta|stripper)(?:$|[\s)\]\-_/,:!?.])/i;
const ADULT_GENRE_REGEX = /\b(18\+|adult|erotic|erotica|hentai|porn|xxx|nsfw|softcore|hardcore|r-?18|nc-?17)\b/i;

function md5Hex(input: string | Buffer): string {
  return crypto.createHash('md5').update(input).digest('hex');
}

function hmacMd5Base64(keyBytes: Buffer, data: string): string {
  return crypto.createHmac('md5', keyBytes).update(data, 'utf8').digest('base64');
}

function isTokenExpired(jwt?: string | null): boolean {
  if (!jwt) return true;
  const parts = jwt.split('.');
  if (parts.length < 2) return true;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: number };
    if (!payload.exp) return false;
    return payload.exp * 1000 <= Date.now() + 60_000;
  } catch {
    return true;
  }
}

function getDeviceId(region: string): string {
  if (region === 'IN') return DEVICE_ID_SEED;
  return md5Hex(`${DEVICE_ID_SEED}:${region}`);
}

function getRegionalIp(region: string): string {
  const prefix = REGION_IP_PREFIX[region] ?? '49.36';
  const r1 = Math.floor(Math.random() * 250) + 2;
  const r2 = Math.floor(Math.random() * 250) + 2;
  return `${prefix}.${r1}.${r2}`;
}

function buildXClientBuild(nowMs: number): string {
  const sec = Math.floor(nowMs / 1000);
  const ms = String(nowMs % 1000).padStart(3, '0');
  const rand = Math.floor(Math.random() * 999);
  const stamp = `${sec}${ms}000${rand}`;
  const tagHash = md5Hex(`${STOCK_CERT_SHA256}oneroom${stamp}`);
  return `${stamp}.${tagHash}`;
}

async function bootstrapGuestToken(region: string): Promise<string | null> {
  if (Date.now() < officialBffBlockedUntil) return null;
  const existing = regionalVisitorTokens.get(region);
  if (existing && !isTokenExpired(existing)) return existing;

  return dedupeInFlight(`mb:visitor:${region}`, async () => {
    const again = regionalVisitorTokens.get(region);
    if (again && !isTokenExpired(again)) return again;

    const devId = getDeviceId(region);
    const res = await makeOfficialRequest(
      'POST',
      VISITOR_LOGIN_ENDPOINT,
      {},
      JSON.stringify({ device_id: devId, deviceId: devId }),
      region,
      undefined,
      false,
    );
    const data = res?.data as Record<string, unknown> | undefined;
    const token = cleanString(data?.token);
    if (token) {
      regionalVisitorTokens.set(region, token);
      return token;
    }
    officialBffBlockedUntil = Date.now() + 2 * 60 * 1000;
    return null;
  });
}

export async function makeOfficialRequest(
  method: 'GET' | 'POST' | 'PUT',
  endpoint: string,
  queryParams: Record<string, string> = {},
  bodyString = '',
  targetRegion = 'IN',
  userToken?: string,
  allowTokenRetry = true,
): Promise<Record<string, unknown> | null> {
  const region = (targetRegion || 'IN').toUpperCase();
  const isSignedPlaybackEndpoint =
    endpoint.includes('play') ||
    endpoint.includes('stream') ||
    endpoint.includes('download') ||
    endpoint.includes('ugc/video');
  const isCacheable =
    !isSignedPlaybackEndpoint &&
    (method === 'GET' ||
      endpoint.includes('/subject-api/get') ||
      endpoint.includes('/subject-api/trending') ||
      endpoint.includes('/subject-api/top-rec') ||
      endpoint.includes('/subject-api/search') ||
      endpoint.includes('/subject-api/search-rank') ||
      endpoint.includes('/subject-api/season-info') ||
      endpoint.includes('/subject-api/get-ext-captions'));

  const sortedCacheQs = Object.entries(queryParams)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const cacheKey = `${method}|${endpoint}|${sortedCacheQs}|${bodyString}|${region}`;

  if (isCacheable && !endpoint.includes('profile') && !endpoint.includes('see-list-v2')) {
    const cached = apiResponseCache.get(cacheKey);
    if (cached) return cached;
  }

  // Skip dead mobile BFF loop while cooldown is active so H5 Web API answers immediately
  if (Date.now() < officialBffBlockedUntil) {
    return null;
  }

  let activeToken = userToken && !isTokenExpired(userToken) ? userToken : regionalVisitorTokens.get(region);
  if ((!activeToken || isTokenExpired(activeToken)) && endpoint !== VISITOR_LOGIN_ENDPOINT) {
    activeToken = (await bootstrapGuestToken(region)) ?? undefined;
  }

  const nowMs = Date.now();
  const timestamp = String(nowMs);
  const reversed = timestamp.split('').reverse().join('');
  const clientToken = `${timestamp},${md5Hex(reversed)}`;
  const clientBuild = buildXClientBuild(nowMs);

  let actualBodyLength = '';
  let bodyHash = '';
  if (bodyString) {
    const buf = Buffer.from(bodyString, 'utf8');
    actualBodyLength = String(buf.length);
    bodyHash = md5Hex(buf.subarray(0, Math.min(buf.length, 102400)));
  }

  const accept = 'application/json';
  const contentType = 'application/json;charset=UTF-8';
  const lang = REGION_LANGS[region] ?? 'en';
  const timezone = REGION_TIMEZONES[region] ?? 'Asia/Kolkata';
  const acceptLanguage = REGION_ACCEPT_LANG[region] ?? 'en-US,en;q=0.9';
  const spCode = region === 'IN' ? '40401' : '404';
  const regionalIp = getRegionalIp(region);

  const clientInfoJson = JSON.stringify({
    package_name: 'com.community.oneroom',
    version_name: CLIENT_VERSION_NAME,
    version_code: CLIENT_VERSION_CODE,
    os: 'android',
    os_version: '14',
    install_ch: 'ps',
    device_id: getDeviceId(region),
    install_store: 'ps',
    gaid: GAID_SEED,
    brand: 'Google',
    model: 'Pixel 8',
    system_language: lang,
    net: 'NETWORK_WIFI',
    region,
    timezone,
    sp_code: spCode,
    'X-Play-Mode': '2',
    'X-Client-Build': clientBuild,
  });

  const signKeyBytes = Buffer.from(SIGN_KEY_B64, 'base64');
  const startIdx = activeHostIdx;
  const maxHosts = Math.min(3, HOST_POOL.length);
  let lastStatus = 0;
  let lastRaw = '';

  for (let offset = 0; offset < maxHosts; offset++) {
    const hostIdx = (startIdx + offset) % HOST_POOL.length;
    const baseUrl = HOST_POOL[hostIdx];
    const url = new URL(`${baseUrl}${endpoint}`);
    const hostNetloc = baseUrl.replace(/^https?:\/\//, '');

    if (!('host' in queryParams)) {
      url.searchParams.set('host', hostNetloc);
    }
    for (const [k, v] of Object.entries(queryParams)) {
      url.searchParams.set(k, v);
    }

    const sortedKeys = Array.from(new Set(url.searchParams.keys())).sort();
    const sortedQueryString = sortedKeys.map((k) => `${k}=${url.searchParams.get(k) ?? ''}`).join('&');
    const canonicalPath = `${url.pathname}${sortedQueryString ? `?${sortedQueryString}` : ''}`;
    const canonicalString = `${method}\n${accept}\n${contentType}\n${actualBodyLength}\n${timestamp}\n${bodyHash}\n${canonicalPath}`;
    const sigB64 = hmacMd5Base64(signKeyBytes, canonicalString);

    const headers: Record<string, string> = {
      'User-Agent': `com.community.oneroom/${CLIENT_VERSION_CODE} (Linux; U; Android 14; en_US; Pixel 8; Build/UP1A.231005.007; Cronet/135.0.7012.3)`,
      Accept: accept,
      'Accept-Language': acceptLanguage,
      'Content-Type': contentType,
      'X-M-Version': CLIENT_VERSION_NAME,
      'X-Sign-Version': '2.0',
      appid: '4U01pxRu278GqCZKY9',
      region,
      lang,
      os: 'android',
      'X-Timestamp': timestamp,
      Referer: `${baseUrl}/`,
      'X-Client-Token': clientToken,
      'X-Client-Build': clientBuild,
      'x-tr-signature': `${timestamp}|2|${sigB64}`,
      'X-Play-Mode': '2',
      'X-Family-Mode': '0',
      'X-Idle-Data': '1',
      'X-Client-Info': clientInfoJson,
      'X-Forwarded-For': regionalIp,
      'X-Real-IP': regionalIp,
      'CF-Connecting-IP': regionalIp,
    };

    if (activeToken) {
      headers['Authorization'] = `Bearer ${activeToken}`;
      headers['X-Client-Status'] = '0';
    } else {
      headers['X-Client-Status'] = '1';
    }

    try {
      const resp = await fetchWithTimeout(url.toString(), {
        method,
        timeoutMs: 4200,
        headers,
        body: method === 'POST' || method === 'PUT' ? bodyString : undefined,
      });

      lastStatus = resp.status;
      lastRaw = await resp.text();

      const xUser = resp.headers.get('x-user');
      if (xUser) {
        try {
          const parsedUser = JSON.parse(xUser) as { token?: string };
          if (parsedUser.token) regionalVisitorTokens.set(region, parsedUser.token);
        } catch {
          // ignore
        }
      }

      if (!RETRY_STATUS_CODES.has(lastStatus)) {
        activeHostIdx = hostIdx;
        break;
      }
    } catch {
      // failover to next host
    }
  }

  // Safe 401/403 recovery with strict guard preventing visitor-login infinite recursion!
  if (
    allowTokenRetry &&
    endpoint !== VISITOR_LOGIN_ENDPOINT &&
    (lastStatus === 401 ||
      lastStatus === 403 ||
      lastRaw.includes('JWT token has expired') ||
      lastRaw.includes('"code":401') ||
      lastRaw.includes('"code": 401'))
  ) {
    regionalVisitorTokens.delete(region);
    await bootstrapGuestToken(region);
    return makeOfficialRequest(method, endpoint, queryParams, bodyString, region, undefined, false);
  }

  if (!lastRaw) {
    activeHostIdx = (startIdx + 1) % HOST_POOL.length;
    officialBffBlockedUntil = Date.now() + 2 * 60 * 1000;
    return null;
  }
  try {
    const parsed = JSON.parse(lastRaw) as Record<string, unknown>;
    if (isCacheable && !lastRaw.includes('JWT token has expired') && !lastRaw.includes('Internal Server Error')) {
      apiResponseCache.set(cacheKey, parsed, 5 * 60 * 1000);
    }
    return parsed;
  } catch {
    return null;
  }
}

function isAdultItem(raw: Record<string, unknown>): boolean {
  const item = (raw.subject as Record<string, unknown> | undefined) ?? raw;
  for (const key of ['isAdult', 'adult', 'is18Plus', 'isRestricted', 'nsfw']) {
    const v = item[key];
    if (v === true || String(v).toLowerCase() === 'true' || String(v) === '1') return true;
  }
  const ratingStr = [item.restriction, item.ageLimit, item.maturityRating, item.contentRating]
    .map(cleanString)
    .join(' ');
  if (ratingStr && /(18\+|r-?18|nc-?17|xxx|adult|\bx\b)/i.test(ratingStr)) return true;

  const genresRaw = item.genres ?? item.genre ?? item.tagList ?? item.categoryList ?? item.tags;
  const genreStr = Array.isArray(genresRaw)
    ? genresRaw
        .map((g) => (typeof g === 'object' && g !== null ? cleanString((g as Record<string, unknown>).name ?? (g as Record<string, unknown>).title) : cleanString(g)))
        .join(' ')
    : cleanString(genresRaw);
  if (genreStr && ADULT_GENRE_REGEX.test(genreStr)) return true;

  // Match title only (not description, avoiding false positives on regular R-rated movie plots)
  const titleStr = [item.title, item.name, item.subjectName].map(cleanString).join(' ');
  return ADULT_TITLE_REGEX.test(titleStr);
}

function extractImageUrl(obj: unknown): string {
  if (!obj) return '';
  if (typeof obj === 'string') return cleanString(obj);
  if (typeof obj === 'object') {
    const rec = obj as Record<string, unknown>;
    return cleanString(rec.url ?? rec.webpUrl ?? rec.thumbUrl);
  }
  return '';
}

function mapMovieBoxItem(raw: Record<string, unknown>): MovieSubject | null {
  if (isAdultItem(raw)) return null;
  const item = (raw.subject as Record<string, unknown> | undefined) ?? raw;
  const id = cleanString(item.subjectId ?? item.id);
  if (!id || id === '0') return null;

  const title = cleanString(
    item.title ??
      item.name ??
      item.subjectName ??
      item.subject_name ??
      item.categoryName ??
      item.content ??
      item.keyword ??
      item.itemName ??
      item.show_name ??
      item.showTitle ??
      item.titleName ??
      item.title_en ??
      raw.title ??
      raw.name,
  );
  if (!title) return null;

  // Skip promo banners masquerading as movies
  if (/diwali dhamaka|special offer|free premium|join communities|movieboxtv/i.test(title)) {
    return null;
  }

  let poster =
    extractImageUrl(item.poster) ||
    extractImageUrl(item.cover) ||
    extractImageUrl(item.image) ||
    extractImageUrl(item.img) ||
    extractImageUrl(item.horizontalPoster) ||
    extractImageUrl(item.horizontalCover);
  if (!poster) return null;
  if (poster.startsWith('//')) poster = `https:${poster}`;

  let backdrop =
    extractImageUrl(item.backdrop) ||
    extractImageUrl(item.horizontalPoster) ||
    extractImageUrl(item.horizontalCover) ||
    extractImageUrl(item.banner) ||
    poster;
  if (backdrop.startsWith('//')) backdrop = `https:${backdrop}`;

  const coverMap = (item.cover ?? item.poster ?? item.horizontalPoster) as Record<string, unknown> | undefined;
  const blurHash = cleanString(coverMap?.thumbnail ?? coverMap?.blurHash ?? item.blurHash) || null;
  const averageHueRaw = cleanString(
    coverMap?.averageHueDark ?? coverMap?.averageHueLight ?? coverMap?.averageHue ?? item.averageHueDark ?? item.averageHue,
  );
  const averageHue = averageHueRaw ? safeHexColor(averageHueRaw) : null;

  const ratingRaw = cleanString(item.imdbRatingValue ?? item.imdbRate ?? item.starRating ?? item.score ?? raw.rating);
  const rating = ratingRaw && ratingRaw !== '0' && ratingRaw !== '0.0' ? ratingRaw : null;

  const relRaw = cleanString(item.releaseDate ?? item.releaseTime ?? item.year ?? raw.year);
  const year = relRaw.length >= 4 ? relRaw.slice(0, 4) : relRaw || null;

  const durRaw = item.duration ?? item.runtime ?? item.minute ?? raw.duration;
  let duration: string | null = null;
  if (typeof durRaw === 'number' && durRaw > 0) {
    duration = `${durRaw} min`;
  } else {
    const durStr = cleanString(durRaw);
    if (durStr && durStr !== '0') {
      duration = /^\d+$/.test(durStr) ? `${durStr} min` : durStr;
    }
  }

  const subjectType = Number(item.subjectType ?? item.type ?? item.subject_type ?? 1);
  const isTvShow = subjectType === 2 || item.episodeCount != null || item.seasonCount != null || Array.isArray(item.seasons);

  const genresRaw = item.genres ?? item.genre ?? item.cats ?? item.category ?? item.tagList;
  const genres = Array.isArray(genresRaw)
    ? genresRaw
        .map((g) => (typeof g === 'object' && g !== null ? cleanString((g as Record<string, unknown>).name ?? (g as Record<string, unknown>).title) : cleanString(g)))
        .filter(Boolean)
    : cleanString(genresRaw)
        .split(/[,/•]/)
        .map((s) => s.trim())
        .filter(Boolean);

  const staffRaw = (item.cast ?? item.staffList ?? item.actorList) as unknown[] | undefined;
  const cast: CastMember[] = [];
  const seenCast = new Set<string>();
  for (const s of staffRaw ?? []) {
    if (typeof s === 'object' && s !== null) {
      const rec = s as Record<string, unknown>;
      const cName = cleanString(rec.name ?? rec.actorName);
      if (cName && !seenCast.has(cName)) {
        seenCast.add(cName);
        cast.push({
          name: cName,
          role: cleanString(rec.character ?? rec.role) || 'Cast',
          avatar: getOptimalImageUrl(cleanString(rec.avatarUrl ?? rec.avatar ?? rec.photo ?? rec.poster), 180),
        });
      }
    }
  }

  const dubs: string[] = [];
  const detectors: ResourceDetector[] = [];
  const dubsRaw = (item.dubs ?? item.audioList ?? item.languages) as unknown[] | undefined;
  if (Array.isArray(dubsRaw)) {
    for (const d of dubsRaw) {
      if (typeof d === 'object' && d !== null) {
        const rec = d as Record<string, unknown>;
        const lanName = cleanString(rec.lanName ?? rec.name ?? rec.language);
        const dubSid = cleanString(rec.subjectId);
        if (lanName) {
          dubs.push(lanName);
          if (dubSid) detectors.push({ resourceId: `dub_${dubSid}`, name: lanName });
        }
      } else if (cleanString(d)) {
        dubs.push(cleanString(d));
      }
    }
  }

  const resDetRaw = (item.resourceDetectors ?? raw.resourceDetectors) as Array<Record<string, unknown>> | undefined;
  for (const d of resDetRaw ?? []) {
    const rid = cleanString(d.resourceId);
    const dName = cleanString(d.name);
    if (rid && dName && !detectors.some((x) => x.resourceId === rid || x.resourceId === `res_${rid}`)) {
      detectors.push({ resourceId: rid.startsWith('res_') || rid.startsWith('dub_') ? rid : `res_${rid}`, name: dName });
    }
  }

  return {
    id,
    name: title,
    poster: getOptimalImageUrl(poster, 360),
    backdrop: getOptimalImageUrl(backdrop, 1080),
    description: cleanString(item.description),
    rating,
    year,
    genres,
    isTvShow,
    totalSeasons: Math.max(1, Number(item.seasonCount ?? 1) || 1),
    duration,
    cast,
    dubs,
    seasonList: [],
    resourceDetectors: detectors,
    blurHash,
    averageHue,
    provider: 'moviebox',
  };
}

function extractDetailPath(detailUrl: unknown): string {
  const s = cleanString(detailUrl);
  if (!s) return '';
  const m = s.match(/\/(?:detail|movies|tv)\/([^/?#]+)/i);
  if (m) return m[1];
  try {
    const parts = new URL(s).pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] ?? '';
  } catch {
    return s.replace(/^\/+|\/+$/g, '');
  }
}

async function discoverH5Domain(): Promise<string> {
  const cached = h5DomainCache.get('domain');
  if (cached) return cached;

  return dedupeInFlight('mb:h5:domain', async () => {
    const again = h5DomainCache.get('domain');
    if (again) return again;

    try {
      const res = await fetchWithTimeout(`${H5_API_BASE}/wefeed-h5api-bff/media-player/get-domain`, {
        timeoutMs: 6000,
        headers: { 'User-Agent': H5_UA, 'X-Client-Type': 'h5' },
      });
      if (res.ok) {
        const json = (await res.json()) as { data?: string };
        const domain = cleanString(json?.data).replace(/\/+$/, '');
        if (domain.startsWith('http')) {
          h5DomainCache.set('domain', domain, 15 * 60 * 1000);
          return domain;
        }
      }
    } catch {
      // fall through to default domain
    }
    h5DomainCache.set('domain', H5_FALLBACK_DOMAIN, 5 * 60 * 1000);
    return H5_FALLBACK_DOMAIN;
  });
}

interface H5PlayResult {
  domain: string;
  streams: Array<Record<string, unknown>>;
  firstStreamId: string;
}

async function fetchH5PlayStreams(
  subjectId: string,
  detailPath: string,
  isMovie: boolean,
  season: number,
  episode: number,
  region: string,
): Promise<H5PlayResult> {
  const domain = await discoverH5Domain();
  if (!detailPath) return { domain, streams: [], firstStreamId: '' };

  const se = isMovie ? 0 : season;
  const ep = isMovie ? 0 : episode;
  const url = `${domain}/wefeed-h5api-bff/subject/play?subjectId=${encodeURIComponent(subjectId)}&se=${se}&ep=${ep}&detailPath=${encodeURIComponent(detailPath)}`;
  const tz = REGION_TIMEZONES[region.toUpperCase()] ?? 'Asia/Kolkata';

  try {
    const res = await fetchWithTimeout(url, {
      timeoutMs: 9000,
      headers: {
        Accept: 'application/json',
        Referer: `${domain}/spa/videoPlayPage/movies/${detailPath}`,
        'x-client-info': JSON.stringify({ timezone: tz }),
        Cookie: `uuid=${H5_UUID}`,
        'User-Agent': H5_UA,
      },
    });
    if (!res.ok) return { domain, streams: [], firstStreamId: '' };
    const json = (await res.json()) as { data?: Record<string, unknown> };
    const d = json?.data ?? {};
    const mp4Streams = (d.streams as Array<Record<string, unknown>> | undefined) ?? [];
    const hlsStreams = (d.hls as Array<Record<string, unknown>> | undefined) ?? [];
    const dashStreams = (d.dash as Array<Record<string, unknown>> | undefined) ?? [];
    const combined = [...mp4Streams, ...hlsStreams, ...dashStreams].filter((s) =>
      cleanString(s?.url).startsWith('http'),
    );
    const firstStreamId = cleanString(combined[0]?.id);
    return { domain, streams: combined, firstStreamId };
  } catch {
    return { domain, streams: [], firstStreamId: '' };
  }
}

async function fetchNmbGuestToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh) {
    const cached = h5GuestTokenCache.get('guest');
    if (cached && !isTokenExpired(cached)) return cached;
  } else {
    h5GuestTokenCache.delete('guest');
  }

  return dedupeInFlight(`mb:h5:guest:${forceRefresh ? 'refresh' : 'cached'}`, async () => {
    if (!forceRefresh) {
      const again = h5GuestTokenCache.get('guest');
      if (again && !isTokenExpired(again)) return again;
    }

    try {
      const res = await fetchWithTimeout(`${H5_API_BASE}/wefeed-h5api-bff/country-code`, {
        timeoutMs: 6000,
        headers: { Accept: 'application/json', Origin: NMB_SITE_ORIGIN, 'User-Agent': H5_UA },
      });
      const xUser = res.headers.get('x-user');
      if (xUser) {
        const parsed = JSON.parse(xUser) as { token?: string };
        const tok = cleanString(parsed?.token);
        if (tok) {
          h5GuestTokenCache.set('guest', tok, 20 * 60 * 1000);
          return tok;
        }
      }
    } catch {
      // ignore token failure
    }
    return '';
  });
}

async function makeH5Request(
  method: 'GET' | 'POST',
  pathAndQuery: string,
  opts: {
    bodyObj?: Record<string, unknown>;
    region?: string;
    auth?: boolean;
    referer?: string;
    timeoutMs?: number;
  } = {},
): Promise<Record<string, unknown> | null> {
  const { bodyObj, region = 'IN', auth = false, referer, timeoutMs = 8000 } = opts;
  const tz = REGION_TIMEZONES[region.toUpperCase()] ?? 'Asia/Kolkata';

  const sendOnce = async (forceRefresh: boolean) => {
    const token = auth ? await fetchNmbGuestToken(forceRefresh) : '';
    const res = await fetchWithTimeout(`${H5_API_BASE}${pathAndQuery}`, {
      method,
      timeoutMs,
      headers: {
        Accept: 'application/json',
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        'X-Client-Info': JSON.stringify({ timezone: tz }),
        'X-Request-Lang': 'en',
        'X-Vip-Restrict': '1',
        'X-No-High-Risk-Restrict': '1',
        Origin: NMB_SITE_ORIGIN,
        Referer: referer ?? `${NMB_SITE_ORIGIN}/`,
        'User-Agent': H5_UA,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: method === 'POST' ? JSON.stringify(bodyObj ?? {}) : undefined,
    });
    const text = await res.text();
    try {
      return { status: res.status, json: JSON.parse(text) as Record<string, unknown>, text };
    } catch {
      return { status: res.status, json: null, text };
    }
  };

  try {
    let attempt = await sendOnce(false);
    if (auth && (attempt.status === 400 || attempt.status === 401 || /invalid token|expired/i.test(attempt.text))) {
      attempt = await sendOnce(true);
    }
    return attempt.json;
  } catch {
    return null;
  }
}

async function fetchNmbPlayStreams(
  subjectId: string,
  detailPath: string,
  isMovie: boolean,
  season: number,
  episode: number,
  region: string,
): Promise<H5PlayResult> {
  if (!detailPath) return { domain: NMB_SITE_ORIGIN, streams: [], firstStreamId: '' };
  const token = await fetchNmbGuestToken();
  const se = isMovie ? 0 : season;
  const ep = isMovie ? 0 : episode;
  const tz = REGION_TIMEZONES[region.toUpperCase()] ?? 'Asia/Kolkata';
  const url = `${H5_API_BASE}/wefeed-h5api-bff/subject/play?subjectId=${encodeURIComponent(subjectId)}&se=${se}&ep=${ep}&detailPath=${encodeURIComponent(detailPath)}&streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1`;

  try {
    const res = await fetchWithTimeout(url, {
      timeoutMs: 9000,
      headers: {
        Accept: 'application/json',
        'X-Client-Info': JSON.stringify({ timezone: tz }),
        'X-Request-Lang': 'en',
        'X-Vip-Restrict': '1',
        'X-No-High-Risk-Restrict': '1',
        Origin: NMB_SITE_ORIGIN,
        Referer: `${NMB_SITE_ORIGIN}/movies/${detailPath}?id=${encodeURIComponent(subjectId)}&type=/movie/detail&detailSe=&detailEp=&lang=en`,
        'User-Agent': H5_UA,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) return { domain: NMB_SITE_ORIGIN, streams: [], firstStreamId: '' };
    const json = (await res.json()) as { data?: Record<string, unknown> };
    const d = json?.data ?? {};
    const mp4Streams = (d.streams as Array<Record<string, unknown>> | undefined) ?? [];
    const hlsStreams = (d.hls as Array<Record<string, unknown>> | undefined) ?? [];
    const dashStreams = (d.dash as Array<Record<string, unknown>> | undefined) ?? [];
    const combined: Array<Record<string, unknown>> = [...mp4Streams, ...hlsStreams, ...dashStreams]
      .filter((s) => cleanString(s?.url).startsWith('http'))
      .map((s) => {
        const hdrs: Record<string, string> = {
          Referer: `${NMB_SITE_ORIGIN}/`,
          Origin: NMB_SITE_ORIGIN,
          'User-Agent': H5_UA,
        };
        const sk = cleanString(s.signHeaderKey);
        const sc = cleanString(s.signCookie);
        if (sk && sc) hdrs[sk] = sc;
        return { ...s, __h5Headers: hdrs } as Record<string, unknown>;
      });
    const firstStreamId = cleanString(combined[0]?.id);
    return { domain: NMB_SITE_ORIGIN, streams: combined, firstStreamId };
  } catch {
    return { domain: NMB_SITE_ORIGIN, streams: [], firstStreamId: '' };
  }
}

async function fetchH5Captions(
  domain: string,
  subjectId: string,
  streamId: string,
  detailPath: string,
  region: string,
): Promise<SubtitleItem[]> {
  if (!streamId || !detailPath) return [];
  const tz = REGION_TIMEZONES[region.toUpperCase()] ?? 'Asia/Kolkata';
  const targetBase = domain === NMB_SITE_ORIGIN ? H5_API_BASE : domain;
  const token = targetBase === H5_API_BASE ? await fetchNmbGuestToken() : '';
  const url = `${targetBase}/wefeed-h5api-bff/subject/caption?subjectId=${encodeURIComponent(subjectId)}&id=${encodeURIComponent(streamId)}&detailPath=${encodeURIComponent(detailPath)}`;
  try {
    const res = await fetchWithTimeout(url, {
      timeoutMs: 7000,
      headers: {
        Accept: 'application/json',
        'x-client-info': JSON.stringify({ timezone: tz }),
        Cookie: `uuid=${H5_UUID}`,
        Origin: NMB_SITE_ORIGIN,
        Referer: `${NMB_SITE_ORIGIN}/movies/${detailPath}?id=${encodeURIComponent(subjectId)}&type=/movie/detail&detailSe=&detailEp=&lang=en`,
        'User-Agent': H5_UA,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { data?: { captions?: Array<Record<string, unknown>> } };
    const caps = json?.data?.captions ?? [];
    return caps
      .map((sub): SubtitleItem | null => {
        const u = cleanString(sub.url);
        if (!u) return null;
        return {
          language: cleanString(sub.lanName || sub.lan) || 'English',
          langCode: cleanString(sub.lan),
          url: `/api/proxy/subtitle?u=${encodeURIComponent(u)}`,
          format: 'vtt',
          source: 'MovieBox',
        };
      })
      .filter((x): x is SubtitleItem => x !== null);
  } catch {
    return [];
  }
}

async function getMovieBoxH5HomeFeed(categoryId = 0): Promise<HomeFeedResponse | null> {
  try {
    const res = await fetchWithTimeout(`${H5_API_BASE}/wefeed-h5api-bff/home?host=moviebox.ph`, {
      timeoutMs: 8000,
      headers: { 'User-Agent': H5_UA, Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { operatingList?: Array<Record<string, unknown>> } };
    const ops = json?.data?.operatingList ?? [];
    if (ops.length === 0) return null;

    const sections: CategorySection[] = [];
    const flatItems: MovieSubject[] = [];
    const seenIds = new Set<string>();

    for (const op of ops) {
      const opType = cleanString(op.type || 'SUBJECTS_MOVIE').toUpperCase();
      const opTitle = cleanString(op.title || op.name);
      if (
        opType.includes('FILTER') ||
        opType.includes('CUSTOM') ||
        opType.includes('SPORT_LIVE') ||
        /join us|update now|early learning|viral shorts|hot tv channels|categories/i.test(opTitle)
      ) {
        continue;
      }

      const bannerBlock = op.banner as Record<string, unknown> | undefined;
      const rawList = (bannerBlock?.items ?? op.subjects ?? []) as Array<Record<string, unknown>>;
      const mapped = rawList
        .filter((it) => !cleanString(it.title).includes('Communities'))
        .map(mapMovieBoxItem)
        .filter((x): x is MovieSubject => x !== null);
      if (!mapped.length) continue;

      for (const m of mapped) {
        if (!seenIds.has(m.id)) {
          seenIds.add(m.id);
          flatItems.push(m);
        }
      }

      sections.push({
        title: opTitle || (opType.includes('BANNER') ? 'Spotlight' : 'Featured'),
        type: opType,
        items: mapped,
        deepLink: cleanString(op.deepLink ?? op.url ?? op.link),
        rankingListId: cleanString(op.rankingListId),
      });
    }

    if (sections.length === 0) return null;
    sections.sort((a, b) => {
      const aBanner = a.type.includes('BANNER') || a.type.includes('SPOTLIGHT') ? 0 : 1;
      const bBanner = b.type.includes('BANNER') || b.type.includes('SPOTLIGHT') ? 0 : 1;
      return aBanner - bBanner;
    });

    return {
      sections,
      items: flatItems,
      categories: [],
      provider: 'moviebox',
      categoryId,
    };
  } catch {
    return null;
  }
}

function isMovieBoxTrapUrl(url: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  return (
    lower.includes('notice.mp4') ||
    lower.includes('macdn.aoneroom.com') ||
    lower.includes('please_update') ||
    lower.includes('update_app') ||
    lower.includes('1c7de0bd3393702d9191801f15f88f8d') ||
    lower.includes('9a0461bc39da389663bf3dbb17091d3f') ||
    lower.includes('80da52722ee7de7a4303290af6783424') ||
    lower.includes('b164fbfb43')
  );
}

function decodeUrlPrefixFromCookie(cookie: string): string | null {
  if (!cookie.includes('urlprefix=')) return null;
  try {
    const start = cookie.indexOf('urlprefix=') + 'urlprefix='.length;
    let end = cookie.indexOf(':', start);
    if (end === -1) end = cookie.indexOf(';', start);
    if (end === -1) end = cookie.length;
    let b64 = cookie.slice(start, end).trim();
    const pad = (4 - (b64.length % 4)) % 4;
    b64 += '='.repeat(pad);
    const decoded = Buffer.from(b64, 'base64').toString('utf8').trim();
    if (!decoded.startsWith('http')) return null;
    return decoded.endsWith('/') ? `${decoded}index.m3u8` : `${decoded}/index.m3u8`;
  } catch {
    return null;
  }
}

export async function getMovieBoxHomeFeed(categoryId = 0, page = 1, region = 'IN'): Promise<HomeFeedResponse> {
  let effectiveRegion = region.toUpperCase();
  const regionOverrides: Record<number, string> = {
    14: 'ID', 15: 'PH', 20: 'FR', 21: 'ID', 22: 'PH', 26: 'PK', 28: 'NG', 29: 'MY', 34: 'BD',
  };
  if (regionOverrides[categoryId]) effectiveRegion = regionOverrides[categoryId];

  // For main Home page (page 1), prefer the rich MovieBox H5 home feed (29 curated sections vs mobile's single dub row)
  if (categoryId === 0 && page === 1 && effectiveRegion === 'IN') {
    const h5Home = await getMovieBoxH5HomeFeed(categoryId);
    if (h5Home && h5Home.sections.length >= 3) {
      return h5Home;
    }
  }

  const tabId = categoryId === 0 ? '1' : String(categoryId);
  let res = await makeOfficialRequest(
    'GET',
    '/wefeed-mobile-bff/tab-operating',
    { tabId, page: String(page), perPage: '50', pageSize: '50' },
    '',
    effectiveRegion,
  );

  let data = (res?.data as Record<string, unknown> | undefined) ?? {};
  let rawOps = (data.operatingList ?? data.list ?? data.sections ?? []) as Array<Record<string, unknown>>;

  // Retry fallback regions for Anime (8) / Asian (18) or empty Home
  if (rawOps.length === 0 && (categoryId === 8 || categoryId === 18)) {
    for (const r of ['US', 'PH', 'ID']) {
      res = await makeOfficialRequest(
        'GET',
        '/wefeed-mobile-bff/tab-operating',
        { tabId, page: String(page), perPage: '50', pageSize: '50' },
        '',
        r,
      );
      data = (res?.data as Record<string, unknown> | undefined) ?? {};
      rawOps = (data.operatingList ?? data.list ?? data.sections ?? []) as Array<Record<string, unknown>>;
      if (rawOps.length > 0) break;
    }
  }

  const sections: CategorySection[] = [];
  const flatItems: MovieSubject[] = [];
  const seenIds = new Set<string>();

  for (const op of rawOps) {
    const opType = cleanString(op.type || 'SUBJECTS_MOVIE').toUpperCase();
    const opTitle = cleanString(op.title || op.name);

    // Filter out non-content promo/actor widgets
    if (
      opType.includes('FILTER') ||
      opType.includes('ACTOR') ||
      opType.includes('STAR') ||
      opType.includes('SINGLE_IMAGE') ||
      /join us|watch on tv|get free premium|diwali|offer|categories/i.test(opTitle)
    ) {
      continue;
    }

    const bannerBlock = op.banner as Record<string, unknown> | undefined;
    const rawList = (bannerBlock?.items ?? op.subjects ?? op.items ?? op.list ?? []) as Array<Record<string, unknown>>;
    const mapped = rawList.map(mapMovieBoxItem).filter((x): x is MovieSubject => x !== null);
    if (!mapped.length) continue;

    for (const m of mapped) {
      if (!seenIds.has(m.id)) {
        seenIds.add(m.id);
        flatItems.push(m);
      }
    }

    const deepLink = cleanString(op.deepLink ?? op.url ?? op.link);
    sections.push({
      title: opTitle || (opType.includes('BANNER') ? 'Spotlight' : 'Featured'),
      type: opType,
      items: mapped,
      deepLink,
      rankingListId: cleanString(op.rankingListId),
    });
  }

  // Fallback to top-rec if operating list returned nothing
  if (flatItems.length === 0) {
    const topRec = await makeOfficialRequest('POST', '/wefeed-mobile-bff/subject-api/top-rec', {}, '{}', effectiveRegion);
    const recData = (topRec?.data as Record<string, unknown> | undefined) ?? {};
    const recItems = ((recData.items ?? recData.list ?? []) as Array<Record<string, unknown>>)
      .map(mapMovieBoxItem)
      .filter((x): x is MovieSubject => x !== null);
    if (recItems.length > 0) {
      flatItems.push(...recItems);
      sections.push({
        title: 'Recommended For You',
        type: 'SUBJECTS_MOVIE',
        items: recItems,
        deepLink: '',
        rankingListId: '',
      });
    }
  }

  // Place BANNER sections first so hero carousel picks them up cleanly
  sections.sort((a, b) => {
    const aBanner = a.type.includes('BANNER') || a.type.includes('SPOTLIGHT') ? 0 : 1;
    const bBanner = b.type.includes('BANNER') || b.type.includes('SPOTLIGHT') ? 0 : 1;
    return aBanner - bBanner;
  });

  if (sections.length === 0) {
    const h5Home = await getMovieBoxH5HomeFeed(categoryId);
    if (h5Home && h5Home.sections.length > 0) {
      if (categoryId === 0) return h5Home;
      const filterItem = (item: MovieSubject) => {
        if (categoryId === 2) return !item.isTvShow;
        if (categoryId === 3) return item.isTvShow;
        if (categoryId === 8) return item.genres.some((g) => /animat|anime/i.test(g));
        return true;
      };
      const filteredSections = h5Home.sections
        .map((s) => ({ ...s, items: s.items.filter(filterItem) }))
        .filter((s) => s.items.length > 0);
      if (filteredSections.length > 0) {
        return {
          ...h5Home,
          sections: filteredSections,
          items: h5Home.items.filter(filterItem),
          categoryId,
        };
      }
      return h5Home;
    }
  }

  return {
    sections,
    items: flatItems,
    categories: [],
    provider: 'moviebox',
    categoryId,
  };
}

export async function getMovieBoxSectionCatalog(params: {
  deepLink?: string;
  rankingListId?: string;
  page?: number;
  region?: string;
  categoryType?: string;
}): Promise<{ items: MovieSubject[]; categories: RankingCategory[] }> {
  const { deepLink = '', rankingListId = '', page = 1, region = 'IN', categoryType } = params;

  if (deepLink.includes('playlist') || deepLink.includes('label=') || deepLink.includes('recType=')) {
    const parsedUrl = new URL(deepLink.startsWith('http') ? deepLink : `https://local.host${deepLink.startsWith('/') ? '' : '/'}${deepLink}`);
    const query: Record<string, string> = {
      page: String(page),
      perPage: '40',
      tabId: parsedUrl.searchParams.get('tabId') ?? '0',
    };
    for (const key of ['label', 'category', 'recType', 'topIds']) {
      const v = parsedUrl.searchParams.get(key);
      if (v) query[key] = v;
    }
    const res = await makeOfficialRequest('GET', '/wefeed-mobile-bff/playlist/content', query, '', region);
    const d = (res?.data as Record<string, unknown> | undefined) ?? {};
    const list = ((d.items ?? d.list ?? d.subjectList ?? []) as Array<Record<string, unknown>>)
      .map(mapMovieBoxItem)
      .filter((x): x is MovieSubject => x !== null);
    if (list.length > 0) return { items: list, categories: [] };
  }

  if (deepLink.includes('/home/category') || deepLink.includes('categoryType=')) {
    const typeVal = categoryType || deepLink.split('categoryType=')[1]?.split('&')[0] || 'all';
    const res = await makeOfficialRequest(
      'POST',
      '/wefeed-mobile-bff/subject-api/genre-top',
      {},
      JSON.stringify({ type: typeVal, page, perPage: 40 }),
      region,
    );
    const d = (res?.data as Record<string, unknown> | undefined) ?? {};
    const list = ((d.items ?? d.list ?? d.subjectList ?? []) as Array<Record<string, unknown>>)
      .map(mapMovieBoxItem)
      .filter((x): x is MovieSubject => x !== null);
    if (list.length > 0) return { items: list, categories: [] };
  }

  const res = await makeOfficialRequest(
    'GET',
    '/wefeed-mobile-bff/tab/ranking-list',
    {
      tabId: '2',
      categoryType: categoryType || 'all',
      page: String(page),
      perPage: '60',
      ...(rankingListId ? { rankingListId } : {}),
    },
    '',
    region,
  );
  const d = (res?.data as Record<string, unknown> | undefined) ?? {};
  const list = ((d.subjectList ?? d.items ?? d.list ?? []) as Array<Record<string, unknown>>)
    .map(mapMovieBoxItem)
    .filter((x): x is MovieSubject => x !== null);
  const categories: RankingCategory[] = ((d.categoryList as Array<Record<string, unknown>> | undefined) ?? [])
    .map((c) => ({ name: cleanString(c.name || c.title), type: cleanString(c.type || c.categoryType) }))
    .filter((c) => c.name && c.type);

  if (list.length > 0) return { items: list, categories };

  // Fallback to H5 rank-list / home feed when mobile BFF is unavailable
  const h5Rank = await makeH5Request('GET', '/wefeed-h5api-bff/subject/rank-list', { region });
  const h5Lists = (h5Rank?.data as Array<Record<string, unknown>> | undefined) ?? [];
  const h5ItemsRaw = h5Lists.flatMap((entry) => ((entry.items ?? entry.subjects ?? []) as Array<Record<string, unknown>>));
  const h5Mapped = h5ItemsRaw.map(mapMovieBoxItem).filter((x): x is MovieSubject => x !== null);
  if (h5Mapped.length > 0) return { items: h5Mapped, categories };

  const h5Home = await getMovieBoxH5HomeFeed(0);
  return { items: h5Home?.items ?? [], categories };
}

export async function searchMovieBox(query: string, page = 1, region = 'IN'): Promise<MovieSubject[]> {
  const clean = query.trim();
  if (!clean || ADULT_TITLE_REGEX.test(clean)) return [];

  const startPage = (page - 1) * 3 + 1;
  const pageResponses = await Promise.all(
    [0, 1, 2].map((offset) =>
      makeOfficialRequest(
        'POST',
        '/wefeed-mobile-bff/subject-api/search',
        {},
        JSON.stringify({ keyword: clean, page: startPage + offset, pageSize: 20 }),
        region,
      ),
    ),
  );

  const seen = new Set<string>();
  const results: MovieSubject[] = [];
  for (const res of pageResponses) {
    const d = (res?.data as Record<string, unknown> | undefined) ?? {};
    const list = (d.items ?? d.list ?? d.subjects ?? []) as Array<Record<string, unknown>>;
    for (const raw of list) {
      const mapped = mapMovieBoxItem(raw);
      if (mapped && !seen.has(mapped.id)) {
        seen.add(mapped.id);
        results.push(mapped);
      }
    }
  }

  // Fallback to H5 Web BFF search (unblocked from cloud/Render IPs)
  if (results.length === 0) {
    const h5Search = await makeH5Request('POST', '/wefeed-h5api-bff/subject/search', {
      bodyObj: { keyword: clean, page, perPage: 30 },
      region,
      auth: true,
    });
    const d = (h5Search?.data as Record<string, unknown> | undefined) ?? {};
    const list = (d.items ?? d.list ?? d.subjects ?? []) as Array<Record<string, unknown>>;
    for (const raw of list) {
      const mapped = mapMovieBoxItem(raw);
      if (mapped && !seen.has(mapped.id)) {
        seen.add(mapped.id);
        results.push(mapped);
      }
    }
  }
  return results;
}

export async function getMovieBoxSearchSuggestions(query: string, region = 'IN'): Promise<string[]> {
  if (query.trim()) {
    const res = await makeOfficialRequest(
      'POST',
      '/wefeed-mobile-bff/subject-api/search',
      {},
      JSON.stringify({ keyword: query.trim(), page: 1, pageSize: 12 }),
      region,
    );
    const d = (res?.data as Record<string, unknown> | undefined) ?? {};
    const list = (d.items ?? d.list ?? []) as Array<Record<string, unknown>>;
    const titles = list
      .map(mapMovieBoxItem)
      .filter((x): x is MovieSubject => x !== null)
      .map((x) => x.name)
      .slice(0, 10);
    if (titles.length > 0) return titles;

    const h5Sug = await makeH5Request('POST', '/wefeed-h5api-bff/subject/search-suggest', {
      bodyObj: { keyword: query.trim(), perPage: 10 },
      region,
    });
    const sugItems = ((h5Sug?.data as Record<string, unknown> | undefined)?.items as Array<Record<string, unknown>>) ?? [];
    return sugItems.map((i) => cleanString(i.word ?? i.title)).filter(Boolean).slice(0, 10);
  }

  const trend = await makeOfficialRequest('POST', '/wefeed-mobile-bff/subject-api/trending/v2', {}, '{}', region);
  const d = (trend?.data as Record<string, unknown> | undefined) ?? {};
  const list = (d.subjectList ?? d.items ?? d.list ?? []) as Array<Record<string, unknown>>;
  const titles = list
    .map(mapMovieBoxItem)
    .filter((x): x is MovieSubject => x !== null)
    .map((x) => x.name);
  if (titles.length > 0) return titles.slice(0, 10);

  const rank = await makeOfficialRequest(
    'GET',
    '/wefeed-mobile-bff/subject-api/search-rank/v2',
    { page: '1', pageSize: '12' },
    '',
    region,
  );
  const rd = (rank?.data as Record<string, unknown> | undefined) ?? {};
  const rList = (rd.everyoneSearch ?? rd.hotSearch ?? rd.list ?? []) as Array<Record<string, unknown>>;
  const rankTitles = rList.map((r) => cleanString(r.title ?? r.keyword ?? r.name)).filter(Boolean).slice(0, 10);
  if (rankTitles.length > 0) return rankTitles;

  const h5Rank = await makeH5Request('GET', '/wefeed-h5api-bff/subject/rank-list', { region });
  const h5List = (h5Rank?.data as Array<Record<string, unknown>> | undefined) ?? [];
  const h5Items = (h5List[0]?.items ?? h5List[0]?.subjects ?? []) as Array<Record<string, unknown>>;
  return h5Items.map((i) => cleanString(i.title ?? i.name)).filter(Boolean).slice(0, 10);
}

async function fetchH5SubjectDetailRaw(
  subjectId: string,
  region: string,
): Promise<{ subjectData: Record<string, unknown> | null; seasons: Array<Record<string, unknown>> }> {
  const h5Res = await makeH5Request('GET', `/wefeed-h5api-bff/detail?subjectId=${encodeURIComponent(subjectId)}`, {
    region,
  });
  const h5Data = (h5Res?.data as Record<string, unknown> | undefined) ?? null;
  const subj = (h5Data?.subject as Record<string, unknown> | undefined) ?? null;
  if (!subj) return { subjectData: null, seasons: [] };

  const resource = (h5Data?.resource as Record<string, unknown> | undefined) ?? {};
  const allH5Seasons = (resource.seasons as Array<Record<string, unknown>> | undefined) ?? [];
  const tvSeasons = allH5Seasons.filter(
    (s) => Number(s.se ?? 0) > 0 || Number(s.maxEp ?? 0) > 0 || cleanString(s.allEp) !== '',
  );
  const h5Stars = (h5Data?.stars as Array<Record<string, unknown>> | undefined) ?? [];

  const mergedSubject: Record<string, unknown> = {
    ...subj,
    ...(h5Stars.length > 0 && !subj.staffList ? { staffList: h5Stars } : {}),
    ...(tvSeasons.length > 0 && !subj.seasons ? { seasons: tvSeasons } : {}),
  };
  return { subjectData: mergedSubject, seasons: tvSeasons };
}

export async function getMovieBoxDetail(
  rawId: string,
  region = 'IN',
): Promise<{ detail: MovieSubject | null; recommendations: MovieSubject[] }> {
  const subjectId = rawId.replace(/^(moviebox_|mb_)/, '');

  const [detailRes, seasonRes, recRes] = await Promise.all([
    makeOfficialRequest('GET', '/wefeed-mobile-bff/subject-api/get', { subjectId }, '', region),
    makeOfficialRequest('GET', '/wefeed-mobile-bff/subject-api/season-info/v2', { subjectId }, '', region),
    makeOfficialRequest(
      'POST',
      '/wefeed-mobile-bff/subject-api/detail-rec',
      {},
      JSON.stringify({ subjectId, page: 1, pageSize: 20 }),
      region,
    ),
  ]);

  let rawData = (detailRes?.data as Record<string, unknown> | undefined) ?? null;
  let h5FallbackSeasons: Array<Record<string, unknown>> = [];
  if (!rawData) {
    const h5 = await fetchH5SubjectDetailRaw(subjectId, region);
    rawData = h5.subjectData;
    h5FallbackSeasons = h5.seasons;
  }
  if (!rawData) return { detail: null, recommendations: [] };

  const mapped = mapMovieBoxItem(rawData);
  if (!mapped) return { detail: null, recommendations: [] };

  // Parse seasons & episodes cleanly
  const sData = (seasonRes?.data as Record<string, unknown> | undefined) ?? {};
  let rawSeasons = (sData.seasons ?? sData.seasonList ?? sData.list ?? rawData.seasons ?? h5FallbackSeasons ?? []) as Array<
    Record<string, unknown>
  >;
  if (rawSeasons.length === 0 && mapped.isTvShow) {
    const h5 = await fetchH5SubjectDetailRaw(subjectId, region);
    if (h5.seasons.length > 0) rawSeasons = h5.seasons;
  }

  const seasonList: SeasonInfo[] = [];
  for (const s of rawSeasons) {
    const seNum = Number(s.se ?? s.season ?? s.seasonNumber ?? 1) || 1;
    const epList: EpisodeInfo[] = [];
    const rawEps = (s.episodeList ?? s.episodes ?? s.epList) as Array<Record<string, unknown>> | undefined;

    if (Array.isArray(rawEps) && rawEps.length > 0) {
      for (const ep of rawEps) {
        const epNum = Number(ep.ep ?? ep.episode ?? ep.episodeNumber ?? 1) || 1;
        epList.push({
          episode: epNum,
          title: cleanString(ep.title ?? ep.name) || `Episode ${epNum}`,
          duration: cleanString(ep.duration ?? ep.runtime) || '45 min',
          stillPath: getOptimalImageUrl(cleanString(ep.stillPath ?? ep.poster), 360),
        });
      }
    } else {
      const maxEp = Number(s.maxEp ?? s.max_ep ?? 0) || 0;
      const allEpStr = cleanString(s.allEp);
      const epNumbers: number[] = allEpStr
        ? allEpStr
            .split(',')
            .map((n) => parseInt(n.trim(), 10))
            .filter((n) => Number.isFinite(n) && n > 0)
        : Array.from({ length: maxEp }, (_, idx) => idx + 1);

      for (const epNum of epNumbers) {
        epList.push({
          episode: epNum,
          title: `Episode ${epNum}`,
          duration: '45 min',
          stillPath: mapped.backdrop || mapped.poster,
        });
      }
    }

    const resRaw = (s.resolutions as unknown[] | undefined) ?? [];
    const resolutions: number[] = [];
    const resolutionEpCounts: Record<string, number> = {};
    for (const r of resRaw) {
      if (typeof r === 'object' && r !== null) {
        const rec = r as Record<string, unknown>;
        const rv = Number(rec.resolution ?? 0);
        const ev = Number(rec.epNum ?? 0);
        if (rv > 0) {
          resolutions.push(rv);
          resolutionEpCounts[String(rv)] = ev;
        }
      } else if (Number(r) > 0) {
        resolutions.push(Number(r));
      }
    }

    if (epList.length > 0) {
      seasonList.push({ season: seNum, episodeList: epList, resolutions, resolutionEpCounts });
    }
  }

  let recData = (recRes?.data as Record<string, unknown> | undefined) ?? null;
  if (!recData) {
    const h5Rec = await makeH5Request(
      'GET',
      `/wefeed-h5api-bff/subject/detail-rec?subjectId=${encodeURIComponent(subjectId)}&page=1&perPage=15`,
      { region },
    );
    recData = (h5Rec?.data as Record<string, unknown> | undefined) ?? {};
  }
  const recItems = (((recData?.items ?? recData?.list ?? []) as Array<Record<string, unknown>>))
    .map(mapMovieBoxItem)
    .filter((x): x is MovieSubject => x !== null)
    .slice(0, 15);

  return {
    detail: {
      ...mapped,
      isTvShow: mapped.isTvShow || seasonList.length > 0,
      totalSeasons: Math.max(mapped.totalSeasons, seasonList.length, 1),
      seasonList,
    },
    recommendations: recItems,
  };
}

function parseResolutionNumber(val: unknown): number {
  const s = cleanString(val);
  if (!s) return 0;
  if (/4k|2160/i.test(s)) return 2160;
  const m = s.match(/(\d{3,4})/);
  return m ? parseInt(m[1], 10) : 0;
}

function formatSizeLabel(rawSize: unknown): string {
  const num = Number(rawSize);
  if (Number.isFinite(num) && num > 1000) {
    if (num >= 1024 * 1024 * 1024) return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (num >= 1024 * 1024) return `${Math.round(num / (1024 * 1024))} MB`;
  }
  return cleanString(rawSize) || 'HD';
}

async function parseHlsMasterVariants(
  masterUrl: string,
  cookieStr: string,
): Promise<Array<{ quality: string; resolution: number; url: string; cookie: string }>> {
  try {
    const hdrs = parseCookieHeaderToHeaders(cookieStr);
    const { ok, text, finalUrl } = await fetchText(masterUrl, {
      timeoutMs: 7000,
      headers: {
        'User-Agent': hdrs['User-Agent'] ?? 'MovieBoxPro/16.2.1 (Android)',
        ...(hdrs.Referer ? { Referer: hdrs.Referer } : {}),
        ...(hdrs.Cookie ? { Cookie: hdrs.Cookie } : {}),
      },
    });
    if (!ok || !text.includes('#EXT-X-STREAM-INF')) return [];

    const variants: Array<{ quality: string; resolution: number; url: string; cookie: string }> = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
      const resMatch = line.match(/RESOLUTION=\d+x(\d+)/i);
      const height = resMatch ? parseInt(resMatch[1], 10) : 0;
      const nextLine = lines[i + 1]?.trim();
      if (height > 0 && nextLine && !nextLine.startsWith('#')) {
        const absUrl = new URL(nextLine, finalUrl).toString();
        const label = height >= 2160 ? '4K' : `${height}p`;
        variants.push({ quality: label, resolution: height, url: absUrl, cookie: cookieStr });
      }
    }
    return variants;
  } catch {
    return [];
  }
}

export async function getMovieBoxPlayInfo(
  rawId: string,
  season = 1,
  episode = 1,
  resourceId?: string,
  region = 'IN',
): Promise<PlayInfo> {
  const subjectId = rawId.replace(/^(moviebox_|mb_)/, '');

  const resolveSubjectMeta = async (id: string) => {
    const official = await makeOfficialRequest('GET', '/wefeed-mobile-bff/subject-api/get', { subjectId: id }, '', region);
    const officialData = (official?.data as Record<string, unknown> | undefined) ?? null;
    if (officialData && extractDetailPath(officialData.detailUrl ?? officialData.detailPath)) {
      return officialData;
    }
    const h5 = await fetchH5SubjectDetailRaw(id, region);
    return h5.subjectData ?? officialData ?? {};
  };

  const detailData = await resolveSubjectMeta(subjectId);
  const title = cleanString(detailData.title ?? detailData.name ?? detailData.subjectName);

  const typeNum = Number(detailData.subjectType ?? detailData.type ?? 1);
  const detailSeasons = (detailData.seasons as Array<Record<string, unknown>> | undefined) ?? [];
  const hasTvIndicators =
    Number(detailData.seNum ?? 0) > 0 ||
    detailData.episodeCount != null ||
    detailData.seasonCount != null ||
    detailSeasons.some((s) => Number(s.se ?? s.season ?? 0) > 0 || Number(s.maxEp ?? 0) > 0);
  const isMovie = typeNum === 1 && !hasTvIndicators;

  let allDetectors = (detailData.resourceDetectors as Array<Record<string, unknown>> | undefined) ?? [];
  const allDubs = (detailData.dubs as Array<Record<string, unknown>> | undefined) ?? [];
  const origDub = allDubs.find(
    (d) => d.original === true || String(d.original) === 'true' || cleanString(d.lanName).toLowerCase().includes('orig'),
  );
  const mainSubjectId = cleanString(origDub?.subjectId) || subjectId;

  let finalSubjectId = subjectId;
  let finalResourceId: string | undefined;

  if (!isMovie && season > 1) {
    const seasons = (detailData.seasons as Array<Record<string, unknown>> | undefined) ?? [];
    const targetSeasonObj = seasons.find(
      (s) => Number(s.se ?? s.season ?? s.seasonNumber) === season,
    );
    const sSubId = cleanString(targetSeasonObj?.subjectId);
    if (sSubId && sSubId !== '0') finalSubjectId = sSubId;
  }

  if (resourceId) {
    if (resourceId.startsWith('dub_')) finalSubjectId = resourceId.slice(4);
    else if (resourceId.startsWith('res_')) finalResourceId = resourceId.slice(4);
    else finalResourceId = resourceId;
  }

  // If switching dub/season to a different subjectId, fetch its detail metadata to get the exact H5 detailPath
  const targetDetailData =
    finalSubjectId !== subjectId
      ? await resolveSubjectMeta(finalSubjectId)
      : detailData;
  const detailPath =
    extractDetailPath(targetDetailData.detailUrl ?? targetDetailData.detailPath) ||
    extractDetailPath(detailData.detailUrl ?? detailData.detailPath);

  // PRIMARY ENGINES (parallel):
  // 1) MovieBox H5 domain (`mzfi.me`): returns direct 4K/1080p/720p/480p H.264 MP4 streams
  // 2) NotMovieBox H5 endpoint (`themoviebox.xyz` + `X-MB-Token`): unlocks 1080p/720p/480p adaptive DASH/HLS ladders
  const [h5Result, nmbResult] = await Promise.all([
    fetchH5PlayStreams(finalSubjectId, detailPath, isMovie, season, episode, region),
    fetchNmbPlayStreams(finalSubjectId, detailPath, isMovie, season, episode, region),
  ]);
  const h5Headers: Record<string, string> = {
    Referer: `${h5Result.domain}/`,
    Origin: h5Result.domain,
    'User-Agent': H5_UA,
  };

  let playData: Record<string, unknown> = {};
  let globalCookie = '';
  let rawStreams: Array<Record<string, unknown>> = [];
  const recoveredStreams: Array<Record<string, unknown>> = [];

  if (h5Result.streams.length > 0 || nmbResult.streams.length > 0) {
    for (const s of h5Result.streams) {
      recoveredStreams.push({
        ...s,
        __h5Headers: h5Headers,
      });
    }
    for (const s of nmbResult.streams) {
      recoveredStreams.push(s);
    }
  } else {
    // FALLBACK ENGINE: Mobile BFF play-info/v2 + resource/v2 (only when H5 returns empty)
    const playParams: Record<string, string> = {
      subjectId: finalSubjectId,
      isVip: 'true',
      ...(isMovie ? {} : { se: String(season), ep: String(episode) }),
      ...(finalResourceId ? { resourceId: finalResourceId } : {}),
    };

    const [playRes, r2Res] = await Promise.all([
      makeOfficialRequest('GET', '/wefeed-mobile-bff/subject-api/play-info/v2', playParams, '', region),
      makeOfficialRequest(
        'GET',
        '/wefeed-mobile-bff/subject-api/resource/v2',
        {
          subjectId: finalSubjectId,
          page: '1',
          perPage: '20',
          all: '1',
          startPosition: '1',
          endPosition: '1',
          pagerMode: '2',
          resolution: '0',
          isVip: 'true',
          ...(isMovie ? {} : { se: String(season), epFrom: String(episode), epTo: String(episode) }),
        },
        '',
        region,
      ),
    ]);

    playData = (playRes?.data as Record<string, unknown> | undefined) ?? {};
    globalCookie = cleanString(playRes?.signCookie ?? playData.signCookie);
    rawStreams = ((playData.streamList ?? playData.streams ?? []) as Array<Record<string, unknown>>).slice();

    const r2List = ((r2Res?.data as Record<string, unknown> | undefined)?.list as Array<Record<string, unknown>>) ?? [];
    for (const item of r2List) {
      const rLink = cleanString(item.resourceLink ?? item.downloadUrl ?? item.url);
      if (rLink) {
        rawStreams.push({
          url: rLink,
          resolution: parseResolutionNumber(item.resolution),
          signCookie: cleanString(item.signCookie),
          codecName: cleanString(item.codecName),
          id: cleanString(item.resourceId),
          size: item.size,
        });
      }
    }

    // Recover trap clips concurrently
    await Promise.all(
      rawStreams.map(async (st) => {
        const u = cleanString(st.url);
        if (!u) return;
        if (!isMovieBoxTrapUrl(u)) {
          recoveredStreams.push(st);
          return;
        }
        const stCookie = cleanString(st.signCookie) || globalCookie;
        const decoded = decodeUrlPrefixFromCookie(stCookie);
        if (decoded && !isMovieBoxTrapUrl(decoded)) {
          recoveredStreams.push({ ...st, url: decoded });
          return;
        }
        const rid = cleanString(st.id ?? st.resourceId);
        if (!rid) return;
        const recRes = await makeOfficialRequest(
          'GET',
          '/wefeed-mobile-bff/subject-api/resource-position/v2',
          {
            subjectId: finalSubjectId,
            resourceId: rid,
            failUrl: u,
            failCode: '404',
            resourceNum: '0',
            isVip: 'true',
          },
          '',
          region,
        );
        const recList = ((recRes?.data as Record<string, unknown> | undefined)?.list as Array<Record<string, unknown>>) ?? [];
        for (const item of recList) {
          const realLink = cleanString(item.resourceLink ?? item.url);
          if (realLink.startsWith('http') && !isMovieBoxTrapUrl(realLink)) {
            recoveredStreams.push({
              ...st,
              url: realLink,
              signCookie: cleanString(item.signCookie) || stCookie,
              resolution: parseResolutionNumber(item.resolution) || st.resolution,
            });
            break;
          }
        }
      }),
    );
  }

  // UGC + Sniffer fallback ONLY when zero valid streams exist yet
  if (recoveredStreams.length === 0) {
    const candidates = Array.from(new Set([finalSubjectId, mainSubjectId, subjectId].filter(Boolean)));
    for (const candId of candidates) {
      if (recoveredStreams.length > 0) break;
      const firstUgc = await makeOfficialRequest(
        'GET',
        '/wefeed-mobile-bff/ugc/video/first-by-subject',
        { subjectId: candId },
        '',
        region,
      );
      const ugcData = (firstUgc?.data as Record<string, unknown> | undefined) ?? {};
      const ugcVidId = cleanString(ugcData.ugcVideoId);
      const colId = cleanString((ugcData.belongToCollection as Record<string, unknown> | undefined)?.collectionId);

      if (colId) {
        const colRes = await makeOfficialRequest(
          'GET',
          '/wefeed-mobile-bff/ugc/collection/download-list',
          { collectionId: colId, page: '1', perPage: '50' },
          '',
          region,
        );
        const colItems = ((colRes?.data as Record<string, unknown> | undefined)?.items as Array<Record<string, unknown>>) ?? [];
        const matched = colItems.find((it) => {
          const se = Number(it.se ?? it.season ?? it.seasonNumber ?? season);
          const ep = Number(it.ep ?? it.episode ?? it.episodeNumber ?? it.order ?? 0);
          return se === season && ep === episode;
        }) ?? (season === 1 && episode === 1 ? colItems[0] : undefined);

        const resources = (matched?.resources as Array<Record<string, unknown>> | undefined) ?? [];
        for (const r of resources) {
          const rUrl = cleanString(r.url);
          if (rUrl && !isMovieBoxTrapUrl(rUrl)) {
            recoveredStreams.push({
              url: rUrl,
              resolution: parseResolutionNumber(r.resolutions ?? r.resolution ?? r.quality) || 720,
              size: r.size,
            });
          }
        }
      }

      if (recoveredStreams.length === 0 && ugcVidId && (isMovie || (season === 1 && episode === 1))) {
        const vidRes = await makeOfficialRequest(
          'GET',
          '/wefeed-mobile-bff/ugc/video/download',
          { ugcVideoId: ugcVidId },
          '',
          region,
        );
        const vItems = ((vidRes?.data as Record<string, unknown> | undefined)?.items as Array<Record<string, unknown>>) ?? [];
        for (const it of vItems) {
          for (const r of (it.resources as Array<Record<string, unknown>> | undefined) ?? []) {
            const rUrl = cleanString(r.url);
            if (rUrl && !isMovieBoxTrapUrl(rUrl)) {
              recoveredStreams.push({
                url: rUrl,
                resolution: parseResolutionNumber(r.resolutions ?? r.resolution ?? r.quality) || 720,
                size: r.size,
              });
            }
          }
        }
      }

      // Cloud Sniffer fallback (Engine 2) ONLY if UGC yielded nothing
      if (recoveredStreams.length === 0) {
        const page = Math.max(0, Math.floor((episode - 1) / 20));
        const resListResp = await makeOfficialRequest(
          'GET',
          '/wefeed-mobile-bff/subject-api/resource',
          { subjectId: candId, page: String(page), perPage: '20', pagerMode: '0' },
          '',
          region,
        );
        const rItems = ((resListResp?.data as Record<string, unknown> | undefined)?.list as Array<Record<string, unknown>>) ?? [];
        const match = rItems.find((it) => {
          const itEp = Number(it.ep ?? it.episode ?? 0);
          const itSe = Number(it.se ?? it.season ?? season);
          return itSe === season && itEp === episode;
        });
        const srcUrl = cleanString(match?.sourceUrl ?? match?.resourceLink);
        if (srcUrl && !isMovieBoxTrapUrl(srcUrl)) {
          const sniff = await makeOfficialRequest(
            'GET',
            '/wefeed-mobile-bff/sniff/config',
            { linkUrl: srcUrl, subjectId: candId },
            '',
            region,
          );
          const dlUrl = cleanString((sniff?.data as Record<string, unknown> | undefined)?.downloadUrl);
          if (dlUrl && !isMovieBoxTrapUrl(dlUrl)) {
            recoveredStreams.push({
              url: dlUrl,
              resolution: parseResolutionNumber(match?.resolution) || 720,
              size: match?.size,
            });
          }
        }
      }
    }
  }

  const extractStreamRes = (st: Record<string, unknown>): number => {
    const u = cleanString(st.url).toLowerCase();
    const urlMatch =
      u.match(/\/(2160|1080|720|480|360)p?\//) ??
      u.match(/_(2160|1080|720|480|360)_(?:h265|h264|hevc)/);
    if (urlMatch) return parseInt(urlMatch[1], 10);

    // Never grab the first number from a comma-separated list like "1080,720,480"
    const singleVal = st.resolution ?? st.quality;
    const singleStr = cleanString(singleVal);
    if (singleStr && !singleStr.includes(',')) {
      const parsed = parseResolutionNumber(singleStr);
      if (parsed > 0) return parsed;
    }

    const listStr = cleanString(st.resolutions);
    if (listStr && !listStr.includes(',')) {
      return parseResolutionNumber(listStr);
    }
    return 0;
  };

  // Score streams: prefer browser-compatible H.264 HLS/MP4 over HEVC DASH!
  const scoreStream = (s: Record<string, unknown>): number => {
    const u = cleanString(s.url).toLowerCase();
    const codec = cleanString(s.codecName).toLowerCase();
    const isHevc = u.includes('h265') || u.includes('x265') || u.includes('hev1') || codec.includes('hevc');
    const res = extractStreamRes(s);
    const fmtScore = u.includes('.m3u8') ? 4000 : u.includes('.mp4') ? 3000 : u.includes('.mpd') ? 2200 : 1000;
    return fmtScore + (isHevc ? -1500 : 800) + res;
  };

  recoveredStreams.sort((a, b) => scoreStream(b) - scoreStream(a));

  const streamList: StreamItem[] = [];
  const seenUrls = new Set<string>();
  const seenVariants = new Set<string>();
  const usedLabels = new Set<string>();

  for (const st of recoveredStreams) {
    const rawUrl = cleanString(st.url);
    if (!rawUrl || seenUrls.has(rawUrl)) continue;
    seenUrls.add(rawUrl);

    const cookieStr = cleanString(st.signCookie) || globalCookie;
    const h5Hdrs = st.__h5Headers as Record<string, string> | undefined;
    const hdrs = h5Hdrs ? { ...h5Hdrs } : parseCookieHeaderToHeaders(cookieStr);
    const resNum = extractStreamRes(st);
    const lowerUrl = rawUrl.toLowerCase();
    const codec = cleanString(st.codecName).toLowerCase();
    const isHevc = lowerUrl.includes('h265') || lowerUrl.includes('x265') || lowerUrl.includes('hev1') || codec.includes('hevc');
    const format: StreamItem['format'] = lowerUrl.includes('.m3u8') ? 'hls' : lowerUrl.includes('.mpd') ? 'dash' : 'mp4';
    const sizeLabel = formatSizeLabel(st.size);

    if (resNum > 0) {
      const variantKey = `${resNum}|${format}|${isHevc ? 'hevc' : 'h264'}|${sizeLabel}`;
      if (seenVariants.has(variantKey)) continue;
      seenVariants.add(variantKey);
    }

    const isPreviewUrl = lowerUrl.includes('/preview/');
    const baseLabel =
      resNum >= 2160
        ? '4K'
        : resNum > 0
          ? `${resNum}p`
          : isPreviewUrl
            ? 'Preview'
            : format === 'hls'
              ? 'Auto (HLS)'
              : format === 'dash'
                ? 'Auto (DASH)'
                : 'SD';
    const tag = format === 'dash' ? (isHevc ? 'DASH HEVC' : 'DASH') : isHevc ? `${format.toUpperCase()} HEVC` : format.toUpperCase();
    let label = usedLabels.has(baseLabel) || isHevc || format === 'dash' ? `${baseLabel} (${tag})` : baseLabel;
    if (usedLabels.has(label)) label = `${label} #${streamList.length + 1}`;
    usedLabels.add(label);

    streamList.push({
      quality: label,
      rawUrl,
      url: buildStreamProxyUrl(rawUrl, { headers: hdrs }),
      size: formatSizeLabel(st.size),
      cookie: h5Hdrs ? '' : cookieStr,
      headers: hdrs,
      format,
      provider: 'moviebox',
      playbackMode: 'proxied',
      requiresCustomHeaders: true,
      expiresAt: parseSignedUrlExpiry(rawUrl, hdrs),
    });
  }

  // If primary stream is HLS master, inspect variants to populate real quality choices
  const primaryHls = streamList.find((s) => s.format === 'hls');
  if (primaryHls?.rawUrl) {
    const variants = await parseHlsMasterVariants(primaryHls.rawUrl, primaryHls.cookie ?? '');
    for (const v of variants) {
      if (!seenUrls.has(v.url) && !streamList.some((x) => x.quality === v.quality)) {
        seenUrls.add(v.url);
        const hdrs = parseCookieHeaderToHeaders(v.cookie);
        streamList.push({
          quality: v.quality,
          rawUrl: v.url,
          url: buildStreamProxyUrl(v.url, { headers: hdrs }),
          size: 'Adaptive',
          cookie: v.cookie,
          headers: hdrs,
          format: 'hls',
        });
      }
    }
  }

  // Parallelized Subtitle Pipeline (H5 captions + Mobile captions + OpenSubtitles fallback)
  const collectedSubs: SubtitleItem[] = [];
  const subPromises: Promise<void>[] = [];

  const captionStreamId = h5Result.firstStreamId || nmbResult.firstStreamId;
  const captionDomain = h5Result.firstStreamId ? h5Result.domain : H5_API_BASE;
  if (captionStreamId && detailPath) {
    subPromises.push(
      fetchH5Captions(captionDomain, finalSubjectId, captionStreamId, detailPath, region).then((subs) => {
        collectedSubs.push(...subs);
      }),
    );
  }

  // Tier 1: Stream captions for returned stream IDs
  const streamIds = Array.from(
    new Set(rawStreams.map((s) => cleanString(s.id ?? s.streamId)).filter(Boolean)),
  ).slice(0, 3);
  for (const sId of streamIds) {
    subPromises.push(
      makeOfficialRequest(
        'GET',
        '/wefeed-mobile-bff/subject-api/get-stream-captions',
        { subjectId: finalSubjectId, streamId: sId },
        '',
        region,
      ).then((r) => {
        const list = (((r?.data as Record<string, unknown> | undefined)?.extCaptions ??
          (r?.data as Record<string, unknown> | undefined)?.list ??
          []) as Array<Record<string, unknown>>);
        for (const sub of list) {
          const u = cleanString(sub.url);
          if (u) {
            collectedSubs.push({
              language: cleanString(sub.lanName || sub.lan) || 'English',
              langCode: cleanString(sub.lan),
              url: `/api/proxy/subtitle?u=${encodeURIComponent(u)}`,
              format: 'vtt',
              source: 'MovieBox',
            });
          }
        }
      }),
    );
  }

  // Tier 2: External captions for top detectors (in parallel!)
  const detectorIds = Array.from(
    new Set([finalResourceId, ...allDetectors.map((d) => cleanString(d.resourceId))].filter((x): x is string => Boolean(x))),
  ).slice(0, 3);
  for (const rId of detectorIds) {
    subPromises.push(
      makeOfficialRequest(
        'GET',
        '/wefeed-mobile-bff/subject-api/get-ext-captions',
        {
          subjectId: mainSubjectId,
          resourceId: rId,
          ...(isMovie ? {} : { se: String(season), ep: String(episode) }),
        },
        '',
        region,
      ).then((r) => {
        const list = (((r?.data as Record<string, unknown> | undefined)?.extCaptions ??
          (r?.data as Record<string, unknown> | undefined)?.list ??
          []) as Array<Record<string, unknown>>);
        for (const sub of list) {
          const u = cleanString(sub.url);
          if (u) {
            collectedSubs.push({
              language: cleanString(sub.lanName || sub.lan) || 'English',
              langCode: cleanString(sub.lan),
              url: `/api/proxy/subtitle?u=${encodeURIComponent(u)}`,
              format: 'vtt',
              source: 'MovieBox',
            });
          }
        }
      }),
    );
  }

  // Tier 3: Inline play-info subTitleList
  const inlineSubs = (playData.subTitleList as Array<Record<string, unknown>> | undefined) ?? [];
  for (const sub of inlineSubs) {
    const u = cleanString(sub.url);
    if (u) {
      collectedSubs.push({
        language: cleanString(sub.language || sub.lanName || sub.lan) || 'English',
        langCode: cleanString(sub.lan),
        url: `/api/proxy/subtitle?u=${encodeURIComponent(u)}`,
        format: 'vtt',
        source: 'MovieBox',
      });
    }
  }

  await Promise.allSettled(subPromises);

  // Tier 4: OpenSubtitles fallback only if Tiers 1-3 yielded no subtitles
  if (collectedSubs.length === 0 && title) {
    const openSub = await fetchOpenSubtitleFallback(title, isMovie, season, episode, 'en');
    if (openSub) {
      collectedSubs.push({
        ...openSub,
        url: `/api/proxy/subtitle?u=${encodeURIComponent(openSub.url)}`,
        format: 'vtt',
      });
    }
  }

  return annotateProviderPlayInfo('moviebox', {
    streamList,
    subTitleList: deduplicateSubtitles(collectedSubs),
    resolvedTitle: title,
    provider: 'moviebox',
  });
}
