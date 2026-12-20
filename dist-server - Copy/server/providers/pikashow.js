import crypto from 'node:crypto';
import { getOptimalImageUrl } from '../../shared/image.js';
import { TtlLruCache, dedupeInFlight } from '../utils/cache.js';
import { dohFetchJson, dohFetchText } from '../utils/doh.js';
import { cleanString, fetchText } from '../utils/http.js';
import { buildStreamProxyUrl, registerVirtualM3u8Resolver } from '../utils/proxy.js';
const BASE_URL = 'https://manoda.co';
const API_KEY = 'picashow-api-secret-key';
const BUILD_VER = '2611111';
const WEBVIEW_UA = 'Mozilla/5.0 (Linux; Android 13; sdk_gphone_x86_64 Build/TE1A.220922.010; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/103.0.5060.71 Mobile Safari/537.36';
const SAFARI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Mobile/15E148 Safari/604.1';
const EXOPLAYER_UA = `null/${BUILD_VER} (Linux;Android 13) ExoPlayerLib/2.18.1`;
const DALVIK_UA = 'Dalvik/2.1.0 (Linux; U; Android 13; sdk_gphone_x86_64 Build/TE1A.220922.010)';
const EXO_DOMAINS = new Set([
    'mainstr.site', 'www.aparat.com', 'llvod.mxplay.com', 'nocokies.site',
    'hunstream.hungama.com', 'mainint.site', 's2.content.video.llnw.net',
    'rest-as.ott.kaltura.com', 'streaming.sonyliv.com', 'vuclip-a.akamaihd.net',
    'i-cdn-0.awsindstream.com', 'streamsb.tv', 'plus2.uhub.com', 'voe.sx', 'archive.org',
]);
const DALVIK_DOMAINS = new Set([
    'thjumain.site', 'drive.google.com', 'dl.downlodfilm.ir', 'cdn81.turkturk.net',
    'moviespur.pw', 'd1o5oepmonzgud.cloudfront.net', 'amzuser0828.shareink.net',
    'awsindatream.com', 'buz.drivelicker.xyz',
]);
const SESSION_UUID = crypto.randomUUID();
const SESSION_GAID = crypto.randomUUID();
const API_UA = `Pikashow/${BUILD_VER} (Android 13; sdk_gphone_x86_64; Channel/pikashow; gaid/${SESSION_GAID}); Uuid/${SESSION_UUID}`;
const pikaCache = new TtlLruCache(200);
const sectionRawMaps = new Map();
const virtualPlaylists = new TtlLruCache(150);
let reportInitDone = false;
function getRawItem(subjectId) {
    for (const m of sectionRawMaps.values()) {
        const found = m.get(subjectId);
        if (found)
            return found;
    }
    return undefined;
}
registerVirtualM3u8Resolver((url) => virtualPlaylists.get(url) ?? virtualPlaylists.get(url.split('?')[0]) ?? null);
function signPikaRequest(method, path) {
    const ts = String(Math.floor(Date.now() / 1000));
    const payload = `${method.toUpperCase()}\n${path}\n${ts}\n`;
    const sig = crypto.createHmac('sha256', API_KEY).update(payload, 'utf8').digest('hex');
    return {
        'User-Agent': API_UA,
        'X-API-Key': API_KEY,
        'X-Timestamp': ts,
        'X-Signature': sig,
        Connection: 'Keep-Alive',
    };
}
async function ensureReportInit() {
    if (reportInitDone)
        return;
    await dedupeInFlight('pika:init', async () => {
        if (reportInitDone)
            return;
        const url = `${BASE_URL}/v1/api/report?event=init&uuid=${SESSION_UUID}&gaid=${SESSION_GAID}&version=${BUILD_VER}&channel=pikashow`;
        const { ok } = await dohFetchText(url, {
            timeoutMs: 8000,
            headers: signPikaRequest('GET', '/v1/api/report'),
        }).catch(() => ({ ok: false }));
        if (ok)
            reportInitDone = true;
    });
}
function getDomainStreamHeaders(streamUrl, referer = '', origin = '') {
    let host = '';
    try {
        host = new URL(streamUrl).hostname.toLowerCase();
    }
    catch {
        host = '';
    }
    if (EXO_DOMAINS.has(host)) {
        return { 'User-Agent': EXOPLAYER_UA, Connection: 'Keep-Alive' };
    }
    if (DALVIK_DOMAINS.has(host)) {
        return { 'User-Agent': DALVIK_UA, Connection: 'Keep-Alive' };
    }
    if (host === 'streamtape.site') {
        return { 'User-Agent': WEBVIEW_UA, Connection: 'Keep-Alive' };
    }
    return {
        'User-Agent': SAFARI_UA,
        Referer: referer || (host ? `https://${host}/` : ''),
        Origin: origin || (host ? `https://${host}` : ''),
    };
}
function decodeLayerA(encrypted, isSeries = false) {
    if (!encrypted)
        return [];
    const xorKey = [12425, 12327];
    let out = '';
    for (let i = 0; i < encrypted.length; i++) {
        out += String.fromCharCode(encrypted.charCodeAt(i) ^ xorKey[i % 2]);
    }
    const normalized = isSeries ? out.replace(/\/v\//, '/e/') : out.replace(/\/v\//g, '/e/');
    const rawUrls = normalized
        .split('$')
        .map((s) => s.replace(/\n/g, '').trim())
        .filter((s) => s.startsWith('http'));
    const filtered = rawUrls.length > 1 ? rawUrls.filter((u) => !u.includes('/watch/')) : rawUrls;
    let server1Found = false;
    let serverIdx = 2;
    return filtered.map((u) => {
        if (!server1Found && u.includes('pikachu.app&?sinku')) {
            server1Found = true;
            return { label: 'Server1', url: u };
        }
        return { label: `Server${serverIdx++}`, url: u };
    });
}
function extractRawLinks(targetNode, isTvShow) {
    if (!targetNode)
        return [];
    const rawLinks = [];
    const seen = new Set();
    const clientUrls = targetNode.clientUrls ?? [];
    for (let i = 0; i < clientUrls.length; i++) {
        const item = clientUrls[i];
        const u = cleanString(item?.url);
        if (u && !seen.has(u)) {
            seen.add(u);
            rawLinks.push({ label: cleanString(item?.label) || `Server ${i + 1}`, url: u });
        }
    }
    const enc = cleanString(targetNode.encU ?? targetNode.encUrl ?? targetNode.ln ?? targetNode.link);
    if (enc) {
        for (const dec of decodeLayerA(enc, isTvShow)) {
            if (dec.url && !seen.has(dec.url)) {
                seen.add(dec.url);
                const dup = rawLinks.some((r) => r.label.toLowerCase() === dec.label.toLowerCase());
                rawLinks.push({ label: dup ? `Server${rawLinks.length + 1}` : dec.label, url: dec.url });
            }
        }
    }
    if (rawLinks.length === 0 && !isTvShow) {
        const detailArr = targetNode.detail ?? [];
        for (let i = 0; i < detailArr.length; i++) {
            const u = cleanString(detailArr[i]?.url);
            if (u && !seen.has(u)) {
                seen.add(u);
                rawLinks.push({ label: `Server ${i + 1}`, url: u });
            }
        }
    }
    return rawLinks;
}
async function fetchPikaSection(section) {
    const cached = pikaCache.get(`section:${section}`);
    if (cached)
        return cached;
    return dedupeInFlight(`pika:sec:${section}`, async () => {
        const again = pikaCache.get(`section:${section}`);
        if (again)
            return again;
        await ensureReportInit();
        const url = `${BASE_URL}/v1/api/videos?type=${section}&channel=pikashow`;
        const timeoutMs = section === 'main_page' ? 15000 : 45000;
        let rawPayload = null;
        try {
            const res = await dohFetchJson(url, {
                timeoutMs,
                headers: signPikaRequest('GET', '/v1/api/videos'),
            });
            if (res.ok && res.data)
                rawPayload = res.data;
        }
        catch {
            return [];
        }
        if (!rawPayload)
            return [];
        // Real manoda.co returns `{ records: [...] }` or `{ series: [...] }` (fallback array)
        let arr = [];
        if (Array.isArray(rawPayload)) {
            arr = rawPayload;
        }
        else if (typeof rawPayload === 'object') {
            const obj = rawPayload;
            arr = (obj.records ?? obj.series ?? obj.data ?? []);
        }
        if (!Array.isArray(arr) || arr.length === 0)
            return [];
        const subjects = [];
        const secRawMap = new Map();
        for (let i = 0; i < arr.length; i++) {
            const obj = arr[i];
            if (!obj || typeof obj !== 'object')
                continue;
            const title = cleanString(obj.t ?? obj.nm ?? obj.title);
            if (!title)
                continue;
            const so = cleanString(obj.so) || `${section}_${i}`;
            const isSeriesSection = section === 'series' || (section === 'main_page' && Array.isArray(obj.detail) && obj.detail.some((d) => typeof d === 'object' && d !== null && 'episodes' in d));
            const id = isSeriesSection ? `pikashow_${so}` : `pikashow_${section}_${so}`;
            const poster = getOptimalImageUrl(cleanString(obj.c ?? obj.im), 360);
            const genres = cleanString(obj.g)
                .split(/[,/]/)
                .map((s) => s.trim())
                .filter(Boolean);
            const rawYear = cleanString(obj.y ?? obj.yr);
            const year = /^\d{4}/.test(rawYear) && rawYear !== '0' ? rawYear.slice(0, 4) : null;
            const desc = cleanString(obj.tg ?? obj.ds) || genres.join(' • ');
            const detailArr = obj.detail ?? [];
            const totalSeasons = isSeriesSection && detailArr.length > 0 ? detailArr.length : 1;
            const sampleNode = isSeriesSection
                ? (detailArr[0]?.episodes?.[0] ?? obj)
                : obj;
            const detectors = extractRawLinks(sampleNode, isSeriesSection).map((lnk, idx) => ({
                resourceId: `pikashow_srv_${idx}`,
                name: lnk.label,
            }));
            const sub = {
                id,
                name: title,
                poster,
                backdrop: poster,
                description: desc,
                rating: cleanString(obj.rt) || null,
                year,
                genres,
                isTvShow: isSeriesSection,
                totalSeasons,
                duration: null,
                cast: [],
                dubs: [],
                seasonList: [],
                resourceDetectors: detectors,
                provider: 'pikashow',
            };
            secRawMap.set(id, { ...obj, __isTvShow: isSeriesSection });
            subjects.push(sub);
        }
        sectionRawMaps.set(section, secRawMap);
        pikaCache.set(`section:${section}`, subjects, 4 * 60 * 60 * 1000);
        return subjects;
    });
}
export async function getPikaShowHomeSections() {
    const mainPage = await fetchPikaSection('main_page');
    // Trigger background prefetch of full catalogs without blocking initial Home load
    void Promise.allSettled([
        fetchPikaSection('bollywood'),
        fetchPikaSection('hollywood'),
        fetchPikaSection('series'),
    ]);
    const bollyCached = pikaCache.get('section:bollywood');
    const hollyCached = pikaCache.get('section:hollywood');
    const seriesCached = pikaCache.get('section:series');
    const sections = [];
    if (mainPage.length > 0) {
        sections.push({
            title: 'Featured Spotlight',
            type: 'BANNER',
            items: mainPage.slice(0, 6),
            deepLink: '',
            rankingListId: '',
        });
        sections.push({
            title: 'Trending on PikaShow',
            type: 'SUBJECTS_MOVIE',
            items: mainPage,
            deepLink: '',
            rankingListId: '',
        });
    }
    if (bollyCached?.length) {
        sections.push({
            title: 'Latest Bollywood',
            type: 'SUBJECTS_MOVIE',
            items: bollyCached.slice(0, 24),
            deepLink: '',
            rankingListId: '',
        });
    }
    if (hollyCached?.length) {
        sections.push({
            title: 'Latest Hollywood',
            type: 'SUBJECTS_MOVIE',
            items: hollyCached.slice(0, 24),
            deepLink: '',
            rankingListId: '',
        });
    }
    if (seriesCached?.length) {
        sections.push({
            title: 'Popular Web Series',
            type: 'SUBJECTS_MOVIE',
            items: seriesCached.slice(0, 24),
            deepLink: '',
            rankingListId: '',
        });
    }
    // If full catalogs weren't cached yet, fetch bollywood + hollywood quickly alongside main_page
    if (!bollyCached?.length && !hollyCached?.length) {
        const [bolly, holly] = await Promise.all([
            fetchPikaSection('bollywood'),
            fetchPikaSection('hollywood'),
        ]);
        if (bolly.length > 0) {
            sections.push({
                title: 'Latest Bollywood',
                type: 'SUBJECTS_MOVIE',
                items: bolly.slice(0, 24),
                deepLink: '',
                rankingListId: '',
            });
        }
        if (holly.length > 0) {
            sections.push({
                title: 'Latest Hollywood',
                type: 'SUBJECTS_MOVIE',
                items: holly.slice(0, 24),
                deepLink: '',
                rankingListId: '',
            });
        }
    }
    return sections;
}
export async function getPikaShowCatalog() {
    const [mainPage, bollywood, hollywood, series] = await Promise.all([
        fetchPikaSection('main_page'),
        fetchPikaSection('bollywood'),
        fetchPikaSection('hollywood'),
        fetchPikaSection('series'),
    ]);
    const seen = new Set();
    const combined = [];
    for (const item of [...mainPage, ...bollywood, ...hollywood, ...series]) {
        if (!seen.has(item.id)) {
            seen.add(item.id);
            combined.push(item);
        }
    }
    return combined;
}
export async function searchPikaShow(query) {
    const q = query.trim().toLowerCase();
    if (!q)
        return [];
    const all = await getPikaShowCatalog();
    return all.filter((m) => m.name.toLowerCase().includes(q) ||
        m.genres.some((g) => g.toLowerCase().includes(q)));
}
function parseLeadingInt(val, fallback = 1) {
    const s = cleanString(val);
    const m = s.match(/(\d+)/);
    return m ? parseInt(m[1], 10) : fallback;
}
async function ensureIdLoaded(subjectId) {
    if (getRawItem(subjectId))
        return;
    if (subjectId.startsWith('pikashow_main_page_'))
        await fetchPikaSection('main_page');
    else if (subjectId.startsWith('pikashow_bollywood_'))
        await fetchPikaSection('bollywood');
    else if (subjectId.startsWith('pikashow_hollywood_'))
        await fetchPikaSection('hollywood');
    else
        await fetchPikaSection('series');
    if (!getRawItem(subjectId))
        await getPikaShowCatalog();
}
export async function getPikaShowDetail(subjectId) {
    await ensureIdLoaded(subjectId);
    const catalog = await getPikaShowCatalog();
    const base = catalog.find((c) => c.id === subjectId);
    const raw = getRawItem(subjectId);
    if (!base || !raw)
        return { detail: null, recommendations: [] };
    const seasonList = [];
    const rawDetail = raw.detail ?? [];
    if (base.isTvShow && rawDetail.length > 0) {
        for (const s of rawDetail) {
            const sNum = parseLeadingInt(s.season ?? s.season_number ?? s.name, seasonList.length + 1);
            const rawEps = s.episodes ?? [];
            const eps = rawEps.length > 0
                ? rawEps.map((ep, idx) => {
                    const epNum = parseLeadingInt(ep.e ?? ep.episode_number ?? ep.episode ?? ep.name, idx + 1);
                    return {
                        episode: epNum,
                        title: cleanString(ep.name ?? ep.title) || `Episode ${epNum}`,
                        duration: '45 min',
                        stillPath: base.backdrop || base.poster,
                    };
                })
                : Array.from({ length: Math.max(1, Number(s.episodes_count ?? 1) || 1) }, (_, idx) => ({
                    episode: idx + 1,
                    title: `Episode ${idx + 1}`,
                    duration: '45 min',
                    stillPath: base.backdrop || base.poster,
                }));
            if (eps.length > 0) {
                seasonList.push({ season: sNum, episodeList: eps, resolutions: [1080, 720, 480], resolutionEpCounts: {} });
            }
        }
    }
    else if (base.isTvShow) {
        const epCount = Math.min(50, Math.max(1, Number(raw.episodes_count ?? 1) || 1));
        const eps = Array.from({ length: epCount }, (_, idx) => ({
            episode: idx + 1,
            title: `Episode ${idx + 1}`,
            duration: '45 min',
            stillPath: base.backdrop || base.poster,
        }));
        seasonList.push({ season: 1, episodeList: eps, resolutions: [1080, 720, 480], resolutionEpCounts: {} });
    }
    return {
        detail: {
            ...base,
            seasonList,
            totalSeasons: Math.max(1, seasonList.length),
        },
        recommendations: catalog.filter((c) => c.id !== subjectId).slice(0, 12),
    };
}
function extractBalancedJsonObject(html, startPattern) {
    const match = startPattern.exec(html);
    if (!match || match.index === undefined)
        return null;
    const openIdx = html.indexOf('{', match.index);
    if (openIdx === -1)
        return null;
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let i = openIdx; i < html.length && i < openIdx + 30000; i++) {
        const ch = html[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            continue;
        }
        if (ch === '"' && !inSingle) {
            inDouble = !inDouble;
            continue;
        }
        if (!inSingle && !inDouble) {
            if (ch === '{')
                depth++;
            else if (ch === '}') {
                depth--;
                if (depth === 0) {
                    const rawObj = html.slice(openIdx, i + 1);
                    try {
                        return JSON.parse(rawObj);
                    }
                    catch {
                        try {
                            const normalized = rawObj.replace(/'([^'\\]*)'/g, '"$1"').replace(/,\s*}/g, '}');
                            return JSON.parse(normalized);
                        }
                        catch {
                            return null;
                        }
                    }
                }
            }
        }
    }
    return null;
}
function rewriteEmbedHosts(url) {
    const cleaned = url.replace('d=pikachu.app', 'd=allmovielandapp.app').replace(/[?&]?sinku/g, '');
    const candidates = [cleaned];
    const fallbackHosts = ['https://difox453rub.com', 'https://quske451vub.com', 'https://hetka452fer.com'];
    for (const h of fallbackHosts) {
        const rewritten = cleaned.replace(/^https?:\/\/[^/]+/i, h);
        if (!candidates.includes(rewritten))
            candidates.push(rewritten);
    }
    return candidates;
}
async function resolveStreamtape(rawUrl) {
    const candidates = [rawUrl.replace(/streamtape\.[^/]+/, 'streamtape.site'), rawUrl];
    for (const u of candidates) {
        try {
            const { ok, text } = await dohFetchText(u, {
                timeoutMs: 9000,
                headers: { 'User-Agent': WEBVIEW_UA },
            }).catch(() => fetchText(u, { timeoutMs: 8000, headers: { 'User-Agent': WEBVIEW_UA } }));
            if (!ok || !text)
                continue;
            const m = text.match(/(?:norobotlink|robotlink)['"]?\)\.innerHTML\s*=\s*['"]([^'"]+)['"]\s*\+\s*\(?['"]([^'"]+)['"]\)?(?:\.substring\((\d+)\))?/);
            if (m) {
                let direct = `${m[1]}${m[2].slice(m[3] ? parseInt(m[3], 10) : 0)}`.trim();
                if (direct.startsWith('//'))
                    direct = `https:${direct}`;
                else if (direct.startsWith('/'))
                    direct = `https://streamtape.site${direct}`;
                if (!direct.startsWith('http'))
                    continue;
                direct += direct.includes('?') ? '&stream=1' : '?stream=1';
                return [
                    {
                        quality: 'HD (Streamtape)',
                        rawUrl: direct,
                        url: buildStreamProxyUrl(direct, { headers: { 'User-Agent': WEBVIEW_UA } }),
                        headers: { 'User-Agent': WEBVIEW_UA },
                        format: 'mp4',
                    },
                ];
            }
        }
        catch {
            // try next
        }
    }
    return [];
}
async function postPlaylistToken(origin, embedUrl, tokenOrPath, csrfKey) {
    const clean = tokenOrPath.replace(/^~/, '').trim();
    if (!clean)
        return null;
    const targets = clean.startsWith('http')
        ? [clean]
        : [`${origin}/playlist/${clean}.txt`, `${origin}/playlist/${clean}`, `${origin}/${clean}`];
    for (const target of targets) {
        try {
            const { ok, text } = await dohFetchText(target, {
                method: 'POST',
                timeoutMs: 10000,
                headers: {
                    'User-Agent': WEBVIEW_UA,
                    Origin: origin,
                    Referer: embedUrl,
                    'X-CSRF-TOKEN': csrfKey,
                },
                body: '',
            });
            if (!ok || !text.trim())
                continue;
            let normalized = text.trim();
            if (normalized.startsWith('"') && normalized.endsWith('"')) {
                try {
                    normalized = String(JSON.parse(normalized));
                }
                catch {
                    normalized = normalized.slice(1, -1);
                }
            }
            return { url: target, body: normalized };
        }
        catch {
            // try next target
        }
    }
    return null;
}
function collectAudioTracksFromPlaylistTree(nodes, targetSeason, targetEpisode) {
    const tracks = [];
    const collectRecursive = (arr, prefix = '') => {
        for (const item of arr) {
            if (typeof item !== 'object' || item === null)
                continue;
            const rec = item;
            const tLabel = cleanString(rec.title);
            const label = prefix && tLabel ? `${prefix} - ${tLabel}` : tLabel || prefix;
            const f = cleanString(rec.file);
            if (f) {
                tracks.push({ title: tLabel || label || `Track ${tracks.length + 1}`, file: f });
            }
            if (Array.isArray(rec.folder)) {
                collectRecursive(rec.folder, label);
            }
        }
    };
    const hasFolders = nodes.some((n) => typeof n === 'object' && n !== null && Array.isArray(n.folder));
    if (!hasFolders) {
        collectRecursive(nodes);
        return tracks;
    }
    let seasonNodes = nodes.filter((n) => {
        if (typeof n !== 'object' || n === null)
            return false;
        const rec = n;
        const title = cleanString(rec.title).toLowerCase();
        return cleanString(rec.id) === String(targetSeason) || title.includes(`season ${targetSeason}`);
    });
    if (seasonNodes.length === 0)
        seasonNodes = nodes;
    const matchedEpNodes = [];
    const allEpNodes = [];
    for (const sNode of seasonNodes) {
        const folder = sNode?.folder;
        if (!Array.isArray(folder))
            continue;
        for (const epNode of folder) {
            allEpNodes.push(epNode);
            if (typeof epNode !== 'object' || epNode === null)
                continue;
            const rec = epNode;
            const title = cleanString(rec.title).toLowerCase();
            const isMatch = cleanString(rec.episode) === String(targetEpisode) ||
                cleanString(rec.id).endsWith(`-${targetEpisode}`) ||
                new RegExp(`\\b(?:episode|ep|e)?\\s*0*${targetEpisode}\\b`).test(title);
            if (isMatch)
                matchedEpNodes.push(epNode);
        }
    }
    collectRecursive(matchedEpNodes.length > 0 ? matchedEpNodes : allEpNodes);
    return tracks;
}
async function expandHlsMasterIntoItems(masterUrl, baseLabel, headers) {
    try {
        const { ok, text, finalUrl } = await dohFetchText(masterUrl, { timeoutMs: 9000, headers });
        if (!ok || !text.includes('#EXTM3U'))
            return [];
        const items = [];
        if (text.includes('#EXT-X-STREAM-INF')) {
            const lines = text.split(/\r?\n/);
            const variants = [];
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i].trim();
                if (!line.startsWith('#EXT-X-STREAM-INF:'))
                    continue;
                const resM = line.match(/RESOLUTION=\d+x(\d+)/i);
                const height = resM ? parseInt(resM[1], 10) : 0;
                const nextLine = lines[i + 1]?.trim();
                if (nextLine && !nextLine.startsWith('#')) {
                    variants.push({ height, url: new URL(nextLine, finalUrl).toString() });
                }
            }
            variants.sort((a, b) => b.height - a.height);
            for (const v of variants) {
                const qLabel = v.height >= 2160 ? '4K' : v.height > 0 ? `${v.height}p` : baseLabel;
                items.push({
                    quality: variants.length > 1 ? `${qLabel} (${baseLabel})` : qLabel,
                    rawUrl: v.url,
                    url: buildStreamProxyUrl(v.url, { headers }),
                    headers,
                    format: 'hls',
                });
            }
        }
        return items;
    }
    catch {
        return [];
    }
}
async function resolveEmbedServer(serverName, rawUrl, season, episode) {
    if (/youtube\.com|youtu\.be/i.test(rawUrl))
        return [];
    if (/streamtape\./i.test(rawUrl))
        return resolveStreamtape(rawUrl);
    if (rawUrl.includes('pikachu.app&?sinku') || rawUrl.includes('/play/')) {
        for (const candidateUrl of rewriteEmbedHosts(rawUrl)) {
            try {
                const origin = new URL(candidateUrl).origin;
                const { ok, text } = await dohFetchText(candidateUrl, {
                    timeoutMs: 9000,
                    headers: { 'User-Agent': WEBVIEW_UA, Referer: `${origin}/` },
                });
                if (!ok || !text)
                    continue;
                const cfg = extractBalancedJsonObject(text, /(?:let|var)\s+p3\s*=/) ||
                    extractBalancedJsonObject(text, /pcData\s*=/) ||
                    extractBalancedJsonObject(text, /new\s+HDVBPlayer\s*\(/);
                const csrfKey = cleanString(cfg?.key);
                const fileToken = cleanString(cfg?.file);
                if (!fileToken)
                    continue;
                const plRes = await postPlaylistToken(origin, candidateUrl, fileToken, csrfKey);
                if (!plRes)
                    continue;
                const hdrs = getDomainStreamHeaders(plRes.url, `${origin}/`, origin);
                if (plRes.body.startsWith('#EXTM3U')) {
                    virtualPlaylists.set(plRes.url, plRes.body, 20 * 60 * 1000);
                    return [
                        {
                            quality: `Auto (${serverName})`,
                            rawUrl: plRes.url,
                            url: buildStreamProxyUrl(plRes.url, { headers: hdrs }),
                            headers: hdrs,
                            format: 'hls',
                        },
                    ];
                }
                if (plRes.body.startsWith('http')) {
                    const variantItems = await expandHlsMasterIntoItems(plRes.body, serverName, hdrs);
                    if (variantItems.length > 0)
                        return variantItems;
                    return [
                        {
                            quality: `Auto (${serverName})`,
                            rawUrl: plRes.body,
                            url: buildStreamProxyUrl(plRes.body, { headers: hdrs }),
                            headers: hdrs,
                            format: 'hls',
                        },
                    ];
                }
                if (plRes.body.startsWith('[')) {
                    const tree = JSON.parse(plRes.body);
                    const trackFiles = collectAudioTracksFromPlaylistTree(tree, season, episode);
                    const resolvedTracks = await Promise.all(trackFiles.slice(0, 4).map(async (tr) => {
                        const r = await postPlaylistToken(origin, candidateUrl, tr.file, csrfKey);
                        if (!r)
                            return null;
                        if (r.body.startsWith('#EXTM3U')) {
                            virtualPlaylists.set(r.url, r.body, 20 * 60 * 1000);
                            return { label: tr.title, url: r.url };
                        }
                        if (r.body.startsWith('http')) {
                            return { label: tr.title, url: r.body };
                        }
                        return null;
                    }));
                    const valid = resolvedTracks.filter((x) => x !== null);
                    if (valid.length > 0) {
                        const firstVariants = await expandHlsMasterIntoItems(valid[0].url, `${valid[0].label} • ${serverName}`, hdrs);
                        if (firstVariants.length > 0 && valid.length === 1)
                            return firstVariants;
                        return valid.map((v) => ({
                            quality: valid.length > 1 ? `${v.label} (${serverName})` : `Auto (${serverName})`,
                            rawUrl: v.url,
                            url: buildStreamProxyUrl(v.url, { headers: hdrs }),
                            headers: hdrs,
                            format: 'hls',
                        }));
                    }
                }
            }
            catch {
                // try next host
            }
        }
        return [];
    }
    // Direct Server2 (e.g. malenkihuj.site/getm3u8/..., kitaiskipidarmot.site/getm3u8/...) or MP4
    const lower = rawUrl.toLowerCase();
    if (lower.includes('/e/') && !lower.includes('.m3u8') && !lower.includes('.mp4'))
        return [];
    const origin = (() => {
        try {
            return new URL(rawUrl).origin;
        }
        catch {
            return '';
        }
    })();
    const hdrs = getDomainStreamHeaders(rawUrl, origin ? `${origin}/` : '', origin);
    if (lower.includes('getm3u8') || lower.includes('.m3u8')) {
        const expanded = await expandHlsMasterIntoItems(rawUrl, serverName, hdrs);
        if (expanded.length > 0) {
            return [
                ...expanded,
                {
                    quality: `Auto (${serverName})`,
                    rawUrl,
                    url: buildStreamProxyUrl(rawUrl, { headers: hdrs }),
                    headers: hdrs,
                    format: 'hls',
                },
            ];
        }
        return [
            {
                quality: `Auto (${serverName})`,
                rawUrl,
                url: buildStreamProxyUrl(rawUrl, { headers: hdrs }),
                headers: hdrs,
                format: 'hls',
            },
        ];
    }
    if (lower.includes('.mp4')) {
        return [
            {
                quality: serverName,
                rawUrl,
                url: buildStreamProxyUrl(rawUrl, { headers: hdrs }),
                headers: hdrs,
                format: 'mp4',
            },
        ];
    }
    return [];
}
export async function getPikaShowPlayInfo(subjectId, seasonNumber = 1, episodeNumber = 1, resourceId) {
    await ensureIdLoaded(subjectId);
    const raw = getRawItem(subjectId);
    if (!raw)
        return { streamList: [], subTitleList: [] };
    const isTvShow = Boolean(raw.__isTvShow);
    let targetNode = raw;
    if (isTvShow) {
        const detailArr = raw.detail ?? [];
        for (let i = 0; i < detailArr.length; i++) {
            const sObj = detailArr[i];
            const sNum = parseLeadingInt(sObj?.season ?? sObj?.season_number ?? sObj?.name, i + 1);
            if (sNum === seasonNumber || detailArr.length === 1) {
                const eps = sObj?.episodes ?? [];
                const matchedEp = eps.find((ep, idx) => parseLeadingInt(ep?.e ?? ep?.episode_number ?? ep?.episode ?? ep?.name, idx + 1) === episodeNumber);
                if (matchedEp) {
                    targetNode = matchedEp;
                    break;
                }
            }
        }
    }
    const rawLinks = extractRawLinks(targetNode, isTvShow);
    if (rawLinks.length === 0)
        return { streamList: [], subTitleList: [] };
    const requestedIdx = resourceId?.startsWith('pikashow_srv_')
        ? parseInt(resourceId.slice('pikashow_srv_'.length), 10)
        : Number.NaN;
    const orderedLinks = Number.isFinite(requestedIdx) && requestedIdx >= 0 && requestedIdx < rawLinks.length
        ? [rawLinks[requestedIdx]]
        : rawLinks.slice(0, 4);
    const nested = await Promise.all(orderedLinks.map((lnk) => resolveEmbedServer(lnk.label, lnk.url, seasonNumber, episodeNumber)));
    const flat = nested.flat();
    // Deduplicate by rawUrl and sort highest resolution first
    const seenUrls = new Set();
    const streamList = flat
        .filter((s) => {
        if (!s.rawUrl || seenUrls.has(s.rawUrl))
            return false;
        seenUrls.add(s.rawUrl);
        return true;
    })
        .sort((a, b) => {
        const parseQ = (q) => {
            if (/4k|2160/i.test(q))
                return 2160;
            const m = q.match(/(\d{3,4})p/i);
            return m ? parseInt(m[1], 10) : 0;
        };
        return parseQ(b.quality) - parseQ(a.quality);
    });
    return {
        streamList,
        subTitleList: [],
        resolvedTitle: cleanString(raw.t ?? raw.nm ?? raw.title) || undefined,
    };
}
