export async function fetchWithTimeout(url, options = {}) {
    const { timeoutMs = 12000, signal, ...init } = options;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    return fetch(url, {
        ...init,
        signal: combinedSignal,
    });
}
export async function fetchText(url, options = {}) {
    const res = await fetchWithTimeout(url, options);
    const text = await res.text();
    return {
        ok: res.ok,
        status: res.status,
        text,
        finalUrl: res.url || url,
        headers: res.headers,
    };
}
export async function fetchJson(url, options = {}) {
    const res = await fetchWithTimeout(url, options);
    const raw = await res.text();
    if (!raw) {
        return { ok: res.ok, status: res.status, data: null, raw: '', headers: res.headers };
    }
    try {
        const data = JSON.parse(raw);
        return { ok: res.ok, status: res.status, data, raw, headers: res.headers };
    }
    catch {
        return { ok: false, status: res.status, data: null, raw, headers: res.headers };
    }
}
export function cleanString(val) {
    if (val === null || val === undefined)
        return '';
    const s = String(val).trim();
    if (s === 'null' || s === 'undefined')
        return '';
    return s;
}
export function md5Hex(input) {
    const crypto = requireMaybeCrypto();
    return crypto.createHash('md5').update(input).digest('hex');
}
import crypto from 'node:crypto';
function requireMaybeCrypto() {
    return crypto;
}
