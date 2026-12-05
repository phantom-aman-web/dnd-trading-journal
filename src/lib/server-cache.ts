/**
 * DnD — High-Performance In-Memory Server Cache.
 *
 * Caches heavy database query results and financial aggregations across API routes.
 * Includes a micro-cached MT5 version token so parallel API endpoints don't repeat
 * identical `aggregate` database queries within the same burst.
 */

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const memoryStore = new Map<string, CacheEntry<unknown>>();
const mt5VerStore = new Map<string, { version: string; expiresAt: number }>();

if (typeof setInterval !== "undefined") {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of memoryStore.entries()) {
      if (now > entry.expiresAt) {
        memoryStore.delete(key);
      }
    }
    for (const [userId, entry] of mt5VerStore.entries()) {
      if (now > entry.expiresAt) {
        mt5VerStore.delete(userId);
      }
    }
  }, 120_000);
  if (timer.unref) timer.unref();
}

export function getCached<T>(key: string): T | null {
  const entry = memoryStore.get(key) as CacheEntry<T> | undefined;
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryStore.delete(key);
    return null;
  }
  return entry.data;
}

export function setCached<T>(key: string, data: T, ttlMs = 30_000): T {
  memoryStore.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
  return data;
}

export function invalidateCache(prefix: string): void {
  const cleanPrefix = prefix.endsWith("*") ? prefix.slice(0, -1) : prefix;
  for (const key of memoryStore.keys()) {
    if (key.startsWith(cleanPrefix)) {
      memoryStore.delete(key);
    }
  }
  const userScopedMatch = /^(?:accounts|dashboard|trades|analytics|prop-challenges|calendar|me|trade|bootstrap|mt5-ver):([^:]+)/.exec(cleanPrefix);
  if (userScopedMatch?.[1]) {
    mt5VerStore.delete(userScopedMatch[1]);
  }
}

export function bumpUserMt5CacheVersion(userId: string): void {
  mt5VerStore.delete(userId);
  invalidateCache(`bootstrap:${userId}`);
}

/**
 * Returns the latest MT5 upload/update timestamp for a user, micro-cached for
 * 2.5s in memory to collapse parallel route bursts into a single DB lookup.
 */
export async function getUserMt5CacheVersion(dbClient: any, userId: string): Promise<string> {
  const now = Date.now();
  const cached = mt5VerStore.get(userId);
  if (cached && now <= cached.expiresAt) {
    return cached.version;
  }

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
    const version = Number.isFinite(ts) ? String(ts) : "0";
    mt5VerStore.set(userId, { version, expiresAt: now + 2_500 });
    return version;
  } catch {
    return "0";
  }
}
