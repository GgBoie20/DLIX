export interface FetchOptions extends RequestInit {
  timeoutMs?: number;
}

export async function fetchWithTimeout(url: string, options: FetchOptions = {}): Promise<Response> {
  const { timeoutMs = 12000, signal, ...init } = options;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  return fetch(url, {
    ...init,
    signal: combinedSignal,
  });
}

export async function fetchText(
  url: string,
  options: FetchOptions = {},
): Promise<{ ok: boolean; status: number; text: string; finalUrl: string; headers: Headers }> {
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

export async function fetchJson<T = unknown>(
  url: string,
  options: FetchOptions = {},
): Promise<{ ok: boolean; status: number; data: T | null; raw: string; headers: Headers }> {
  const res = await fetchWithTimeout(url, options);
  const raw = await res.text();
  if (!raw) {
    return { ok: res.ok, status: res.status, data: null, raw: '', headers: res.headers };
  }
  try {
    const data = JSON.parse(raw) as T;
    return { ok: res.ok, status: res.status, data, raw, headers: res.headers };
  } catch {
    return { ok: false, status: res.status, data: null, raw, headers: res.headers };
  }
}

export function cleanString(val: unknown): string {
  if (val === null || val === undefined) return '';
  const s = String(val).trim();
  if (s === 'null' || s === 'undefined') return '';
  return s;
}

export function md5Hex(input: string | Buffer): string {
  const crypto = requireMaybeCrypto();
  return crypto.createHash('md5').update(input).digest('hex');
}

import crypto from 'node:crypto';

function requireMaybeCrypto() {
  return crypto;
}
