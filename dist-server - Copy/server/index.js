import express from 'express';
import cors from 'cors';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { filterReachableStreams, handleDashPathProxy, handleImageProxy, handleStreamProxy, handleSubtitleProxy, } from './utils/proxy.js';
import { CASTLE_OTT_PLATFORMS, MOVIEBOX_OTT_PLATFORMS, getTmdbDetailMeta, getTmdbOttHubData, searchTmdb, searchTmdbSuggestions, } from './providers/tmdb.js';
import { getMovieBoxDetail, getMovieBoxHomeFeed, getMovieBoxPlayInfo, getMovieBoxSearchSuggestions, getMovieBoxSectionCatalog, searchMovieBox, } from './providers/moviebox.js';
import { getCastleCategorySections, getCastleDetail, getCastleOttHubData, getCastlePlayInfo, searchCastle, } from './providers/castle.js';
import { browseAniFam, getAniFamDetail, getAniFamHomeSections, getAniFamPlayInfo, searchAniFam, } from './providers/anifam.js';
import { getMxPlayerDetail, getMxPlayerHomeSections, getMxPlayerPlayInfo, searchMxPlayer, } from './providers/mxplayer.js';
import { getPikaShowCatalog, getPikaShowDetail, getPikaShowHomeSections, getPikaShowPlayInfo, searchPikaShow, } from './providers/pikashow.js';
import { getLiveTvChannels, getLiveTvCountries, resolveLiveChannelPlay, } from './providers/livetv.js';
import { fetchMusicLyrics, getMusicHome, getMusicPlaylistDetail, resolveMusicTrackStream, searchMusic, } from './providers/music.js';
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
    const provider = String(req.query.provider || 'moviebox');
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
            }
            else if (categoryId === 5) {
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
            }
            else if (categoryId === 5) {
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
            const filteredSections = categoryId === 2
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
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load home feed' });
    }
});
// ==================== CATALOG / VIEW ALL ====================
app.get('/api/catalog', async (req, res) => {
    const provider = String(req.query.provider || 'moviebox');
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
    }
    catch (err) {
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
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load OTT hub' });
    }
});
// ==================== SEARCH & SUGGESTIONS ====================
app.get('/api/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    const provider = String(req.query.provider || 'moviebox');
    const ottId = req.query.ottId ? String(req.query.ottId) : undefined;
    const page = Number(req.query.page ?? 1) || 1;
    const region = String(req.query.region || 'IN').toUpperCase();
    if (!q) {
        res.json({ items: [] });
        return;
    }
    try {
        let items;
        if (ottId === 'pikashow' || provider === 'pikashow')
            items = await searchPikaShow(q);
        else if (ottId === 'mxplayer' && provider !== 'castle') {
            const mx = await searchMxPlayer(q);
            items = mx.length ? mx : await searchTmdb(q);
        }
        else if (provider === 'castle')
            items = await searchCastle(q, page);
        else if (provider === 'anifam')
            items = await searchAniFam(q, page);
        else if (provider === 'mxplayer')
            items = await searchMxPlayer(q);
        else
            items = await searchMovieBox(q, page, region);
        // Sort search recommendations by latest release year descending (rating tie-breaker)
        const parseYear = (y) => {
            const m = String(y ?? '').match(/\b(19|20)\d{2}\b/);
            return m ? parseInt(m[0], 10) : 0;
        };
        const parseRating = (r) => {
            const n = parseFloat(String(r ?? ''));
            return Number.isFinite(n) ? n : 0;
        };
        const sortedItems = [...items].sort((a, b) => {
            const yDiff = parseYear(b.year) - parseYear(a.year);
            if (yDiff !== 0)
                return yDiff;
            return parseRating(b.rating) - parseRating(a.rating);
        });
        res.json({ items: sortedItems });
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Search failed' });
    }
});
app.get('/api/search/suggestions', async (req, res) => {
    const q = String(req.query.q || '').trim();
    const provider = String(req.query.provider || 'moviebox');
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
    }
    catch {
        res.json({ suggestions: [] });
    }
});
// ==================== DETAIL & STREAM RESOLUTION ====================
function detectSubjectProvider(subjectId, activeProvider) {
    if (subjectId.startsWith('pikashow_'))
        return 'pikashow';
    if (subjectId.startsWith('castle_'))
        return 'castle';
    if (subjectId.startsWith('anifam_'))
        return 'anifam';
    if (subjectId.startsWith('mxplayer_'))
        return 'mxplayer';
    if (subjectId.startsWith('tmdb_'))
        return 'tmdb';
    if (subjectId.startsWith('moviebox_') || subjectId.startsWith('mb_'))
        return 'moviebox';
    return activeProvider === 'music' ? 'moviebox' : activeProvider;
}
function normalizeTitleKey(raw) {
    return raw
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}
function buildTitleVariants(rawTitle) {
    const clean = rawTitle.trim();
    if (!clean)
        return [];
    const noTagSeason = clean
        .replace(/\s*[\[(][^\])]*(?:hindi|dub|dual|eng|sub|19\d{2}|20\d{2})[^\])]*[\])]\s*/gi, ' ')
        .replace(/\s+(?:S\d{1,2}(?:\s*[-–]\s*S?\d{1,2})?|Season\s*\d+)\s*$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    const spacePunct = noTagSeason.replace(/[:\-–—]+/g, ' ').replace(/\s+/g, ' ').trim();
    return Array.from(new Set([clean, noTagSeason, spacePunct].filter((s) => s.length >= 2)));
}
function scoreTitleCandidate(candidateName, targetNorm) {
    const candNorm = normalizeTitleKey(candidateName);
    if (!candNorm || !targetNorm)
        return 0;
    if (candNorm === targetNorm)
        return 100;
    if (candNorm.startsWith(targetNorm) || targetNorm.startsWith(candNorm)) {
        return 75 - Math.min(25, Math.abs(candNorm.length - targetNorm.length));
    }
    if (candNorm.includes(targetNorm) || targetNorm.includes(candNorm)) {
        return 45 - Math.min(25, Math.abs(candNorm.length - targetNorm.length));
    }
    return 10;
}
async function searchByProvider(provider, query, region) {
    try {
        switch (provider) {
            case 'castle':
                return await searchCastle(query, 1);
            case 'anifam':
                return await searchAniFam(query, 1);
            case 'pikashow':
                return await searchPikaShow(query);
            case 'mxplayer':
                return await searchMxPlayer(query);
            case 'moviebox':
            default:
                return await searchMovieBox(query, 1, region);
        }
    }
    catch {
        return [];
    }
}
async function fetchProviderDetail(provider, subjectId, region) {
    switch (provider) {
        case 'pikashow':
            return getPikaShowDetail(subjectId);
        case 'castle':
            return getCastleDetail(subjectId);
        case 'anifam':
            return getAniFamDetail(subjectId);
        case 'mxplayer':
            return getMxPlayerDetail(subjectId);
        case 'tmdb':
            return getTmdbDetailMeta(subjectId);
        case 'moviebox':
        default:
            return getMovieBoxDetail(subjectId, region);
    }
}
async function fetchProviderPlay(provider, subjectId, season, episode, resourceId, region) {
    switch (provider) {
        case 'pikashow':
            return getPikaShowPlayInfo(subjectId, season, episode, resourceId);
        case 'castle':
            return getCastlePlayInfo(subjectId, season, episode, resourceId);
        case 'anifam':
            return getAniFamPlayInfo(subjectId, episode, resourceId);
        case 'mxplayer':
            return getMxPlayerPlayInfo(subjectId, season, episode);
        case 'tmdb':
            return { streamList: [], subTitleList: [] };
        case 'moviebox':
        default:
            return getMovieBoxPlayInfo(subjectId, season, episode, resourceId, region);
    }
}
async function findPlayableCandidatesAcrossProviders(titleHint, preferredProvider, region, excludeProviders = []) {
    const queries = buildTitleVariants(titleHint);
    if (queries.length === 0)
        return [];
    const targetNorm = normalizeTitleKey(queries[0]);
    const excluded = new Set(['tmdb', 'music', ...excludeProviders]);
    const orderedProviders = Array.from(new Set([preferredProvider, 'moviebox', 'castle', 'pikashow', 'anifam', 'mxplayer'])).filter((p) => !excluded.has(p));
    const ranked = [];
    for (const q of queries) {
        const settled = await Promise.all(orderedProviders.map(async (prov, idx) => {
            const list = await searchByProvider(prov, q, region);
            if (list.length === 0)
                return null;
            let best = list[0];
            let bestScore = scoreTitleCandidate(best.name, targetNorm);
            for (const item of list.slice(1, 8)) {
                const s = scoreTitleCandidate(item.name, targetNorm);
                if (s > bestScore) {
                    best = item;
                    bestScore = s;
                }
            }
            return {
                id: best.id,
                provider: detectSubjectProvider(best.id, prov),
                subject: best,
                score: bestScore + (idx === 0 ? 5 : 0),
            };
        }));
        for (const hit of settled) {
            if (hit && hit.score >= 30)
                ranked.push(hit);
        }
        if (ranked.some((h) => h.score >= 95))
            break;
    }
    const seenIds = new Set();
    return ranked
        .sort((a, b) => b.score - a.score)
        .filter((entry) => {
        if (seenIds.has(entry.id))
            return false;
        seenIds.add(entry.id);
        return true;
    });
}
app.get('/api/detail/:subjectId', async (req, res) => {
    const { subjectId } = req.params;
    const activeProvider = String(req.query.provider || 'moviebox');
    const region = String(req.query.region || 'IN').toUpperCase();
    const titleHint = req.query.title ? String(req.query.title) : '';
    try {
        let targetId = subjectId;
        let targetProvider = detectSubjectProvider(subjectId, activeProvider);
        let fallbackCandidates = [];
        // Bridge TMDB discovery items to playable MovieBox/Castle/PikaShow/AniFam/MXPlayer entries
        if (targetProvider === 'tmdb' && titleHint) {
            fallbackCandidates = await findPlayableCandidatesAcrossProviders(titleHint, activeProvider, region);
            if (fallbackCandidates[0]) {
                targetId = fallbackCandidates[0].id;
                targetProvider = fallbackCandidates[0].provider;
            }
        }
        let result = await fetchProviderDetail(targetProvider, targetId, region);
        // Fallback across other playable providers when primary returns null or lacks TV episodes
        const needsFallback = !result.detail || (result.detail.isTvShow && result.detail.seasonList.length === 0);
        if (needsFallback && titleHint) {
            if (fallbackCandidates.length === 0) {
                fallbackCandidates = await findPlayableCandidatesAcrossProviders(titleHint, activeProvider, region, [targetProvider]);
            }
            for (const cand of fallbackCandidates.slice(0, 3)) {
                if (cand.id === targetId)
                    continue;
                const alt = await fetchProviderDetail(cand.provider, cand.id, region);
                if (alt.detail && (!alt.detail.isTvShow || alt.detail.seasonList.length > 0)) {
                    result = alt;
                    break;
                }
                if (!result.detail && alt.detail) {
                    result = alt;
                }
            }
        }
        // Backfill TMDB metadata & season/episode listings if this item came from TMDB and playable providers lacked episodes
        if (subjectId.startsWith('tmdb_') && (!result.detail || (result.detail.isTvShow && result.detail.seasonList.length === 0))) {
            const tmdbMeta = await getTmdbDetailMeta(subjectId, result.detail?.isTvShow);
            if (!result.detail && tmdbMeta.detail) {
                result = tmdbMeta;
            }
            else if (result.detail && result.detail.seasonList.length === 0 && tmdbMeta.detail?.seasonList.length) {
                result = {
                    detail: {
                        ...result.detail,
                        isTvShow: true,
                        seasonList: tmdbMeta.detail.seasonList,
                        totalSeasons: tmdbMeta.detail.totalSeasons,
                    },
                    recommendations: result.recommendations.length > 0 ? result.recommendations : tmdbMeta.recommendations,
                };
            }
        }
        res.json(result);
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Detail fetch failed' });
    }
});
app.get('/api/play/:subjectId', async (req, res) => {
    const { subjectId } = req.params;
    const activeProvider = String(req.query.provider || 'moviebox');
    const season = Number(req.query.season ?? 1) || 1;
    const episode = Number(req.query.episode ?? 1) || 1;
    const resourceId = req.query.resourceId ? String(req.query.resourceId) : undefined;
    const region = String(req.query.region || 'IN').toUpperCase();
    const titleHint = req.query.title ? String(req.query.title) : '';
    try {
        let targetId = subjectId;
        let targetProvider = detectSubjectProvider(subjectId, activeProvider);
        let fallbackCandidates = [];
        if (targetProvider === 'tmdb' && titleHint) {
            fallbackCandidates = await findPlayableCandidatesAcrossProviders(titleHint, activeProvider, region);
            if (fallbackCandidates[0]) {
                targetId = fallbackCandidates[0].id;
                targetProvider = fallbackCandidates[0].provider;
            }
        }
        let playResult = await fetchProviderPlay(targetProvider, targetId, season, episode, resourceId, region);
        let reachableStreams = await filterReachableStreams(playResult.streamList);
        // If selected provider/entry returned 0 reachable streams (or upstream CDN returned 426 on cloud IPs),
        // automatically fall back to other providers matching this title.
        const lookupTitle = playResult.resolvedTitle || titleHint;
        if (reachableStreams.length === 0 && lookupTitle) {
            if (fallbackCandidates.length === 0) {
                fallbackCandidates = await findPlayableCandidatesAcrossProviders(lookupTitle, activeProvider, region, targetProvider === 'tmdb' ? [] : [targetProvider]);
            }
            for (const cand of fallbackCandidates.slice(0, 4)) {
                if (cand.id === targetId && cand.provider === targetProvider)
                    continue;
                const altPlay = await fetchProviderPlay(cand.provider, cand.id, season, episode, undefined, region);
                const reachableAlt = await filterReachableStreams(altPlay.streamList);
                if (reachableAlt.length > 0) {
                    playResult = {
                        ...altPlay,
                        streamList: reachableAlt,
                        subTitleList: altPlay.subTitleList.length > 0 ? altPlay.subTitleList : playResult.subTitleList,
                    };
                    reachableStreams = reachableAlt;
                    break;
                }
            }
        }
        if (reachableStreams.length > 0) {
            playResult = { ...playResult, streamList: reachableStreams };
        }
        res.json(playResult);
    }
    catch (err) {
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
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Live TV fetch failed' });
    }
});
app.post('/api/livetv/resolve', async (req, res) => {
    const channel = req.body;
    if (!channel?.streamUrl && !channel?.id) {
        res.status(400).json({ error: 'Invalid channel payload' });
        return;
    }
    try {
        const data = await resolveLiveChannelPlay(channel);
        res.json(data);
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Channel resolution failed' });
    }
});
// ==================== MUSIC HUB ====================
app.get('/api/music/home', async (req, res) => {
    const source = String(req.query.source || 'ytmusic');
    try {
        res.json({ sections: await getMusicHome(source) });
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Music home failed' });
    }
});
app.get('/api/music/search', async (req, res) => {
    const source = String(req.query.source || 'ytmusic');
    const q = String(req.query.q || '');
    try {
        res.json({ items: await searchMusic(source, q) });
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Music search failed' });
    }
});
app.get('/api/music/playlist', async (req, res) => {
    const source = String(req.query.source || 'ytmusic');
    const id = String(req.query.id || '');
    const isAlbum = req.query.isAlbum === '1';
    try {
        res.json({ playlist: await getMusicPlaylistDetail(source, id, isAlbum) });
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Playlist load failed' });
    }
});
app.get('/api/music/stream', async (req, res) => {
    const source = String(req.query.source || 'ytmusic');
    const id = String(req.query.id || '');
    try {
        const streamUrl = await resolveMusicTrackStream(source, id);
        res.json({ streamUrl });
    }
    catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Track resolution failed' });
    }
});
app.get('/api/music/lyrics', async (req, res) => {
    const title = String(req.query.title || '');
    const artist = String(req.query.artist || '');
    const duration = Number(req.query.duration ?? 0) || 0;
    try {
        res.json({ lyrics: await fetchMusicLyrics(title, artist, duration) });
    }
    catch {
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
    if (req.path.startsWith('/api/'))
        return next();
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(clientDist, 'index.html'), (err) => {
        if (err)
            res.status(404).send('Run `npm run build` first or use `npm run dev`.');
    });
});
if (!process.env.VERCEL) {
    app.listen(PORT, () => {
        console.log(`[DLIX API] Streaming proxy & provider server running at http://127.0.0.1:${PORT}`);
    });
}
export default app;
