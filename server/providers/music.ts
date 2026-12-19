import crypto from 'node:crypto';
import type {
  LrcLine,
  MusicBrowseItem,
  MusicHomeSection,
  MusicLyrics,
  MusicPlaylist,
  MusicSource,
  MusicTrack,
} from '../../shared/types.js';
import { TtlLruCache, dedupeInFlight } from '../utils/cache.js';
import { cleanString, fetchJson, fetchText } from '../utils/http.js';
import { buildStreamProxyUrl } from '../utils/proxy.js';

const musicCache = new TtlLruCache<unknown>(300);

// ==================== JIOSAAVN ====================
const JIOSAAVN_BASE = 'https://www.jiosaavn.com/api.php';
const JIOSAAVN_DES_KEY = '38346591';

function decodeHtml(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function decryptJioSaavnUrl(encrypted: string, allow320 = true): string | null {
  if (!encrypted) return null;
  try {
    const decipher = crypto.createDecipheriv('des-ecb', Buffer.from(JIOSAAVN_DES_KEY, 'utf8'), null);
    decipher.setAutoPadding(true);
    const dec = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()]).toString('utf8');
    const httpsUrl = dec.replace(/^http:\/\//i, 'https://');
    return allow320 ? httpsUrl.replace('_96', '_320') : httpsUrl.replace('_96', '_160');
  } catch {
    return null;
  }
}

async function callJioSaavn(endpoint: string, params: Record<string, string>): Promise<unknown> {
  const url = new URL(JIOSAAVN_BASE);
  url.searchParams.set('__call', endpoint);
  url.searchParams.set('_format', 'json');
  url.searchParams.set('_marker', '0');
  url.searchParams.set('api_version', '4');
  url.searchParams.set('ctx', 'web6dot0');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const { ok, data } = await fetchJson(url.toString(), {
    timeoutMs: 10000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
  });
  return ok ? data : null;
}

function parseJioSaavnSong(obj: Record<string, unknown>): MusicTrack | null {
  const id = cleanString(obj.id);
  if (!id) return null;
  const more = (obj.more_info as Record<string, unknown> | undefined) ?? {};
  const has320 = String(more['320kbps'] ?? 'true') === 'true';
  const rawStream = decryptJioSaavnUrl(cleanString(more.encrypted_media_url), has320);

  const primaryArtists = ((more.artistMap as Record<string, unknown> | undefined)?.primary_artists as Array<Record<string, unknown>> | undefined) ?? [];
  const artistNames =
    primaryArtists
      .map((a) => decodeHtml(cleanString(a.name)))
      .filter(Boolean)
      .join(', ') || decodeHtml(cleanString(obj.subtitle).split(' - ')[0]) || 'JioSaavn';

  const img = cleanString(obj.image).replace(/50x50|150x150/g, '500x500').replace(/^http:\/\//, 'https://');

  return {
    id,
    source: 'jiosaavn',
    title: decodeHtml(cleanString(obj.title ?? obj.song) || 'Unknown'),
    artist: artistNames,
    album: decodeHtml(cleanString(more.album)),
    artworkUrl: img,
    durationSec: Number(more.duration ?? 0) || 0,
    streamUrl: rawStream ? buildStreamProxyUrl(rawStream) : null,
    lyricsId: more.has_lyrics === 'true' ? id : null,
  };
}

function parseJioSaavnPlaylist(obj: Record<string, unknown>, isAlbum = false): MusicPlaylist | null {
  const id = cleanString(obj.id ?? obj.listid);
  if (!id) return null;
  const img = cleanString(obj.image).replace(/50x50|150x150/g, '500x500').replace(/^http:\/\//, 'https://');
  return {
    id,
    source: 'jiosaavn',
    title: decodeHtml(cleanString(obj.title ?? obj.listname) || 'Playlist'),
    subtitle: decodeHtml(cleanString(obj.subtitle) || (isAlbum ? 'Album' : 'Playlist')),
    artworkUrl: img,
    isAlbum,
    trackCount: Number(obj.list_count ?? 0) || 0,
    tracks: [],
  };
}

async function getJioSaavnHome(): Promise<MusicHomeSection[]> {
  const queries: Array<[string, 'playlist' | 'song' | 'album', string]> = [
    ['Trending Playlists', 'playlist', 'hindi'],
    ['Top Hindi Songs', 'song', 'hindi'],
    ['Trending Hindi Albums', 'album', 'hindi'],
    ['Top Punjabi Hits', 'song', 'punjabi'],
    ['Punjabi Playlists', 'playlist', 'punjabi'],
    ['Top English Hits', 'song', 'english'],
    ['English Playlists', 'playlist', 'english'],
    ['Tamil Hits', 'song', 'tamil'],
    ['Telugu Hits', 'song', 'telugu'],
  ];

  // Parallelized instead of 10 sequential blocking calls!
  const results = await Promise.all(
    queries.map(async ([title, entityType, lang]): Promise<MusicHomeSection | null> => {
      const raw = await callJioSaavn('content.getTrending', { entity_type: entityType, entity_language: lang });
      if (!Array.isArray(raw)) return null;
      const items: MusicBrowseItem[] = [];
      for (const el of raw as Array<Record<string, unknown>>) {
        if (entityType === 'song') {
          const t = parseJioSaavnSong(el);
          if (t) items.push({ kind: 'track', track: t });
        } else {
          const p = parseJioSaavnPlaylist(el, entityType === 'album');
          if (p) items.push({ kind: 'playlist', playlist: p });
        }
      }
      return items.length ? { title, items } : null;
    }),
  );

  return results.filter((x): x is MusicHomeSection => x !== null);
}

// ==================== GAANA ====================
const GAANA_AES_KEY = 'gy1t#b@jl(b$wtme';

function decryptGaanaUrl(encrypted: string): string | null {
  if (!encrypted) return null;
  try {
    const trimmed = encrypted.trim();
    const offset = parseInt(trimmed[0], 10);
    if (!Number.isFinite(offset)) return null;
    const iv = Buffer.from(trimmed.slice(offset, offset + 16), 'utf8');
    const cipherBytes = Buffer.from(trimmed.slice(offset + 16), 'base64');
    const decipher = crypto.createDecipheriv('aes-128-cbc', Buffer.from(GAANA_AES_KEY, 'utf8'), iv);
    decipher.setAutoPadding(false);
    let decrypted = Buffer.concat([decipher.update(cipherBytes), decipher.final()]);
    const pad = decrypted[decrypted.length - 1];
    if (pad >= 1 && pad <= 16) {
      decrypted = decrypted.subarray(0, decrypted.length - pad);
    }
    const url = decrypted.toString('utf8').replace(/\0+$/, '').trim();
    return url.startsWith('http') ? url.replace('64.mp4', '320.mp4') : null;
  } catch {
    return null;
  }
}

function parseGaanaTrack(t: Record<string, unknown>): MusicTrack | null {
  const seokey = cleanString(t.seokey);
  if (!seokey) return null;
  const artistsArr = (t.artist as Array<Record<string, unknown>> | undefined) ?? [];
  const artists =
    artistsArr
      .map((a) => cleanString(a.name))
      .filter(Boolean)
      .join(', ') ||
    cleanString(t.artist_name ?? t.primary_artist) ||
    'Gaana';

  const urls = t.urls as Record<string, Record<string, unknown>> | undefined;
  const enc = cleanString(urls?.high?.message) || cleanString(urls?.medium?.message);
  const stream = decryptGaanaUrl(enc);

  return {
    id: seokey,
    source: 'gaana',
    title: cleanString(t.track_title ?? t.name) || 'Unknown',
    artist: artists,
    album: cleanString(t.album_title),
    artworkUrl: cleanString(t.artwork_large ?? t.artwork_web ?? t.artwork),
    durationSec: Number(t.duration ?? 0) || 0,
    streamUrl: stream ? buildStreamProxyUrl(stream) : null,
  };
}

async function postGaana(url: string): Promise<Record<string, unknown> | null> {
  const { ok, data } = await fetchJson<Record<string, unknown>>(url, {
    method: 'POST',
    timeoutMs: 10000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    },
    body: '',
  });
  return ok ? data : null;
}

async function getGaanaHome(): Promise<MusicHomeSection[]> {
  const [charts, trending, newReleases] = await Promise.all([
    postGaana('https://apiv2.gaana.com/home/playlist/top-charts?view=all&limit=0,15'),
    postGaana('https://gaana.com/apiv2?type=miscTrendingSongs&language=Hindi'),
    postGaana('https://gaana.com/apiv2?type=miscNewRelease&language=Hindi'),
  ]);

  const sections: MusicHomeSection[] = [];
  const chartEntities = (charts?.entities as Array<Record<string, unknown>> | undefined) ?? [];
  if (chartEntities.length) {
    sections.push({
      title: 'Gaana Top Charts',
      items: chartEntities
        .filter((e) => cleanString(e.seokey))
        .map((e) => ({
          kind: 'playlist' as const,
          playlist: {
            id: cleanString(e.seokey),
            source: 'gaana' as const,
            title: cleanString(e.name) || 'Chart',
            subtitle: 'Gaana Top Charts',
            artworkUrl: cleanString(e.artwork),
            isAlbum: false,
            trackCount: 0,
            tracks: [],
          },
        })),
    });
  }

  for (const [label, payload] of [
    ['Trending on Gaana', trending],
    ['New Releases', newReleases],
  ] as const) {
    const arr = ((payload?.tracks ?? payload?.entities ?? []) as Array<Record<string, unknown>>);
    const items = arr
      .map((e): MusicBrowseItem | null => {
        const track = parseGaanaTrack(e);
        if (track) return { kind: 'track', track };
        const seokey = cleanString(e.seokey);
        if (!seokey) return null;
        return {
          kind: 'playlist',
          playlist: {
            id: seokey,
            source: 'gaana',
            title: cleanString(e.name) || label,
            subtitle: cleanString(e.language) || 'Gaana',
            artworkUrl: cleanString(e.artwork),
            isAlbum: false,
            trackCount: 0,
            tracks: [],
          },
        };
      })
      .filter((x): x is MusicBrowseItem => x !== null);
    if (items.length) sections.push({ title: label, items });
  }
  return sections;
}

// ==================== KARAOKE MUGEN ====================
async function getKaraMoeHome(): Promise<MusicHomeSection[]> {
  const queries = [
    ['Popular Karaoke', 'order=requested'],
    ['Recent Additions', 'order=recent'],
    ['Anime Openings & Endings', 'filter=anime'],
  ];

  const results = await Promise.all(
    queries.map(async ([title, qs]): Promise<MusicHomeSection | null> => {
      const { ok, data } = await fetchJson<{ content?: Array<Record<string, unknown>> }>(
        `https://kara.moe/api/karas/search?${qs}&size=20`,
        { timeoutMs: 10000, headers: { 'User-Agent': 'AnyFilmWeb/1.0' } },
      );
      if (!ok || !data?.content) return null;
      const items: MusicBrowseItem[] = data.content
        .map((k): MusicBrowseItem | null => {
          const kid = cleanString(k.kid);
          const mediafile = cleanString(k.mediafile);
          if (!kid || !mediafile) return null;
          const singers = ((k.singers as Array<Record<string, unknown>> | undefined) ?? [])
            .map((s) => cleanString(s.name))
            .filter(Boolean)
            .join(', ');
          const titlesObj = (k.titles as Record<string, string> | undefined) ?? {};
          const songTitle = Object.values(titlesObj)[0] || cleanString(k.title) || 'Karaoke Track';
          const rawUrl = `https://kara.moe/downloads/medias/${encodeURIComponent(mediafile)}`;
          return {
            kind: 'track',
            track: {
              id: kid,
              source: 'karamoe',
              title: songTitle,
              artist: singers || 'Karaoke Mugen',
              album: ((k.series as Array<Record<string, unknown>> | undefined) ?? []).map((s) => cleanString(s.name)).filter(Boolean).join(', '),
              artworkUrl: '',
              durationSec: Number(k.duration ?? 0) || 0,
              streamUrl: buildStreamProxyUrl(rawUrl),
            },
          };
        })
        .filter((x): x is MusicBrowseItem => x !== null);
      return items.length ? { title, items } : null;
    }),
  );

  return results.filter((x): x is MusicHomeSection => x !== null);
}

// ==================== YOUTUBE MUSIC (INNERTUBE) ====================
const WEB_REMIX_VERSION = '1.20261208.11.00';
const WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
let ytVisitorData = '';

async function ensureYtVisitorData(): Promise<string> {
  if (ytVisitorData) return ytVisitorData;
  try {
    const { ok, text } = await fetchText('https://music.youtube.com/', {
      timeoutMs: 8000,
      headers: { 'User-Agent': WEB_UA, Cookie: 'SOCS=CAI; CONSENT=YES+1' },
    });
    if (ok) {
      const m = text.match(/"VISITOR_DATA":"([^"]+)"/);
      if (m?.[1]) ytVisitorData = m[1];
    }
  } catch {
    // ignore
  }
  return ytVisitorData;
}

async function postWebRemix(endpoint: string, payload: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const vd = await ensureYtVisitorData();
  const { ok, data } = await fetchJson<Record<string, unknown>>(
    `https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`,
    {
      method: 'POST',
      timeoutMs: 12000,
      headers: {
        'User-Agent': WEB_UA,
        'Content-Type': 'application/json; charset=utf-8',
        'X-YouTube-Client-Name': '67',
        'X-YouTube-Client-Version': WEB_REMIX_VERSION,
        Origin: 'https://music.youtube.com',
        Referer: 'https://music.youtube.com/',
      },
      body: JSON.stringify({
        ...payload,
        context: {
          client: {
            hl: 'en',
            gl: 'IN',
            clientName: 'WEB_REMIX',
            clientVersion: WEB_REMIX_VERSION,
            ...(vd ? { visitorData: vd } : {}),
          },
        },
      }),
    },
  );
  return ok ? data : null;
}

function extractRuns(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const rec = obj as Record<string, unknown>;
  if (Array.isArray(rec.runs)) {
    return (rec.runs as Array<Record<string, unknown>>).map((r) => cleanString(r.text)).join('');
  }
  return cleanString(rec.simpleText);
}

function extractBestThumb(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const rec = obj as Record<string, unknown>;
  const thumbs =
    (((rec.musicThumbnailRenderer as Record<string, unknown> | undefined)?.thumbnail as Record<string, unknown> | undefined)
      ?.thumbnails as Array<Record<string, unknown>> | undefined) ??
    (rec.thumbnails as Array<Record<string, unknown>> | undefined);
  if (!Array.isArray(thumbs) || thumbs.length === 0) return '';
  return cleanString(thumbs[thumbs.length - 1]?.url);
}

function parseYtRenderer(wrapper: Record<string, unknown>): MusicBrowseItem | null {
  const twoRow = wrapper.musicTwoRowItemRenderer as Record<string, unknown> | undefined;
  if (twoRow) {
    const title = extractRuns(twoRow.title);
    const subtitle = extractRuns(twoRow.subtitle);
    const artworkUrl = extractBestThumb(twoRow.thumbnailRenderer);
    const nav = twoRow.navigationEndpoint as Record<string, unknown> | undefined;
    const videoId = cleanString((nav?.watchEndpoint as Record<string, unknown> | undefined)?.videoId);
    const browseId = cleanString((nav?.browseEndpoint as Record<string, unknown> | undefined)?.browseId);

    if (videoId) {
      return {
        kind: 'track',
        track: {
          id: videoId,
          source: 'ytmusic',
          title: title || 'Track',
          artist: subtitle.split('•')[0]?.trim() || 'Music',
          album: '',
          artworkUrl,
          durationSec: 0,
        },
      };
    }
    if (browseId) {
      return {
        kind: 'playlist',
        playlist: {
          id: browseId,
          source: 'ytmusic',
          title: title || 'Playlist',
          subtitle,
          artworkUrl,
          isAlbum: browseId.startsWith('MPREb_'),
          trackCount: 0,
          tracks: [],
        },
      };
    }
  }

  const listItem = wrapper.musicResponsiveListItemRenderer as Record<string, unknown> | undefined;
  if (listItem) {
    const videoId =
      cleanString((listItem.playlistItemData as Record<string, unknown> | undefined)?.videoId) ||
      cleanString(
        (
          (
            ((listItem.overlay as Record<string, unknown> | undefined)
              ?.musicItemThumbnailOverlayRenderer as Record<string, unknown> | undefined)
              ?.content as Record<string, unknown> | undefined
          )?.musicPlayButtonRenderer as Record<string, unknown> | undefined
        )?.playNavigationEndpoint &&
          (
            (
              (
                ((listItem.overlay as Record<string, unknown> | undefined)
                  ?.musicItemThumbnailOverlayRenderer as Record<string, unknown> | undefined)
                  ?.content as Record<string, unknown> | undefined
              )?.musicPlayButtonRenderer as Record<string, unknown> | undefined
            )?.playNavigationEndpoint as Record<string, unknown>
          )?.watchEndpoint
            ? (
                (
                  (
                    (
                      ((listItem.overlay as Record<string, unknown> | undefined)
                        ?.musicItemThumbnailOverlayRenderer as Record<string, unknown> | undefined)
                        ?.content as Record<string, unknown> | undefined
                    )?.musicPlayButtonRenderer as Record<string, unknown> | undefined
                  )?.playNavigationEndpoint as Record<string, unknown>
                ).watchEndpoint as Record<string, unknown>
              ).videoId
            : '',
      );

    const cols = (listItem.flexColumns as Array<Record<string, unknown>> | undefined) ?? [];
    const title = extractRuns((cols[0]?.musicResponsiveListItemFlexColumnRenderer as Record<string, unknown> | undefined)?.text);
    const sub = extractRuns((cols[1]?.musicResponsiveListItemFlexColumnRenderer as Record<string, unknown> | undefined)?.text);
    const artworkUrl = extractBestThumb(listItem.thumbnail);

    if (videoId && title) {
      return {
        kind: 'track',
        track: {
          id: videoId,
          source: 'ytmusic',
          title,
          artist: sub.split('•')[0]?.trim() || 'Music',
          album: '',
          artworkUrl,
          durationSec: 0,
        },
      };
    }
    const browseId = cleanString(
      ((listItem.navigationEndpoint as Record<string, unknown> | undefined)?.browseEndpoint as Record<string, unknown> | undefined)
        ?.browseId,
    );
    if (browseId && title) {
      return {
        kind: 'playlist',
        playlist: {
          id: browseId,
          source: 'ytmusic',
          title,
          subtitle: sub,
          artworkUrl,
          isAlbum: browseId.startsWith('MPREb_'),
          trackCount: 0,
          tracks: [],
        },
      };
    }
  }
  return null;
}

function collectYtSections(root: Record<string, unknown>): MusicHomeSection[] {
  const sections: MusicHomeSection[] = [];
  const stack: unknown[] = [root];

  while (stack.length > 0) {
    const curr = stack.pop();
    if (!curr || typeof curr !== 'object') continue;
    if (Array.isArray(curr)) {
      for (const x of curr) stack.push(x);
      continue;
    }
    const rec = curr as Record<string, unknown>;
    const carousel = rec.musicCarouselShelfRenderer as Record<string, unknown> | undefined;
    const shelf = rec.musicShelfRenderer as Record<string, unknown> | undefined;

    if (carousel || shelf) {
      const target = carousel ?? shelf!;
      const header =
        (target.header as Record<string, unknown> | undefined)?.musicCarouselShelfBasicHeaderRenderer ??
        target;
      const title = extractRuns((header as Record<string, unknown>).title) || 'Recommended';
      const contents = (target.contents as Array<Record<string, unknown>> | undefined) ?? [];
      const items = contents.map(parseYtRenderer).filter((x): x is MusicBrowseItem => x !== null);
      if (items.length) sections.push({ title, items });
      continue;
    }

    for (const val of Object.values(rec)) {
      if (val && typeof val === 'object') stack.push(val);
    }
  }

  return sections;
}

async function getYtMusicHome(): Promise<MusicHomeSection[]> {
  const [homeRoot, chartsRoot] = await Promise.all([
    postWebRemix('browse', { browseId: 'FEmusic_home' }),
    postWebRemix('browse', { browseId: 'FEmusic_charts' }),
  ]);

  const sections = [
    ...(homeRoot ? collectYtSections(homeRoot) : []),
    ...(chartsRoot ? collectYtSections(chartsRoot) : []),
  ];
  return sections;
}

export async function resolveYtMusicStream(videoId: string): Promise<string | null> {
  const vd = await ensureYtVisitorData();
  const clients = [
    {
      clientName: 'VISIONOS',
      clientVersion: '0.1',
      headerId: '101',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      extra: { osName: 'VISION_OS', osVersion: '1.3', deviceMake: 'Apple', deviceModel: 'RealityDevice14,1', platform: 'MOBILE' },
    },
    {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      headerId: '28',
      userAgent:
        'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
      extra: {},
    },
    {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      headerId: '5',
      userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)',
      extra: {},
    },
  ];

  for (const spec of clients) {
    try {
      const { ok, data } = await fetchJson<Record<string, unknown>>(
        'https://music.youtube.com/youtubei/v1/player?prettyPrint=false',
        {
          method: 'POST',
          timeoutMs: 10000,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'User-Agent': spec.userAgent,
            'X-YouTube-Client-Name': spec.headerId,
            'X-YouTube-Client-Version': spec.clientVersion,
            Origin: 'https://music.youtube.com',
            Referer: 'https://music.youtube.com/',
          },
          body: JSON.stringify({
            videoId,
            contentCheckOk: true,
            racyCheckOk: true,
            context: {
              client: {
                hl: 'en',
                gl: 'IN',
                clientName: spec.clientName,
                clientVersion: spec.clientVersion,
                ...(vd ? { visitorData: vd } : {}),
                ...spec.extra,
              },
            },
          }),
        },
      );

      if (!ok || !data) continue;
      if ((data.playabilityStatus as Record<string, unknown> | undefined)?.status !== 'OK') continue;
      const streaming = data.streamingData as Record<string, unknown> | undefined;
      const adaptive = (streaming?.adaptiveFormats as Array<Record<string, unknown>> | undefined) ?? [];

      let bestMp4 = '';
      let bestMp4Br = -1;
      let bestAny = '';
      let bestAnyBr = -1;

      for (const f of adaptive) {
        const mime = cleanString(f.mimeType);
        const u = cleanString(f.url);
        if (!mime.startsWith('audio/') || !u) continue;
        const br = Number(f.bitrate ?? 0);
        if (mime.includes('audio/mp4') && br > bestMp4Br) {
          bestMp4Br = br;
          bestMp4 = u;
        }
        if (br > bestAnyBr) {
          bestAnyBr = br;
          bestAny = u;
        }
      }

      const chosen = bestMp4 || bestAny || cleanString(streaming?.hlsManifestUrl);
      if (chosen) {
        // Proxy audio with the EXACT client User-Agent that signed the CDN URL (fixes 403s!)
        return buildStreamProxyUrl(chosen, { headers: { 'User-Agent': spec.userAgent } });
      }
    } catch {
      // try next client
    }
  }
  return null;
}

// ==================== UNIFIED MUSIC ROUTER & LRCLIB ====================

export async function getMusicHome(source: MusicSource): Promise<MusicHomeSection[]> {
  const cacheKey = `home:${source}`;
  const cached = musicCache.get(cacheKey) as MusicHomeSection[] | undefined;
  if (cached) return cached;

  return dedupeInFlight(`music:${cacheKey}`, async () => {
    let sections: MusicHomeSection[] = [];
    if (source === 'jiosaavn') sections = await getJioSaavnHome();
    else if (source === 'gaana') sections = await getGaanaHome();
    else if (source === 'karamoe') sections = await getKaraMoeHome();
    else sections = await getYtMusicHome();

    if (sections.length) musicCache.set(cacheKey, sections, 10 * 60 * 1000);
    return sections;
  });
}

export async function searchMusic(source: MusicSource, query: string): Promise<MusicBrowseItem[]> {
  const q = query.trim();
  if (!q) return [];

  if (source === 'jiosaavn') {
    const [songsRes, playlistsRes] = await Promise.all([
      callJioSaavn('search.getResults', { q, p: '1', n: '25' }),
      callJioSaavn('search.getPlaylistResults', { q, p: '1', n: '10' }),
    ]);
    const songs = (((songsRes as Record<string, unknown> | null)?.results as Array<Record<string, unknown>>) ?? [])
      .map(parseJioSaavnSong)
      .filter((x): x is MusicTrack => x !== null)
      .map((track): MusicBrowseItem => ({ kind: 'track', track }));
    const playlists = (((playlistsRes as Record<string, unknown> | null)?.results as Array<Record<string, unknown>>) ?? [])
      .map((p) => parseJioSaavnPlaylist(p))
      .filter((x): x is MusicPlaylist => x !== null)
      .map((playlist): MusicBrowseItem => ({ kind: 'playlist', playlist }));
    return [...songs, ...playlists];
  }

  if (source === 'gaana') {
    const data = await postGaana(`https://gaana.com/apiv2?type=search&keyword=${encodeURIComponent(q)}&secType=all`);
    const groups = (data?.gr as Array<Record<string, unknown>> | undefined) ?? [];
    const items: MusicBrowseItem[] = [];
    for (const gr of groups) {
      for (const gd of (gr.gd as Array<Record<string, unknown>> | undefined) ?? []) {
        const seokey = cleanString(gd.seo);
        if (!seokey) continue;
        if (cleanString(gr.ty) === 'Track') {
          items.push({
            kind: 'track',
            track: {
              id: seokey,
              source: 'gaana',
              title: cleanString(gd.ti) || 'Track',
              artist: cleanString(gd.sti) || 'Gaana',
              album: '',
              artworkUrl: cleanString(gd.aw),
              durationSec: 0,
            },
          });
        }
      }
    }
    return items;
  }

  if (source === 'karamoe') {
    const { ok, data } = await fetchJson<{ content?: Array<Record<string, unknown>> }>(
      `https://kara.moe/api/karas/search?filter=${encodeURIComponent(q)}&size=30`,
      { timeoutMs: 10000, headers: { 'User-Agent': 'AnyFilmWeb/1.0' } },
    );
    if (!ok || !data?.content) return [];
    return data.content
      .map((k): MusicBrowseItem | null => {
        const kid = cleanString(k.kid);
        const mediafile = cleanString(k.mediafile);
        if (!kid || !mediafile) return null;
        const titlesObj = (k.titles as Record<string, string> | undefined) ?? {};
        const songTitle = Object.values(titlesObj)[0] || cleanString(k.title) || 'Karaoke';
        return {
          kind: 'track',
          track: {
            id: kid,
            source: 'karamoe',
            title: songTitle,
            artist: ((k.singers as Array<Record<string, unknown>> | undefined) ?? []).map((s) => cleanString(s.name)).filter(Boolean).join(', ') || 'Karaoke Mugen',
            album: '',
            artworkUrl: '',
            durationSec: Number(k.duration ?? 0) || 0,
            streamUrl: buildStreamProxyUrl(`https://kara.moe/downloads/medias/${encodeURIComponent(mediafile)}`),
          },
        };
      })
      .filter((x): x is MusicBrowseItem => x !== null);
  }

  // YT Music: decoded params (fixes raw %3D%3D bug!) and parallelized song + playlist search!
  const [songsRoot, playlistsRoot] = await Promise.all([
    postWebRemix('search', { query: q, params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA==' }),
    postWebRemix('search', { query: q, params: 'EgWKAQIoAWoKEAkQBRAKEAMQBA==' }),
  ]);

  const songItems = songsRoot ? collectYtSections(songsRoot).flatMap((s) => s.items) : [];
  const playlistItems = playlistsRoot ? collectYtSections(playlistsRoot).flatMap((s) => s.items) : [];
  return [...songItems, ...playlistItems];
}

export async function getMusicPlaylistDetail(source: MusicSource, id: string, isAlbum = false): Promise<MusicPlaylist | null> {
  if (source === 'jiosaavn') {
    const endpoint = isAlbum ? 'content.getAlbumDetails' : 'playlist.getDetails';
    const paramKey = isAlbum ? 'albumid' : 'listid';
    const data = (await callJioSaavn(endpoint, { [paramKey]: id, n: '200' })) as Record<string, unknown> | null;
    if (!data) return null;
    const list = (data.list as Array<Record<string, unknown>> | undefined) ?? [];
    const tracks = list.map(parseJioSaavnSong).filter((x): x is MusicTrack => x !== null);
    return {
      id,
      source: 'jiosaavn',
      title: decodeHtml(cleanString(data.title ?? data.listname) || 'Playlist'),
      subtitle: decodeHtml(cleanString(data.subtitle) || `${tracks.length} tracks`),
      artworkUrl: cleanString(data.image).replace(/50x50|150x150/g, '500x500').replace(/^http:\/\//, 'https://'),
      isAlbum,
      trackCount: tracks.length,
      tracks,
    };
  }

  if (source === 'gaana') {
    const data = await postGaana(`https://gaana.com/apiv2?type=playlistDetail&seokey=${encodeURIComponent(id)}`);
    const rawTracks = (data?.tracks as Array<Record<string, unknown>> | undefined) ?? [];
    const tracks = rawTracks.map(parseGaanaTrack).filter((x): x is MusicTrack => x !== null);
    const pl = (data?.playlist as Record<string, unknown> | undefined) ?? {};
    return {
      id,
      source: 'gaana',
      title: cleanString(pl.title) || 'Playlist',
      subtitle: `${tracks.length} tracks`,
      artworkUrl: cleanString(pl.artwork),
      isAlbum: false,
      trackCount: tracks.length,
      tracks,
    };
  }

  // YT Music
  const root = await postWebRemix('browse', { browseId: id });
  if (!root) return null;
  const sections = collectYtSections(root);
  const tracks = sections.flatMap((s) => s.items).filter((i) => i.kind === 'track' && i.track).map((i) => i.track!);
  return {
    id,
    source: 'ytmusic',
    title: sections[0]?.title || 'Playlist',
    subtitle: `${tracks.length} tracks`,
    artworkUrl: tracks[0]?.artworkUrl || '',
    isAlbum,
    trackCount: tracks.length,
    tracks,
  };
}

export async function resolveMusicTrackStream(source: MusicSource, trackId: string): Promise<string | null> {
  if (source === 'ytmusic') return resolveYtMusicStream(trackId);
  if (source === 'jiosaavn') {
    const data = (await callJioSaavn('song.getDetails', { pids: trackId })) as { songs?: Array<Record<string, unknown>> } | null;
    const song = data?.songs?.[0];
    return song ? parseJioSaavnSong(song)?.streamUrl ?? null : null;
  }
  if (source === 'gaana') {
    const data = await postGaana(`https://gaana.com/apiv2?type=songDetail&seokey=${encodeURIComponent(trackId)}`);
    const song = (data?.tracks as Array<Record<string, unknown>> | undefined)?.[0];
    return song ? parseGaanaTrack(song)?.streamUrl ?? null : null;
  }
  return null;
}

function parseLrcText(lrc: string): LrcLine[] {
  const lines: LrcLine[] = [];
  const timeTagRegex = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const raw of lrc.split(/\r?\n/)) {
    const tags: number[] = [];
    let match: RegExpExecArray | null;
    timeTagRegex.lastIndex = 0;
    while ((match = timeTagRegex.exec(raw)) !== null) {
      const mins = parseInt(match[1], 10);
      const secs = parseInt(match[2], 10);
      const msRaw = match[3] ?? '0';
      const ms = parseInt(msRaw.padEnd(3, '0').slice(0, 3), 10);
      tags.push(mins * 60_000 + secs * 1000 + ms);
    }
    if (!tags.length) continue;

    // Strip timestamps + enhanced LRC <mm:ss.xx> tags
    const text = raw
      .replace(/\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]/g, '')
      .replace(/<\d{1,3}:\d{2}(?:\.\d{1,3})?>/g, '')
      .trim();
    if (!text) continue;

    for (const timeMs of tags) {
      lines.push({ timeMs, text });
    }
  }

  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

export async function fetchMusicLyrics(title: string, artist: string, durationSec = 0): Promise<MusicLyrics | null> {
  const cleanTitle = title.replace(/\(.*?\)|\[.*?\]/g, '').trim();
  const cleanArtist = artist.split(',')[0]?.trim() || '';
  if (!cleanTitle) return null;

  try {
    // 1. Try exact match /api/get first when duration is known
    if (durationSec > 0 && cleanArtist) {
      const getUrl = new URL('https://lrclib.net/api/get');
      getUrl.searchParams.set('track_name', cleanTitle);
      getUrl.searchParams.set('artist_name', cleanArtist);
      getUrl.searchParams.set('duration', String(Math.round(durationSec)));
      const exactRes = await fetchJson<{ syncedLyrics?: string; plainLyrics?: string }>(getUrl.toString(), {
        timeoutMs: 6000,
        headers: { 'User-Agent': 'AnyFilmWeb/1.0' },
      });
      if (exactRes.ok && exactRes.data && (exactRes.data.syncedLyrics || exactRes.data.plainLyrics)) {
        const syncedLines = exactRes.data.syncedLyrics ? parseLrcText(exactRes.data.syncedLyrics) : [];
        return {
          plainText: exactRes.data.plainLyrics || syncedLines.map((l) => l.text).join('\n'),
          syncedLines,
          sourceLabel: 'LRCLIB Synced',
        };
      }
    }

    // 2. Fallback to /api/search, prioritizing results that actually have syncedLyrics!
    const searchUrl = new URL('https://lrclib.net/api/search');
    searchUrl.searchParams.set('track_name', cleanTitle);
    if (cleanArtist) searchUrl.searchParams.set('artist_name', cleanArtist);
    const searchRes = await fetchJson<Array<{ syncedLyrics?: string; plainLyrics?: string }>>(searchUrl.toString(), {
      timeoutMs: 7000,
      headers: { 'User-Agent': 'AnyFilmWeb/1.0' },
    });
    if (!searchRes.ok || !Array.isArray(searchRes.data) || !searchRes.data.length) return null;

    const best =
      searchRes.data.find((x) => Boolean(x.syncedLyrics?.trim())) ??
      searchRes.data.find((x) => Boolean(x.plainLyrics?.trim()));
    if (!best) return null;

    const syncedLines = best.syncedLyrics ? parseLrcText(best.syncedLyrics) : [];
    return {
      plainText: best.plainLyrics || syncedLines.map((l) => l.text).join('\n'),
      syncedLines,
      sourceLabel: syncedLines.length ? 'LRCLIB Synced' : 'LRCLIB',
    };
  } catch {
    return null;
  }
}
