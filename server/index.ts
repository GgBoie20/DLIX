import express from 'express';
import cors from 'cors';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { MusicSource, ProviderId, UnifiedChannel } from '../shared/types.js';
import {
  handleDashPathProxy,
  handleImageProxy,
  handleStreamProxy,
  handleSubtitleProxy,
} from './utils/proxy.js';
import {
  CASTLE_OTT_PLATFORMS,
  MOVIEBOX_OTT_PLATFORMS,
  getTmdbOttHubData,
  searchTmdb,
  searchTmdbSuggestions,
} from './providers/tmdb.js';
import {
  getMovieBoxDetail,
  getMovieBoxHomeFeed,
  getMovieBoxPlayInfo,
  getMovieBoxSearchSuggestions,
  getMovieBoxSectionCatalog,
  searchMovieBox,
} from './providers/moviebox.js';
import {
  getCastleCategorySections,
  getCastleDetail,
  getCastleOttHubData,
  getCastlePlayInfo,
  searchCastle,
} from './providers/castle.js';
import {
  browseAniFam,
  getAniFamDetail,
  getAniFamHomeSections,
  getAniFamPlayInfo,
  searchAniFam,
} from './providers/anifam.js';
import {
  getMxPlayerDetail,
  getMxPlayerHomeSections,
  getMxPlayerPlayInfo,
  searchMxPlayer,
} from './providers/mxplayer.js';
import {
  getPikaShowCatalog,
  getPikaShowDetail,
  getPikaShowHomeSections,
  getPikaShowPlayInfo,
  searchPikaShow,
} from './providers/pikashow.js';
import {
  getLiveTvChannels,
  getLiveTvCountries,
  resolveLiveChannelPlay,
} from './providers/livetv.js';
import {
  fetchMusicLyrics,
  getMusicHome,
  getMusicPlaylistDetail,
  resolveMusicTrackStream,
  searchMusic,
} from './providers/music.js';

const app = express();
const PORT = Number(process.env.PORT || 3001);

app.use(cors());
app.use(compression());
app.use(express.json({ limit: '1mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'dlix-web-api', timestamp: Date.now() });
});

// ==================== STREAM, SUBTITLE & IMAGE PROXIES ====================
app.get(['/api/proxy/stream', '/api/proxy/stream.m3u8', '/api/proxy/stream.mpd', '/api/proxy/stream.mp4'], handleStreamProxy);
app.head(['/api/proxy/stream', '/api/proxy/stream.m3u8', '/api/proxy/stream.mpd', '/api/proxy/stream.mp4'], handleStreamProxy);
app.get('/api/proxy/dash/:meta/*', handleDashPathProxy);
app.head('/api/proxy/dash/:meta/*', handleDashPathProxy);
app.get('/api/proxy/subtitle', handleSubtitleProxy);
app.get('/api/proxy/image', handleImageProxy);

// ==================== HOME & DISCOVERY ====================
app.get('/api/home', async (req, res) => {
  const provider = (String(req.query.provider || 'moviebox') as ProviderId);
  const categoryId = Number(req.query.categoryId ?? 0) || 0;
  const page = Number(req.query.page ?? 1) || 1;
  const region = String(req.query.region || 'IN').toUpperCase();

  try {
    if (provider === 'castle') {
      const sections = await getCastleCategorySections(categoryId);
      res.json({
        sections,
        items: sections.flatMap((s) => s.items),
        categories: [],
        provider: 'castle',
        categoryId,
      });
      return;
    }

    if (provider === 'pikashow') {
      let sections = await getPikaShowHomeSections();
      const catalog = await getPikaShowCatalog();
      if (categoryId === 2) {
        const movies = catalog.filter((c) => !c.isTvShow);
        sections = [
          { title: 'Featured Movies', type: 'BANNER', items: movies.slice(0, 6), deepLink: '', rankingListId: '' },
          { title: 'Bollywood & Hollywood', type: 'SUBJECTS_MOVIE', items: movies.slice(0, 48), deepLink: '', rankingListId: '' },
        ];
      } else if (categoryId === 5) {
        const series = catalog.filter((c) => c.isTvShow);
        sections = [
          { title: 'Top Web Series', type: 'BANNER', items: series.slice(0, 6), deepLink: '', rankingListId: '' },
          { title: 'All Series', type: 'SUBJECTS_MOVIE', items: series.slice(0, 48), deepLink: '', rankingListId: '' },
        ];
      }
      res.json({
        sections,
        items: sections.flatMap((s) => s.items),
        categories: [],
        provider: 'pikashow',
        categoryId,
      });
      return;
    }

    if (provider === 'anifam') {
      let sections = await getAniFamHomeSections();
      if (categoryId === 2) {
        const movies = await browseAniFam({ type: 'movie', page });
        sections = [{ title: 'Anime Movies', type: 'SUBJECTS_MOVIE', items: movies, deepLink: '', rankingListId: '' }];
      } else if (categoryId === 5) {
        const series = await browseAniFam({ type: 'tv', page });
        sections = [{ title: 'Anime Series', type: 'SUBJECTS_MOVIE', items: series, deepLink: '', rankingListId: '' }];
      }
      res.json({
        sections,
        items: sections.flatMap((s) => s.items),
        categories: [],
        provider: 'anifam',
        categoryId,
      });
      return;
    }

    if (provider === 'mxplayer') {
      const sections = await getMxPlayerHomeSections();
      const allItems = sections.flatMap((s) => s.items);
      const filteredSections =
        categoryId === 2
          ? [{ title: 'MX Player Movies', type: 'SUBJECTS_MOVIE', items: allItems.filter((i) => !i.isTvShow), deepLink: '', rankingListId: '' }]
          : categoryId === 5
            ? [{ title: 'MX Player Series', type: 'SUBJECTS_MOVIE', items: allItems.filter((i) => i.isTvShow), deepLink: '', rankingListId: '' }]
            : sections;
      res.json({
        sections: filteredSections,
        items: filteredSections.flatMap((s) => s.items),
        categories: [],
        provider: 'mxplayer',
        categoryId,
      });
      return;
    }

    const feed = await getMovieBoxHomeFeed(categoryId, page, region);
    res.json(feed);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load home feed' });
  }
});

// ==================== CATALOG / VIEW ALL ====================
app.get('/api/catalog', async (req, res) => {
  const provider = String(req.query.provider || 'moviebox') as ProviderId;
  const deepLink = String(req.query.deepLink || '');
  const rankingListId = String(req.query.rankingListId || '');
  const categoryType = req.query.categoryType ? String(req.query.categoryType) : undefined;
  const page = Number(req.query.page ?? 1) || 1;
  const region = String(req.query.region || 'IN').toUpperCase();

  try {
    if (provider === 'anifam') {
      const parsed = new URL(deepLink.replace('anifam://', 'https://anifam.net/'));
      const items = await browseAniFam({
        type: parsed.searchParams.get('type') ?? undefined,
        sort: parsed.searchParams.get('sort') ?? undefined,
        status: parsed.searchParams.get('status') ?? undefined,
        genre: parsed.searchParams.get('genre') ?? undefined,
        page,
      });
      res.json({ items, categories: [] });
      return;
    }
    const result = await getMovieBoxSectionCatalog({ deepLink, rankingListId, page, region, categoryType });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Catalog error' });
  }
});

// ==================== OTT PLATFORMS & HUBS ====================
app.get('/api/ott/platforms', (req, res) => {
  const provider = String(req.query.provider || 'moviebox');
  res.json(provider === 'castle' ? CASTLE_OTT_PLATFORMS : MOVIEBOX_OTT_PLATFORMS);
});

app.get('/api/ott/hub/:platformId', async (req, res) => {
  const { platformId } = req.params;
  const provider = String(req.query.provider || 'moviebox');

  try {
    if (platformId === 'pikashow') {
      const catalog = await getPikaShowCatalog();
      res.json({
        platform: MOVIEBOX_OTT_PLATFORMS.find((p) => p.id === 'pikashow'),
        topMovies: catalog.filter((c) => !c.isTvShow).slice(0, 20),
        topShows: catalog.filter((c) => c.isTvShow).slice(0, 20),
        recentMovies: catalog.slice(0, 20),
        popularShows: catalog.filter((c) => c.isTvShow).slice(10, 30),
        action: catalog.filter((c) => c.genres.some((g) => /action/i.test(g))).slice(0, 20),
        comedy: catalog.filter((c) => c.genres.some((g) => /comedy/i.test(g))).slice(0, 20),
        drama: catalog.filter((c) => c.genres.some((g) => /drama/i.test(g))).slice(0, 20),
        thriller: catalog.filter((c) => c.genres.some((g) => /thriller|crime/i.test(g))).slice(0, 20),
      });
      return;
    }

    if (platformId === 'mxplayer' && provider !== 'castle') {
      const sections = await getMxPlayerHomeSections();
      if (sections.length > 0) {
        const all = sections.flatMap((s) => s.items);
        res.json({
          platform: MOVIEBOX_OTT_PLATFORMS.find((p) => p.id === 'mxplayer'),
          topMovies: all.filter((i) => !i.isTvShow).slice(0, 20),
          topShows: all.filter((i) => i.isTvShow).slice(0, 20),
          recentMovies: sections[0]?.items ?? all.slice(0, 15),
          popularShows: sections[1]?.items ?? all.filter((i) => i.isTvShow).slice(0, 15),
          action: sections.find((s) => /action/i.test(s.title))?.items ?? sections[2]?.items ?? [],
          comedy: sections.find((s) => /comedy/i.test(s.title))?.items ?? sections[3]?.items ?? [],
          drama: sections.find((s) => /drama/i.test(s.title))?.items ?? sections[4]?.items ?? [],
          thriller: sections.find((s) => /thriller|crime/i.test(s.title))?.items ?? sections[5]?.items ?? [],
        });
        return;
      }
    }

    if (provider === 'castle') {
      const platform = CASTLE_OTT_PLATFORMS.find((p) => p.id === platformId);
      if (platform?.castlePlatformId) {
        const hub = await getCastleOttHubData(platform.castlePlatformId);
        res.json({ platform, ...hub });
        return;
      }
    }

    const tmdbHub = await getTmdbOttHubData(platformId);
    res.json(tmdbHub);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load OTT hub' });
  }
});

// ==================== SEARCH & SUGGESTIONS ====================
app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const provider = String(req.query.provider || 'moviebox') as ProviderId;
  const ottId = req.query.ottId ? String(req.query.ottId) : undefined;
  const page = Number(req.query.page ?? 1) || 1;
  const region = String(req.query.region || 'IN').toUpperCase();

  if (!q) {
    res.json({ items: [] });
    return;
  }

  try {
    let items;
    if (ottId === 'pikashow' || provider === 'pikashow') items = await searchPikaShow(q);
    else if (ottId === 'mxplayer' && provider !== 'castle') {
      const mx = await searchMxPlayer(q);
      items = mx.length ? mx : await searchTmdb(q);
    } else if (provider === 'castle') items = await searchCastle(q, page);
    else if (provider === 'anifam') items = await searchAniFam(q, page);
    else if (provider === 'mxplayer') items = await searchMxPlayer(q);
    else items = await searchMovieBox(q, page, region);

    // Sort search recommendations by latest release year descending (rating tie-breaker)
    const parseYear = (y: string | null | undefined) => {
      const m = String(y ?? '').match(/\b(19|20)\d{2}\b/);
      return m ? parseInt(m[0], 10) : 0;
    };
    const parseRating = (r: string | null | undefined) => {
      const n = parseFloat(String(r ?? ''));
      return Number.isFinite(n) ? n : 0;
    };
    const sortedItems = [...items].sort((a, b) => {
      const yDiff = parseYear(b.year) - parseYear(a.year);
      if (yDiff !== 0) return yDiff;
      return parseRating(b.rating) - parseRating(a.rating);
    });

    res.json({ items: sortedItems });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Search failed' });
  }
});

app.get('/api/search/suggestions', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const provider = String(req.query.provider || 'moviebox') as ProviderId;
  const region = String(req.query.region || 'IN').toUpperCase();

  try {
    if (q) {
      const tmdb = await searchTmdbSuggestions(q, provider === 'anifam');
      if (tmdb.length > 0) {
        res.json({ suggestions: tmdb });
        return;
      }
      if (provider === 'pikashow') {
        const p = await searchPikaShow(q);
        res.json({ suggestions: p.slice(0, 10).map((x) => x.name) });
        return;
      }
      if (provider === 'castle') {
        const c = await searchCastle(q, 1);
        res.json({ suggestions: c.slice(0, 10).map((x) => x.name) });
        return;
      }
      if (provider === 'mxplayer') {
        const m = await searchMxPlayer(q);
        res.json({ suggestions: m.slice(0, 10).map((x) => x.name) });
        return;
      }
    }

    const suggestions = await getMovieBoxSearchSuggestions(q, region);
    res.json({ suggestions });
  } catch {
    res.json({ suggestions: [] });
  }
});

// ==================== DETAIL & STREAM RESOLUTION ====================
function detectSubjectProvider(subjectId: string, activeProvider: ProviderId): ProviderId | 'pikashow' | 'tmdb' {
  if (subjectId.startsWith('pikashow_')) return 'pikashow';
  if (subjectId.startsWith('castle_')) return 'castle';
  if (subjectId.startsWith('anifam_')) return 'anifam';
  if (subjectId.startsWith('mxplayer_')) return 'mxplayer';
  if (subjectId.startsWith('tmdb_')) return 'tmdb';
  if (subjectId.startsWith('moviebox_') || subjectId.startsWith('mb_')) return 'moviebox';
  return activeProvider === 'music' ? 'moviebox' : activeProvider;
}

app.get('/api/detail/:subjectId', async (req, res) => {
  const { subjectId } = req.params;
  const activeProvider = (String(req.query.provider || 'moviebox') as ProviderId);
  const region = String(req.query.region || 'IN').toUpperCase();
  const titleHint = req.query.title ? String(req.query.title) : '';

  try {
    let targetId = subjectId;
    let targetProvider = detectSubjectProvider(subjectId, activeProvider);

    // Bridge TMDB discovery items directly to playable MovieBox/Castle/AniFam entries!
    if (targetProvider === 'tmdb' && titleHint) {
      const searchRes =
        activeProvider === 'castle'
          ? await searchCastle(titleHint, 1)
          : activeProvider === 'anifam'
            ? await searchAniFam(titleHint, 1)
            : await searchMovieBox(titleHint, 1, region);
      const exact =
        searchRes.find((x) => x.name.toLowerCase() === titleHint.toLowerCase()) ?? searchRes[0];
      if (exact) {
        targetId = exact.id;
        targetProvider = detectSubjectProvider(exact.id, activeProvider);
      }
    }

    if (targetProvider === 'pikashow') {
      res.json(await getPikaShowDetail(targetId));
      return;
    }
    if (targetProvider === 'castle') {
      res.json(await getCastleDetail(targetId));
      return;
    }
    if (targetProvider === 'anifam') {
      res.json(await getAniFamDetail(targetId));
      return;
    }
    if (targetProvider === 'mxplayer') {
      res.json(await getMxPlayerDetail(targetId));
      return;
    }

    res.json(await getMovieBoxDetail(targetId, region));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Detail fetch failed' });
  }
});

app.get('/api/play/:subjectId', async (req, res) => {
  const { subjectId } = req.params;
  const activeProvider = (String(req.query.provider || 'moviebox') as ProviderId);
  const season = Number(req.query.season ?? 1) || 1;
  const episode = Number(req.query.episode ?? 1) || 1;
  const resourceId = req.query.resourceId ? String(req.query.resourceId) : undefined;
  const region = String(req.query.region || 'IN').toUpperCase();
  const titleHint = req.query.title ? String(req.query.title) : '';

  try {
    let targetId = subjectId;
    let targetProvider = detectSubjectProvider(subjectId, activeProvider);

    if (targetProvider === 'tmdb' && titleHint) {
      const searchRes =
        activeProvider === 'castle'
          ? await searchCastle(titleHint, 1)
          : activeProvider === 'anifam'
            ? await searchAniFam(titleHint, 1)
            : await searchMovieBox(titleHint, 1, region);
      const exact =
        searchRes.find((x) => x.name.toLowerCase() === titleHint.toLowerCase()) ?? searchRes[0];
      if (exact) {
        targetId = exact.id;
        targetProvider = detectSubjectProvider(exact.id, activeProvider);
      }
    }

    if (targetProvider === 'pikashow') {
      res.json(await getPikaShowPlayInfo(targetId, season, episode, resourceId));
      return;
    }
    if (targetProvider === 'castle') {
      res.json(await getCastlePlayInfo(targetId, season, episode, resourceId));
      return;
    }
    if (targetProvider === 'anifam') {
      res.json(await getAniFamPlayInfo(targetId, episode, resourceId));
      return;
    }
    if (targetProvider === 'mxplayer') {
      res.json(await getMxPlayerPlayInfo(targetId, season, episode));
      return;
    }

    res.json(await getMovieBoxPlayInfo(targetId, season, episode, resourceId, region));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Play info failed' });
  }
});

// ==================== LIVE TV & LIVE SPORTS ====================
app.get('/api/livetv/countries', async (_req, res) => {
  res.json({ countries: await getLiveTvCountries() });
});

app.get('/api/livetv/channels', async (req, res) => {
  const country = String(req.query.country || 'IN_GEO');
  const force = req.query.force === '1';
  try {
    const channels = await getLiveTvChannels(country, force);
    res.json({ channels });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Live TV fetch failed' });
  }
});

app.post('/api/livetv/resolve', async (req, res) => {
  const channel = req.body as UnifiedChannel;
  if (!channel?.streamUrl && !channel?.id) {
    res.status(400).json({ error: 'Invalid channel payload' });
    return;
  }
  try {
    const data = await resolveLiveChannelPlay(channel);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Channel resolution failed' });
  }
});

// ==================== MUSIC HUB ====================
app.get('/api/music/home', async (req, res) => {
  const source = (String(req.query.source || 'ytmusic') as MusicSource);
  try {
    res.json({ sections: await getMusicHome(source) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Music home failed' });
  }
});

app.get('/api/music/search', async (req, res) => {
  const source = (String(req.query.source || 'ytmusic') as MusicSource);
  const q = String(req.query.q || '');
  try {
    res.json({ items: await searchMusic(source, q) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Music search failed' });
  }
});

app.get('/api/music/playlist', async (req, res) => {
  const source = (String(req.query.source || 'ytmusic') as MusicSource);
  const id = String(req.query.id || '');
  const isAlbum = req.query.isAlbum === '1';
  try {
    res.json({ playlist: await getMusicPlaylistDetail(source, id, isAlbum) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Playlist load failed' });
  }
});

app.get('/api/music/stream', async (req, res) => {
  const source = (String(req.query.source || 'ytmusic') as MusicSource);
  const id = String(req.query.id || '');
  try {
    const streamUrl = await resolveMusicTrackStream(source, id);
    res.json({ streamUrl });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Track resolution failed' });
  }
});

app.get('/api/music/lyrics', async (req, res) => {
  const title = String(req.query.title || '');
  const artist = String(req.query.artist || '');
  const duration = Number(req.query.duration ?? 0) || 0;
  try {
    res.json({ lyrics: await fetchMusicLyrics(title, artist, duration) });
  } catch {
    res.json({ lyrics: null });
  }
});

// ==================== PRODUCTION STATIC FRONTEND ====================
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const candidateDists = [
  path.resolve(__dirname, '../dist'),
  path.resolve(__dirname, '../../dist'),
  path.resolve(process.cwd(), 'dist'),
];
const clientDist = candidateDists.find((p) => fs.existsSync(path.join(p, 'index.html'))) ?? candidateDists[2];
app.use('/DLIX', express.static(clientDist));
app.use(express.static(clientDist));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(clientDist, 'index.html'), (err) => {
    if (err) res.status(404).send('Run `npm run build` first or use `npm run dev`.');
  });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`[DLIX API] Streaming proxy & provider server running at http://127.0.0.1:${PORT}`);
  });
}

export default app;
