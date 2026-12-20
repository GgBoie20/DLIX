const WIDTH_BUCKETS = [120, 180, 240, 360, 540, 720, 1080];
/**
 * Optimizes poster/backdrop URLs using MovieBox OSS edge bucketing or TMDB CDN sizes.
 */
export function getOptimalImageUrl(originalUrl, targetWidthPx = 360) {
    if (!originalUrl)
        return '';
    const trimmed = originalUrl.trim();
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined')
        return '';
    const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    // MovieBox Edge CDN (Alibaba Cloud OSS on aoneroom.com / pbcdn.aoneroom.com)
    if (normalized.includes('pbcdn.aoneroom.com') || normalized.includes('aoneroom.com')) {
        const cleanUrl = normalized.replace(/[?&]x-oss-process=image[^&]*/g, '');
        const bucketWidth = WIDTH_BUCKETS.find((w) => w >= targetWidthPx) ?? 1080;
        const separator = cleanUrl.includes('?') ? '&' : '?';
        return `${cleanUrl}${separator}x-oss-process=image/resize,w_${bucketWidth}/quality,q_90/format,webp`;
    }
    // TMDB CDN Optimization
    if (normalized.includes('image.tmdb.org') || normalized.includes('themoviedb.org/t/p/')) {
        let tmdbSize = 'original';
        if (targetWidthPx <= 185)
            tmdbSize = 'w185';
        else if (targetWidthPx <= 342)
            tmdbSize = 'w342';
        else if (targetWidthPx <= 500)
            tmdbSize = 'w500';
        else if (targetWidthPx <= 780)
            tmdbSize = 'w780';
        else if (targetWidthPx <= 1280)
            tmdbSize = 'w1280';
        return normalized
            .replace(/https?:\/\/(www\.)?themoviedb\.org\/t\/p\//g, 'https://image.tmdb.org/t/p/')
            .replace(/\/t\/p\/(w\d+|original)\//g, `/t/p/${tmdbSize}/`);
    }
    return normalized;
}
export function safeHexColor(hex, fallback = '#141622') {
    if (!hex)
        return fallback;
    const cleaned = hex.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(cleaned) || /^[0-9a-fA-F]{3}$/.test(cleaned)) {
        return `#${cleaned}`;
    }
    return fallback;
}
