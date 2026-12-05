/**
 * AlphaPips — Tiered React Query Freshness & Cache Key Policies
 *
 * Replaces a single global staleTime with domain-appropriate policies:
 *   - Live MT5 telemetry stays sub-5s fresh when active.
 *   - Dashboard metrics & Prop Challenge calculations refresh cleanly and stay invalidated on mutations.
 *   - Reference catalogs & user preferences cache longer without redundant refetches on window focus.
 */

export const QUERY_POLICIES = {
  /** Live MT5 broker telemetry, positions, and pending orders (polled when connections exist). */
  MT5_LIVE: {
    staleTime: 4_000,
    gcTime: 10 * 60_000,
    refetchOnWindowFocus: false,
  },
  /** Server-durable long-running operations feed. */
  BACKGROUND_OPS: {
    staleTime: 3_000,
    gcTime: 10 * 60_000,
    refetchOnWindowFocus: true,
  },
  /** Dashboard financial KPIs and equity curves. */
  DASHBOARD_METRICS: {
    staleTime: 25_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  },
  /** Prop Challenge authoritative evaluation metrics. */
  PROP_CHALLENGES: {
    staleTime: 20_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  },
  /** Paginated Trades Log and recent trades tables. */
  TRADES_LIST: {
    staleTime: 30_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  },
  /** Individual trade detail records with signed media & executions. */
  TRADES_DETAIL: {
    staleTime: 30_000,
    gcTime: 20 * 60_000,
    refetchOnWindowFocus: false,
  },
  /** Trading accounts & portfolio summaries. */
  ACCOUNTS: {
    staleTime: 30_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  },
  /** Analytics aggregations. */
  ANALYTICS: {
    staleTime: 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  },
  /** Calendar P&L & economic calendar views. */
  CALENDAR: {
    staleTime: 45_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  },
  /** To-Do tasks list & reminders. */
  TASKS: {
    staleTime: 30_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  },
  /** User settings, preferences, strategies, instruments, tags. */
  PREFERENCES: {
    staleTime: 5 * 60_000,
    gcTime: 60 * 60_000,
    refetchOnWindowFocus: false,
  },
  REFERENCE_CATALOG: {
    staleTime: 5 * 60_000,
    gcTime: 60 * 60_000,
    refetchOnWindowFocus: false,
  },
} as const;

/** Canonical shared query keys across views, TopBar, and startup bootstrap. */
export const QUERY_KEYS = {
  bootstrap: (userId?: string | null) => ["app-bootstrap", userId ?? "anon"] as const,
  accounts: (userId?: string | null) => ["accounts", userId ?? undefined] as const,
  settings: () => ["settings"] as const,
  me: (userId?: string | null) => (userId ? (["me", userId] as const) : (["me"] as const)),
  dashboard: (preset: string, accountId?: string) => ["dashboard", preset, accountId] as const,
  dashboardRecentTrades: (accountId?: string) => ["dashboard-recent-trades", accountId] as const,
  backgroundOps: (userId?: string | null) => ["background-operations", userId ?? "anon"] as const,
} as const;
