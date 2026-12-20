import { TtlLruCache, dedupeInFlight } from '../utils/cache.js';
import { cleanString, fetchJson, fetchText } from '../utils/http.js';
import { appendHdneaToken, buildStreamProxyUrl } from '../utils/proxy.js';
const channelsCache = new TtlLruCache(60);
const cookieCache = new TtlLruCache(4);
const fallbackKeysCache = new TtlLruCache(2);
const zioCache = new TtlLruCache(2);
const manishCache = new TtlLruCache(2);
let cachedCountries = null;
function normName(name) {
    return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}
function parseClearKeyMap(rawKeyId, rawKey) {
    const keys = {};
    const addHexPair = (kid, key) => {
        const cleanKid = kid.replace(/-/g, '').trim().toLowerCase();
        const cleanKey = key.replace(/-/g, '').trim().toLowerCase();
        if (/^[0-9a-f]{32}$/.test(cleanKid) && /^[0-9a-f]{32}$/.test(cleanKey)) {
            keys[cleanKid] = cleanKey;
        }
    };
    if (rawKeyId && rawKeyId.trim().startsWith('{')) {
        try {
            const parsed = JSON.parse(rawKeyId);
            for (const k of parsed.keys ?? []) {
                if (k.kid && k.k) {
                    const kidHex = Buffer.from(k.kid, 'base64url').toString('hex');
                    const keyHex = Buffer.from(k.k, 'base64url').toString('hex');
                    addHexPair(kidHex, keyHex);
                }
            }
            return keys;
        }
        catch {
            // fall through
        }
    }
    if (rawKeyId && rawKeyId.includes(':')) {
        for (const pair of rawKeyId.split(',')) {
            const [kid, k] = pair.split(':');
            if (kid && k)
                addHexPair(kid, k);
        }
    }
    else if (rawKeyId && rawKey) {
        addHexPair(rawKeyId, rawKey);
    }
    return keys;
}
async function getDynamicJioCookie() {
    const cached = cookieCache.get('jio');
    if (cached)
        return cached;
    try {
        const { ok, data } = await fetchJson(`https://allinonereborn2.online/jstrweb2/cookies.json?t=${Date.now()}`, { timeoutMs: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (ok && Array.isArray(data)) {
            const full = data.find((d) => typeof d.cookie === 'string' && d.cookie.trim())?.cookie ?? '';
            const token = full.includes('__hdnea__=') ? full.split('__hdnea__=')[1].trim() : full.trim();
            if (token) {
                cookieCache.set('jio', token, 15 * 60 * 1000);
                return token;
            }
        }
    }
    catch {
        // ignore
    }
    return '';
}
async function getFallbackKeys() {
    const cached = fallbackKeysCache.get('all');
    if (cached)
        return cached;
    try {
        const { ok, data } = await fetchJson('https://jjtvxweb.pages.dev/jstr4web.json', {
            timeoutMs: 8000,
        });
        if (ok && Array.isArray(data)) {
            fallbackKeysCache.set('all', data, 60 * 60 * 1000);
            return data;
        }
    }
    catch {
        // ignore
    }
    return [];
}
function parseUnifiedM3u(content, opts = {}) {
    const channels = [];
    const lines = content.split(/\r?\n/);
    let currentId = '';
    let currentName = '';
    let currentLogo = null;
    let currentCategory = 'General';
    let currentKeyId = null;
    let currentCookie = null;
    const currentHeaders = {};
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line)
            continue;
        if (line.startsWith('#EXTINF:')) {
            currentId = line.match(/tvg-id="([^"]*)"/)?.[1]?.trim() ?? '';
            currentLogo = line.match(/tvg-logo="([^"]*)"/)?.[1]?.trim() || null;
            const rawGroup = line.match(/group-title="([^"]*)"/)?.[1]?.trim() ?? '';
            currentCategory = rawGroup.split(';')[0]?.trim() || 'General';
            const tvgName = line.match(/tvg-name="([^"]*)"/)?.[1]?.trim();
            const commaIdx = line.lastIndexOf(',');
            currentName = (commaIdx !== -1 ? line.slice(commaIdx + 1).trim() : '') || tvgName || 'Live Channel';
        }
        else if (line.startsWith('#KODIPROP:inputstream.adaptive.license_key=')) {
            currentKeyId = line.slice('#KODIPROP:inputstream.adaptive.license_key='.length).trim();
        }
        else if (line.startsWith('#EXTHTTP:')) {
            try {
                const parsed = JSON.parse(line.slice('#EXTHTTP:'.length));
                if (parsed.cookie)
                    currentCookie = parsed.cookie;
                if (parsed['user-agent'] || parsed['User-Agent']) {
                    currentHeaders['User-Agent'] = parsed['user-agent'] || parsed['User-Agent'];
                }
            }
            catch {
                // ignore
            }
        }
        else if (line.startsWith('#EXTVLCOPT:')) {
            const opt = line.slice('#EXTVLCOPT:'.length);
            const eq = opt.indexOf('=');
            if (eq > 0) {
                const k = opt.slice(0, eq).trim().toLowerCase();
                const v = opt.slice(eq + 1).trim();
                if (k === 'http-user-agent')
                    currentHeaders['User-Agent'] = v;
                else if (k === 'http-referrer' || k === 'http-referer')
                    currentHeaders['Referer'] = v;
                else if (k === 'http-origin')
                    currentHeaders['Origin'] = v;
            }
        }
        else if (line.includes('__hdnea__=') && !line.startsWith('http')) {
            currentCookie = line.split('__hdnea__=')[1].split(/["&\s]/)[0].trim();
        }
        else if (line.startsWith('http://') || line.startsWith('https://')) {
            const parts = line.split('|');
            let streamUrl = parts[0].trim();
            if (parts.length > 1) {
                for (const kv of parts[1].split('&')) {
                    const eq = kv.indexOf('=');
                    if (eq > 0) {
                        const hk = kv.slice(0, eq).trim();
                        const hv = decodeURIComponent(kv.slice(eq + 1).trim());
                        if (hk.toLowerCase() === 'cookie')
                            currentCookie = hv;
                        else
                            currentHeaders[hk] = hv;
                    }
                }
            }
            if (opts.rewriteJapanese && streamUrl.includes('cid=') && (streamUrl.includes('jp-primehome') || streamUrl.includes(':8000'))) {
                const cid = streamUrl.match(/cid=([a-zA-Z0-9_-]+)/)?.[1];
                if (cid) {
                    streamUrl = `http://103.255.250.188:5002/${cid}.m3u8?channel=zhongying&gid=${cid}&token=guoziyun`;
                }
            }
            const tokenInUrl = streamUrl.includes('__hdnea__=')
                ? streamUrl.split('__hdnea__=')[1].split('&')[0].trim()
                : null;
            if (currentName) {
                const slug = currentName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
                const id = currentId
                    ? opts.idPrefix
                        ? `${opts.idPrefix}-${currentId}`
                        : currentId
                    : `${opts.idPrefix || 'ch'}-${slug}`;
                const clearKeys = parseClearKeyMap(currentKeyId, null);
                channels.push({
                    id,
                    name: currentName,
                    logo: currentLogo,
                    category: currentCategory,
                    streamUrl,
                    isJioTv: Boolean(opts.isJioDefault),
                    isDirectWorker: Boolean(opts.isJioDefault),
                    directKeyId: currentKeyId,
                    directCookie: tokenInUrl || currentCookie,
                    headers: Object.keys(currentHeaders).length ? { ...currentHeaders } : null,
                    drmClearKeys: Object.keys(clearKeys).length ? clearKeys : null,
                });
            }
            currentId = '';
            currentName = '';
            currentLogo = null;
            currentCategory = 'General';
            currentKeyId = null;
            currentCookie = null;
            for (const k of Object.keys(currentHeaders))
                delete currentHeaders[k];
        }
    }
    return channels;
}
async function fetchZioChannels() {
    const cached = zioCache.get('zio');
    if (cached)
        return cached;
    try {
        const { ok, text } = await fetchText(`https://raw.githubusercontent.com/sportlive18/sportlink-update/main/zio.m3u?t=${Date.now()}`, { timeoutMs: 10000 });
        if (ok && text) {
            const parsed = parseUnifiedM3u(text, { isJioDefault: true });
            const byId = new Map();
            const byName = new Map();
            for (const ch of parsed) {
                if (ch.id)
                    byId.set(ch.id, ch);
                byName.set(normName(ch.name), ch);
            }
            const res = { byId, byName };
            zioCache.set('zio', res, 10 * 60 * 1000);
            return res;
        }
    }
    catch {
        // ignore
    }
    return { byId: new Map(), byName: new Map() };
}
async function fetchManishChannels() {
    const cached = manishCache.get('manish');
    if (cached)
        return cached;
    try {
        const { ok, data } = await fetchJson(`https://jiotv-api.manishjaiswal.workers.dev/?t=${Date.now()}`, { timeoutMs: 10000 });
        if (ok && Array.isArray(data)) {
            const list = [];
            const byId = new Map();
            const byName = new Map();
            for (const item of data) {
                const name = cleanString(item.name);
                const url = cleanString(item.url);
                if (!name || !url)
                    continue;
                const id = cleanString(item.id) || `mw-${normName(name)}`;
                const keyId = cleanString(item.keyId) || null;
                const key = cleanString(item.key) || null;
                const clearKeys = parseClearKeyMap(keyId, key);
                const ch = {
                    id,
                    name,
                    logo: cleanString(item.logo) || null,
                    category: cleanString(item.category || item.cat) || 'General',
                    streamUrl: url,
                    isJioTv: true,
                    isDirectWorker: true,
                    directKeyId: keyId,
                    directKey: key,
                    directCookie: cleanString(item.cookie) || null,
                    drmClearKeys: Object.keys(clearKeys).length ? clearKeys : null,
                };
                list.push(ch);
                byId.set(id, ch);
                byName.set(normName(name), ch);
            }
            const res = { list, byId, byName };
            manishCache.set('manish', res, 10 * 60 * 1000);
            return res;
        }
    }
    catch {
        // ignore
    }
    return {
        list: [],
        byId: new Map(),
        byName: new Map(),
    };
}
function isLiveSportActive(ch) {
    const label = `${ch.name} ${ch.category}`.toLowerCase();
    if (!ch.streamUrl)
        return false;
    return !/upcoming|finished|ended|completed|not started|starts at|starts in/.test(label);
}
async function fetchFirstWorkingM3u(urls, opts = {}) {
    for (const u of urls) {
        try {
            const { ok, text } = await fetchText(u, { timeoutMs: 9000, headers: { 'User-Agent': 'Mozilla/5.0' } });
            if (ok && text && text.includes('#EXTINF')) {
                const parsed = parseUnifiedM3u(text, opts);
                if (parsed.length > 0) {
                    return opts.categoryOverride
                        ? parsed.map((c) => ({ ...c, category: opts.categoryOverride }))
                        : parsed;
                }
            }
        }
        catch {
            // try next URL
        }
    }
    return [];
}
export async function getLiveTvCountries() {
    const defaults = [
        { name: 'India Geo-Locked', code: 'IN_GEO', flag: '🇮🇳' },
        { name: 'DLIX TV (Global FAST)', code: 'AF', flag: '🌍' },
    ];
    if (cachedCountries)
        return cachedCountries;
    try {
        const { ok, data } = await fetchJson('https://iptv-org.github.io/api/countries.json', { timeoutMs: 8000 });
        if (ok && Array.isArray(data)) {
            const mapped = data
                .filter((c) => c.name && c.code)
                .map((c) => ({ name: c.name, code: c.code, flag: c.flag ?? null }));
            cachedCountries = [...defaults, ...mapped];
            return cachedCountries;
        }
    }
    catch {
        // ignore
    }
    return defaults;
}
export async function getLiveTvChannels(countryCode = 'IN_GEO', forceRefresh = false) {
    const code = countryCode.toUpperCase();
    if (!forceRefresh) {
        const cached = channelsCache.get(code);
        if (cached && cached.length > 0)
            return cached;
    }
    return dedupeInFlight(`livetv:${code}`, async () => {
        const ts = Date.now();
        let result = [];
        if (code === 'IN_GEO') {
            const [jioRes, fancodeRes, sonyRes, sunxtRes, cricketRes, dishRes, wavesRes, lgtvRes] = await Promise.all([
                (async () => {
                    const jio = await fetchFirstWorkingM3u([
                        'https://tghub.lindahicks827.workers.dev/',
                        'https://master.ranasufyan5205007.workers.dev/jiotvplus.m3u?token=jiotvplus',
                        'https://master.ranasufyan5205007.workers.dev/jiotv.m3u?token=jiotv',
                        `https://still-haze-50d5.lindahicks827.workers.dev/playlist.m3u?t=${ts}`,
                    ], { isJioDefault: true });
                    if (jio.length > 0)
                        return jio;
                    const m = await fetchManishChannels();
                    return m.list;
                })(),
                fetchFirstWorkingM3u([
                    'https://fancodeyash.mehengipadegi.workers.dev/',
                    `https://raw.githubusercontent.com/sayanpal514-hue/FANCODE-AUTO-UPDATED-PLAYLIST/main/fancode.m3u?t=${ts}`,
                    `https://raw.githubusercontent.com/drmlive/fancode-live-events/refs/heads/main/fancode.m3u?t=${ts}`,
                ], { categoryOverride: 'Fancode' }).then((list) => list.filter(isLiveSportActive)),
                fetchFirstWorkingM3u([`https://raw.githubusercontent.com/sportlive18/Sonyliv-Playlist-Autoupdate/main/sony.m3u?t=${ts}`], { categoryOverride: 'Sony LIV' }),
                fetchFirstWorkingM3u([`https://raw.githubusercontent.com/alexandermail371/cricfytv/refs/heads/main/sunxt.m3u?t=${ts}`], { categoryOverride: 'SunXT' }),
                Promise.all([
                    fetchFirstWorkingM3u(['https://raw.githubusercontent.com/srhady/willow-event/refs/heads/main/primevideo_sports.m3u'], { categoryOverride: 'Cricket Live' }),
                    fetchFirstWorkingM3u(['https://raw.githubusercontent.com/srhady/willow-event/refs/heads/main/live_sports.m3u'], { categoryOverride: 'Cricket Live' }),
                    fetchFirstWorkingM3u(['https://raw.githubusercontent.com/abusaeeidx/CricHd-playlists-Auto-Update-permanent/refs/heads/main/ALL.m3u'], { categoryOverride: 'Cricket Live' }),
                ]).then((arr) => arr.flat().filter(isLiveSportActive)),
                fetchFirstWorkingM3u(['https://raw.githubusercontent.com/alex4528y/m3u/refs/heads/main/dishtv.m3u'], { categoryOverride: 'DishTV' }),
                Promise.all([
                    fetchFirstWorkingM3u([
                        'https://playlists-by-playztv.pages.dev/wavesno.m3u',
                        'https://raw.githubusercontent.com/alex4528y/m3u/refs/heads/main/waves.m3u',
                    ], { categoryOverride: 'Waves' }),
                    fetchFirstWorkingM3u(['https://playlists-by-playztv.pages.dev/dangalp.m3u'], { categoryOverride: 'Waves' }),
                ]).then((arr) => arr.flat()),
                fetchFirstWorkingM3u(['https://raw.githubusercontent.com/himanshu-temp/m3u/main/lgtv.m3u'], { categoryOverride: 'LG TV' }),
            ]);
            result = [
                ...sonyRes,
                ...fancodeRes,
                ...cricketRes,
                ...sunxtRes,
                ...dishRes,
                ...wavesRes,
                ...lgtvRes,
                ...jioRes,
            ];
        }
        else if (code === 'AF') {
            const [primary, localNow, vizio, firetv, tdt] = await Promise.all([
                fetchFirstWorkingM3u([
                    'https://tv-api.isplay.my.id/api/v1/playlist.m3u',
                    'https://raw.githubusercontent.com/dhasap/dhanytv/main/dhanytv.m3u',
                ], { idPrefix: 'af', rewriteJapanese: true }),
                fetchFirstWorkingM3u(['https://www.apsattv.com/localnow.m3u'], { categoryOverride: 'Local Now', idPrefix: 'af' }),
                fetchFirstWorkingM3u(['https://www.apsattv.com/vizio.m3u'], { categoryOverride: 'Vizio TV', idPrefix: 'af' }),
                fetchFirstWorkingM3u(['https://www.apsattv.com/firetv.m3u'], { categoryOverride: 'Fire TV', idPrefix: 'af' }),
                fetchFirstWorkingM3u(['https://www.tdtchannels.com/lists/tv.m3u'], { categoryOverride: 'TDT Global', idPrefix: 'af' }),
            ]);
            const seen = new Set();
            for (const ch of [...primary, ...localNow, ...vizio, ...firetv, ...tdt]) {
                const k = `${normName(ch.name)}|${ch.streamUrl}`;
                if (!seen.has(k)) {
                    seen.add(k);
                    result.push(ch);
                }
            }
        }
        else {
            const url = `https://iptv-org.github.io/iptv/countries/${code.toLowerCase()}.m3u`;
            result = await fetchFirstWorkingM3u([url]);
        }
        if (result.length > 0) {
            channelsCache.set(code, result, 2 * 60 * 60 * 1000);
        }
        return result;
    });
}
export async function resolveLiveChannelPlay(channel) {
    const clearKeys = { ...(channel.drmClearKeys ?? {}) };
    if (Object.keys(clearKeys).length === 0) {
        Object.assign(clearKeys, parseClearKeyMap(channel.directKeyId, channel.directKey));
    }
    let cookieToken = '';
    if (channel.directCookie && !channel.directCookie.includes('error code')) {
        cookieToken = channel.directCookie.includes('__hdnea__=')
            ? channel.directCookie.split('__hdnea__=')[1].split(';')[0].trim()
            : channel.directCookie.split(';')[0].trim();
    }
    const isJioStream = channel.isJioTv || channel.streamUrl.includes('jio.com') || channel.streamUrl.includes('bpk-tv');
    // Pre-fetch dynamic cookie, fallback ClearKey DB, Manish, and Zio fallbacks concurrently for JioTV!
    let dynamicToken = cookieToken;
    const fallbackRawUrls = [];
    if (isJioStream) {
        const [dynCookie, fbKeys, manish, zio] = await Promise.all([
            dynamicToken ? Promise.resolve(dynamicToken) : getDynamicJioCookie(),
            Object.keys(clearKeys).length === 0 ? getFallbackKeys() : Promise.resolve([]),
            fetchManishChannels(),
            fetchZioChannels(),
        ]);
        if (!dynamicToken && dynCookie)
            dynamicToken = dynCookie;
        if (!dynamicToken) {
            for (const z of zio.byId.values()) {
                if (z.directCookie) {
                    dynamicToken = z.directCookie;
                    break;
                }
            }
        }
        if (Object.keys(clearKeys).length === 0 && fbKeys.length > 0) {
            const match = fbKeys.find((k) => cleanString(k.id) === channel.id);
            if (match) {
                Object.assign(clearKeys, parseClearKeyMap(cleanString(match.keyId), cleanString(match.key)));
                for (const p of match.keys ?? []) {
                    Object.assign(clearKeys, parseClearKeyMap(cleanString(p.keyId), cleanString(p.key)));
                }
            }
        }
        const nName = normName(channel.name);
        const mHit = manish.byId.get(channel.id) ?? manish.byName.get(nName);
        if (mHit?.streamUrl && mHit.streamUrl !== channel.streamUrl) {
            fallbackRawUrls.push(appendHdneaToken(mHit.streamUrl, mHit.directCookie || dynamicToken));
            if (mHit.drmClearKeys)
                Object.assign(clearKeys, mHit.drmClearKeys);
        }
        const zHit = zio.byId.get(channel.id) ?? zio.byName.get(nName);
        if (zHit?.streamUrl && zHit.streamUrl !== channel.streamUrl) {
            fallbackRawUrls.push(appendHdneaToken(zHit.streamUrl, zHit.directCookie || dynamicToken));
            if (zHit.drmClearKeys)
                Object.assign(clearKeys, zHit.drmClearKeys);
        }
    }
    const primaryRaw = appendHdneaToken(channel.streamUrl, dynamicToken);
    const headers = { ...(channel.headers ?? {}) };
    if (isJioStream || primaryRaw.includes('jio.com') || primaryRaw.includes('bpk-tv')) {
        headers['User-Agent'] = 'PlayTV/7.1.5 (Linux;Android 8.1.0) ExoPlayerLib/2.11.7';
    }
    // Fix Android bug: matched "Sony" instead of "Sony LIV"!
    if (channel.category.toLowerCase().includes('sony') && !headers['User-Agent']) {
        headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
    }
    const proxyOpts = { headers, hdnea: dynamicToken || undefined };
    const lower = primaryRaw.toLowerCase();
    const format = lower.includes('.mpd')
        ? 'dash'
        : lower.includes('.mp4')
            ? 'mp4'
            : 'hls';
    return {
        channel,
        streamUrl: buildStreamProxyUrl(primaryRaw, proxyOpts),
        fallbackUrls: fallbackRawUrls.map((u) => buildStreamProxyUrl(u, proxyOpts)),
        format,
        clearKeys: Object.keys(clearKeys).length > 0 ? clearKeys : null,
        headers,
        cookieToken: dynamicToken || undefined,
    };
}
