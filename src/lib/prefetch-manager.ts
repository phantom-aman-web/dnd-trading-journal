"use client";

import type { QueryClient } from "@tanstack/react-query";
import type { ViewKey } from "@/lib/nav-store";
import { QUERY_KEYS, QUERY_POLICIES } from "@/lib/query-policies";

const inFlightPrefetches = new Set<string>();
const lastPrefetchedAt = new Map<string, number>();

async function safePrefetch(
  qc: QueryClient,
  keySig: string,
  queryKey: readonly unknown[],
  url: string,
  staleTime: number,
  selector?: (raw: any) => any,
): Promise<void> {
  if (typeof window === "undefined") return;
  if (inFlightPrefetches.has(keySig)) return;
  const prevAt = lastPrefetchedAt.get(keySig) ?? 0;
  if (Date.now() - prevAt < staleTime) return;
  const existingState = qc.getQueryState([...queryKey]);
  if (existingState?.dataUpdatedAt && Date.now() - existingState.dataUpdatedAt < staleTime) {
    return;
  }

  inFlightPrefetches.add(keySig);
  try {
    await qc.prefetchQuery({
      queryKey: [...queryKey],
      staleTime,
      queryFn: async () => {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`Prefetch failed (${res.status})`);
        const json = await res.json();
        return selector ? selector(json) : json;
      },
    });
    lastPrefetchedAt.set(keySig, Date.now());
  } catch {
    // Silent failure — prefetching is strictly best-effort
  } finally {
    inFlightPrefetches.delete(keySig);
  }
}

/**
 * Tier 2: Gently warm high-value compact destinations in the background once
 * the initial Dashboard is interactive. Strictly bounded (never full trade history).
 */
export function scheduleTier2BackgroundPrefetch(
  qc: QueryClient,
  opts: { userId: string; accountId?: string },
): () => void {
  if (typeof window === "undefined") return () => {};
  const { userId, accountId } = opts;

  const runWarm = () => {
    const accountFilter = accountId || "all";
    const acctParam = accountId ? `&accountId=${encodeURIComponent(accountId)}` : "";

    // Page 1 compact page of Trades Log (matches default TradesLogView key)
    void safePrefetch(
      qc,
      `t2:tradesLog:${accountFilter}`,
      ["trades-log", 1, 10, "", accountFilter, "all", "all", "all", "entryTime", "desc"],
      `/api/trades?page=1&limit=10&sortBy=entryTime&sortDir=desc${acctParam}`,
      QUERY_POLICIES.TRADES_LIST.staleTime,
    );

    // Compact Trading To-Do lists — fetch /api/tasks ONCE and populate both query keys
    const allTasksKey = ["trading-tasks-all-lists"] as const;
    const defaultTasksKey = ["trading-tasks", "all", "all", "all", "", false] as const;
    const staleMs = QUERY_POLICIES.TASKS.staleTime;
    const needsAll =
      !(qc.getQueryState([...allTasksKey])?.dataUpdatedAt &&
        Date.now() - (qc.getQueryState([...allTasksKey])?.dataUpdatedAt ?? 0) < staleMs);
    const needsDefault =
      !(qc.getQueryState([...defaultTasksKey])?.dataUpdatedAt &&
        Date.now() - (qc.getQueryState([...defaultTasksKey])?.dataUpdatedAt ?? 0) < staleMs);

    if ((needsAll || needsDefault) && !inFlightPrefetches.has(`t2:tasksShared:${userId}`)) {
      inFlightPrefetches.add(`t2:tasksShared:${userId}`);
      void fetch("/api/tasks", { cache: "no-store" })
        .then(async (res) => {
          if (!res.ok) return;
          const json = await res.json();
          const items = json?.items ?? [];
          if (needsAll) qc.setQueryData([...allTasksKey], items);
          if (needsDefault) qc.setQueryData([...defaultTasksKey], items);
          lastPrefetchedAt.set(`t2:tasksShared:${userId}`, Date.now());
        })
        .catch(() => {})
        .finally(() => {
          inFlightPrefetches.delete(`t2:tasksShared:${userId}`);
        });
    }
  };

  if ("requestIdleCallback" in window) {
    const id = (window as any).requestIdleCallback(runWarm, { timeout: 1400 });
    return () => (window as any).cancelIdleCallback(id);
  }
  const t = setTimeout(runWarm, 400);
  return () => clearTimeout(t);
}

/**
 * Tier 3: Intent-based prefetch when user hovers or focuses a navigation link.
 */
export function prefetchForViewIntent(
  qc: QueryClient,
  view: ViewKey,
  opts: { userId?: string | null; accountId?: string },
): void {
  const userId = opts.userId || undefined;
  const accountId = opts.accountId || undefined;
  const accountFilter = accountId || "all";
  const acctQs = accountId ? `accountId=${encodeURIComponent(accountId)}` : "";

  switch (view) {
    case "tradesLog":
      void safePrefetch(
        qc,
        `intent:tradesLog:${accountFilter}`,
        ["trades-log", 1, 10, "", accountFilter, "all", "all", "all", "entryTime", "desc"],
        `/api/trades?page=1&limit=10&sortBy=entryTime&sortDir=desc${acctQs ? `&${acctQs}` : ""}`,
        QUERY_POLICIES.TRADES_LIST.staleTime,
      );
      break;
    case "propChallenges":
      void safePrefetch(
        qc,
        `intent:propChallenges:${accountId || ""}`,
        ["prop-challenges", accountId || ""],
        `/api/prop-challenges${acctQs ? `?${acctQs}` : ""}`,
        QUERY_POLICIES.PROP_CHALLENGES.staleTime,
      );
      break;
    case "analytics":
      void safePrefetch(
        qc,
        `intent:analytics:${accountFilter}`,
        [
          "analytics",
          "overall",
          {
            accountId: accountFilter,
            from: undefined,
            to: undefined,
            instrumentId: undefined,
            strategyId: undefined,
            direction: undefined,
          },
        ],
        `/api/analytics?dimension=overall${acctQs ? `&${acctQs}` : ""}`,
        QUERY_POLICIES.ANALYTICS.staleTime,
      );
      break;
    case "tradingTodo":
      void safePrefetch(
        qc,
        `intent:tasks:${userId || "anon"}`,
        ["trading-tasks", "all", "all", "all", "", false],
        "/api/tasks",
        QUERY_POLICIES.TASKS.staleTime,
        (json) => json?.items ?? [],
      );
      break;
    case "accounts":
      if (userId) {
        void safePrefetch(
          qc,
          `intent:accounts:${userId}`,
          QUERY_KEYS.accounts(userId),
          "/api/accounts",
          QUERY_POLICIES.ACCOUNTS.staleTime,
        );
      }
      break;
    case "setups":
      void safePrefetch(
        qc,
        `intent:setups:${userId || "anon"}`,
        ["strategies"],
        "/api/strategies",
        QUERY_POLICIES.REFERENCE_CATALOG.staleTime,
        (json) => json?.items ?? [],
      );
      break;
    case "calendar": {
      const now = new Date();
      const y = now.getFullYear();
      const m = now.getMonth() + 1;
      void safePrefetch(
        qc,
        `intent:calendar:${y}:${m}:${accountId || "all"}`,
        ["calendar", y, m, accountId],
        `/api/calendar?year=${y}&month=${m}${acctQs ? `&${acctQs}` : ""}`,
        QUERY_POLICIES.CALENDAR.staleTime,
      );
      break;
    }
    case "settings":
      void safePrefetch(
        qc,
        `intent:settings:${userId || "anon"}`,
        QUERY_KEYS.settings(),
        "/api/settings",
        QUERY_POLICIES.PREFERENCES.staleTime,
      );
      break;
    default:
      break;
  }
}

/** Create a small debounced hover/focus prefetcher for navigation buttons. */
export function createIntentPrefetchTrigger(delayMs = 90) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    schedule(fn: () => void) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(fn, delayMs);
    },
    cancel() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
