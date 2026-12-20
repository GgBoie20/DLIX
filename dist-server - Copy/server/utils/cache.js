/**
 * Bounded LRU cache with per-entry TTL to prevent unbounded memory leaks.
 */
export class TtlLruCache {
    maxEntries;
    store = new Map();
    constructor(maxEntries = 500) {
        this.maxEntries = maxEntries;
    }
    get(key) {
        const entry = this.store.get(key);
        if (!entry)
            return undefined;
        if (Date.now() > entry.expiresAt) {
            this.store.delete(key);
            return undefined;
        }
        // Refresh recency
        this.store.delete(key);
        this.store.set(key, entry);
        return entry.value;
    }
    set(key, value, ttlMs) {
        if (this.store.has(key)) {
            this.store.delete(key);
        }
        else if (this.store.size >= this.maxEntries) {
            const oldestKey = this.store.keys().next().value;
            if (oldestKey !== undefined) {
                this.store.delete(oldestKey);
            }
        }
        this.store.set(key, {
            value,
            expiresAt: Date.now() + ttlMs,
        });
    }
    delete(key) {
        this.store.delete(key);
    }
    deleteByPrefix(prefix) {
        for (const key of this.store.keys()) {
            if (key.startsWith(prefix)) {
                this.store.delete(key);
            }
        }
    }
    clear() {
        this.store.clear();
    }
    get size() {
        return this.store.size;
    }
}
const inFlightMap = new Map();
/**
 * Coalesces concurrent identical requests onto a single in-flight Promise.
 */
export async function dedupeInFlight(key, factory) {
    const existing = inFlightMap.get(key);
    if (existing) {
        return existing;
    }
    const promise = factory().finally(() => {
        inFlightMap.delete(key);
    });
    inFlightMap.set(key, promise);
    return promise;
}
