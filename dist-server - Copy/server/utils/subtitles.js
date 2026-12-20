import { fetchWithTimeout } from './http.js';
import { TtlLruCache } from './cache.js';
const OPENSUBTITLES_BASE = 'https://api.opensubtitles.com/api/v1/';
const OPENSUBTITLES_API_KEY = 'ZRN9QpqcTxje5UH3bV1RuugwitxkqB53';
const OPENSUBTITLES_UA = 'player2024';
// Bounded cache with 2-hour TTL (prevents stale expired OpenSubtitles download links & Movie/TV collisions)
const openSubCache = new TtlLruCache(120);
export async function fetchOpenSubtitleFallback(title, isMovie, season = 1, episode = 1, language = 'en') {
    if (!title.trim())
        return null;
    // Improved title cleanup without leaving dangling dashes/punctuation
    const cleanedTitle = title
        .replace(/\[.*?\]|\(.*?\)/g, ' ')
        .replace(/\b(hindi\s*dub|dubbed|dual\s*audio|1080p|720p|480p|4k|web-dl|hdrip)\b/gi, ' ')
        .replace(/\bseason\s*\d+\b|\bs\d{1,2}e\d{1,2}\b/gi, ' ')
        .replace(/[-:|]+\s*$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleanedTitle)
        return null;
    // Include `isMovie` in key to prevent Movie vs TV S01E01 collisions!
    const cacheKey = `${isMovie ? 'M' : 'T'}|${cleanedTitle.toLowerCase()}|${isMovie ? 0 : season}|${isMovie ? 0 : episode}|${language}`;
    const cached = openSubCache.get(cacheKey);
    if (cached)
        return cached;
    try {
        const params = new URLSearchParams();
        if (!isMovie) {
            params.set('episode_number', String(episode));
            params.set('season_number', String(season));
        }
        params.set('languages', language);
        params.set('order_by', 'download_count');
        params.set('query', cleanedTitle);
        const searchRes = await fetchWithTimeout(`${OPENSUBTITLES_BASE}subtitles?${params.toString()}`, {
            timeoutMs: 8000,
            headers: {
                'Api-Key': OPENSUBTITLES_API_KEY,
                'User-Agent': OPENSUBTITLES_UA,
                Accept: 'application/json',
            },
        });
        if (!searchRes.ok)
            return null;
        const searchData = (await searchRes.json());
        const items = searchData.data ?? [];
        if (!items.length)
            return null;
        // Prefer human-translated subtitles first
        const ordered = [
            ...items.filter((x) => !x.attributes?.machine_translated),
            ...items.filter((x) => x.attributes?.machine_translated),
        ];
        let targetFileId = null;
        let fileName = '';
        for (const item of ordered) {
            const f = item.attributes?.files?.[0];
            if (f?.file_id && f.file_id > 0) {
                targetFileId = f.file_id;
                fileName = f.file_name ?? '';
                break;
            }
        }
        if (!targetFileId)
            return null;
        const dlRes = await fetchWithTimeout(`${OPENSUBTITLES_BASE}download`, {
            method: 'POST',
            timeoutMs: 8000,
            headers: {
                'Api-Key': OPENSUBTITLES_API_KEY,
                'User-Agent': OPENSUBTITLES_UA,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify({ file_id: targetFileId }),
        });
        if (!dlRes.ok)
            return null;
        const dlJson = (await dlRes.json());
        const link = dlJson.link?.trim();
        if (!link)
            return null;
        const lower = (fileName || link).toLowerCase();
        const format = lower.includes('.vtt')
            ? 'vtt'
            : lower.includes('.ass') || lower.includes('.ssa')
                ? 'ass'
                : 'srt';
        const result = {
            id: `opensub_${targetFileId}`,
            language: language === 'en' ? 'English (OpenSubtitles)' : `${language.toUpperCase()} (OpenSubtitles)`,
            langCode: language,
            url: link,
            format,
            source: 'OpenSubtitles',
        };
        openSubCache.set(cacheKey, result, 2 * 60 * 60 * 1000);
        return result;
    }
    catch {
        return null;
    }
}
/**
 * Converts SRT or raw subtitle text into valid WebVTT for HTML5/HLS/Shaka playback.
 */
export function convertSubtitleToVtt(rawContent) {
    const cleaned = rawContent.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!cleaned)
        return 'WEBVTT\n\n';
    if (cleaned.startsWith('WEBVTT'))
        return cleaned;
    // Convert SRT timestamp commas -> dots: 00:01:23,456 --> 00:01:25,789
    const lines = cleaned.split('\n');
    const out = ['WEBVTT', ''];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\d+$/.test(line.trim()) && i + 1 < lines.length && lines[i + 1].includes('-->')) {
            // Skip numeric cue index
            continue;
        }
        if (line.includes('-->')) {
            out.push(line.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2').replace(/(\d{2}:\d{2}),(\d{3})/g, '00:$1.$2'));
        }
        else {
            out.push(line);
        }
    }
    return `${out.join('\n')}\n`;
}
const LANGUAGE_MAP = {
    en: 'English',
    eng: 'English',
    hi: 'Hindi',
    hin: 'Hindi',
    es: 'Spanish',
    spa: 'Spanish',
    fr: 'French',
    fra: 'French',
    de: 'German',
    deu: 'German',
    ja: 'Japanese',
    jpn: 'Japanese',
    ko: 'Korean',
    kor: 'Korean',
    zh: 'Chinese',
    zho: 'Chinese',
    ar: 'Arabic',
    ara: 'Arabic',
    pt: 'Portuguese',
    por: 'Portuguese',
    ru: 'Russian',
    rus: 'Russian',
    id: 'Indonesian',
    ind: 'Indonesian',
    ta: 'Tamil',
    tam: 'Tamil',
    te: 'Telugu',
    tel: 'Telugu',
    ml: 'Malayalam',
    mal: 'Malayalam',
    kn: 'Kannada',
    kan: 'Kannada',
    bn: 'Bengali',
    ben: 'Bengali',
    ur: 'Urdu',
    urd: 'Urdu',
    tr: 'Turkish',
    tur: 'Turkish',
    it: 'Italian',
    ita: 'Italian',
    vi: 'Vietnamese',
    vie: 'Vietnamese',
    th: 'Thai',
    tha: 'Thai',
};
export function normalizeLanguageName(langOrCode) {
    const trimmed = langOrCode.trim();
    if (!trimmed)
        return 'Unknown';
    const mapped = LANGUAGE_MAP[trimmed.toLowerCase()];
    return mapped ?? trimmed;
}
export function deduplicateSubtitles(list) {
    const seenUrls = new Set();
    const nameCounts = new Map();
    const result = [];
    for (const sub of list) {
        if (!sub.url || seenUrls.has(sub.url))
            continue;
        seenUrls.add(sub.url);
        const baseName = normalizeLanguageName(sub.language || sub.langCode || 'Unknown');
        const count = (nameCounts.get(baseName) ?? 0) + 1;
        nameCounts.set(baseName, count);
        result.push({
            ...sub,
            language: count > 1 && !baseName.includes('(') ? `${baseName} (${count})` : baseName,
        });
    }
    return result;
}
