/**
 * DnD — High-Performance In-Memory Server Cache.
 *
 * Caches heavy database query results and financial aggregations across API routes.
 * Drastically cuts latency over remote database connections (e.g. Supabase across regions).
 */

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const memoryStore = new Map<string, CacheEntry<unknown>>();

// Cleanup stale entries periodically (every 2 minutes)
if (typeof setInterval !== "undefined") {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of memoryStore.entries()) {
      if (now > entry.expiresAt) {
        memoryStore.delete(key);
      }
    }
  }, 120_000);
  if (timer.unref) timer.unref();
}

/**
 * Get cached item if present and fresh.
 */
export function getCached<T>(key: string): T | null {
  const entry = memoryStore.get(key) as CacheEntry<T> | undefined;
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryStore.delete(key);
    return null;
  }
  return entry.data;
}

/**
 * Store item in cache with TTL.
 */
export function setCached<T>(key: string, data: T, ttlMs = 30_000): T {
  memoryStore.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
  return data;
}

/**
 * Invalidate all cache keys matching a prefix or specific key.
 * Typically called on mutations (e.g. `invalidateUserCache(userId)`).
 */
export function invalidateCache(prefix: string): void {
  const cleanPrefix = prefix.endsWith("*") ? prefix.slice(0, -1) : prefix;
  for (const key of memoryStore.keys()) {
    if (key.startsWith(cleanPrefix)) {
      memoryStore.delete(key);
    }
  }
}

/**
 * Returns the latest MT5 upload/update timestamp for a user so cached route
 * keys automatically bust across serverless/multi-process deployments when an
 * external MT5 connector ingests new batches on another instance.
 */
export async function getUserMt5CacheVersion(dbClient: any, userId: string): Promise<string> {
  try {
    const agg = await dbClient?.mt5TerminalConnection?.aggregate?.({
      where: { userId, identityStatus: { not: "revoked" } },
      _max: { updatedAt: true, lastSuccessfulUploadAt: true },
    });
    const ts = agg?._max?.lastSuccessfulUploadAt
      ? new Date(agg._max.lastSuccessfulUploadAt).getTime()
      : agg?._max?.updatedAt
        ? new Date(agg._max.updatedAt).getTime()
        : 0;
    return Number.isFinite(ts) ? String(ts) : "0";
  } catch {
    return "0";
  }
}

