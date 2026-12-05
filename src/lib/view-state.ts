"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ViewKey } from "./nav-store";

export type NavParamMap = Record<string, string>;

const VIEW_STATE_PREFIX = "ap:vs:";
const SCROLL_STATE_PREFIX = "ap:scr:";

let currentUserScope = "anon";

export function getViewUserScope(userId?: string | null): string {
  return userId && userId.trim() ? `u_${userId.trim()}` : "anon";
}

export function getActiveViewUserScope(): string {
  return currentUserScope;
}

export function setActiveViewUserScope(userId?: string | null): { changed: boolean; scope: string } {
  const next = getViewUserScope(userId);
  const changed = next !== currentUserScope;
  currentUserScope = next;
  return { changed, scope: next };
}

const VALID_VIEWS = new Set<string>([
  "landing",
  "signin",
  "signup",
  "dashboard",
  "tradesLog",
  "tradeDetail",
  "tradeNew",
  "calendar",
  "analytics",
  "setups",
  "accounts",
  "noTrades",
  "archived",
  "propChallenges",
  "riskCalculator",
  "tradingTodo",
  "settings",
  "backup",
  "terms",
  "privacy",
  "cookies",
]);

const URL_ALLOWED_PARAM_KEYS = [
  "id",
  "challengeId",
  "strategyId",
  "accountId",
  "tab",
  "mt5Section",
  "date",
  "symbol",
  "strategy",
  "direction",
  "outcome",
  "search",
  "page",
  "viewMode",
  "entryMode",
  "step",
] as const;

/**
 * Pure serializer: encodes active view, selected account, and safe navigation params
 * into a clean query string (no sensitive tokens or transient modals).
 */
export function buildNavUrlSearch(
  view: string,
  params: Record<string, string | number | undefined | null> = {},
  selectedAccountId = "",
): string {
  if (!view || view === "landing") return "";
  const sp = new URLSearchParams();
  sp.set("v", view);
  if (selectedAccountId && selectedAccountId.trim()) {
    sp.set("acct", selectedAccountId.trim());
  }
  for (const key of URL_ALLOWED_PARAM_KEYS) {
    const raw = params[key];
    if (raw === undefined || raw === null) continue;
    const str = String(raw).trim();
    if (!str) continue;
    sp.set(key, str);
  }
  const encoded = sp.toString();
  return encoded ? `?${encoded}` : "";
}

/**
 * Pure parser: restores `{ view, params, selectedAccountId }` from a URL query string.
 */
export function parseNavUrlSearch(search: string): {
  view: ViewKey | null;
  params: NavParamMap;
  selectedAccountId: string;
} {
  const sp = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const rawView = sp.get("v");
  const view = rawView && VALID_VIEWS.has(rawView) ? (rawView as ViewKey) : null;
  const selectedAccountId = (sp.get("acct") || "").trim();
  const params: NavParamMap = {};
  for (const key of URL_ALLOWED_PARAM_KEYS) {
    const val = sp.get(key);
    if (val !== null && val.trim() !== "") {
      params[key] = val.trim();
    }
  }
  if (selectedAccountId && !params.accountId) {
    params.accountId = selectedAccountId;
  }
  return { view, params, selectedAccountId };
}

/**
 * Composite route/sub-view scroll key so dashboard, filtered logs, challenge tabs,
 * trade detail views, and settings tabs maintain independent scroll offsets.
 */
export function buildScrollRouteKey(
  view: string,
  params: Record<string, string | undefined | null> = {},
  selectedAccountId = "",
): string {
  const parts = [`v=${view || "dashboard"}`];
  const entityId = params.id || params.challengeId || params.strategyId || "";
  if (entityId) parts.push(`e=${entityId}`);
  const tab = params.tab || params.mt5Section || "";
  if (tab) parts.push(`t=${tab}`);
  const acct = selectedAccountId || params.accountId || "all";
  parts.push(`a=${acct}`);
  return parts.join("|");
}

function getScopedStorageKey(prefix: string, scope: string, key: string): string {
  return `${prefix}${scope}:${key}`;
}

export function readScopedSessionValue<T>(key: string, scope = currentUserScope): T | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(getScopedStorageKey(VIEW_STATE_PREFIX, scope, key));
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeScopedSessionValue<T>(key: string, value: T, scope = currentUserScope): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      getScopedStorageKey(VIEW_STATE_PREFIX, scope, key),
      JSON.stringify(value),
    );
  } catch {
    /* ignore storage quota errors */
  }
}

export function readScopedScrollPosition(scrollKey: string, scope = currentUserScope): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(getScopedStorageKey(SCROLL_STATE_PREFIX, scope, scrollKey));
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

export function writeScopedScrollPosition(scrollKey: string, top: number, scope = currentUserScope): void {
  if (typeof window === "undefined") return;
  try {
    const clamped = Math.max(0, Math.round(top));
    window.sessionStorage.setItem(
      getScopedStorageKey(SCROLL_STATE_PREFIX, scope, scrollKey),
      String(clamped),
    );
  } catch {
    /* ignore */
  }
}

export function clearScopedSessionState(scope?: string): void {
  if (typeof window === "undefined") return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (!k) continue;
      if (scope) {
        if (
          k.startsWith(`${VIEW_STATE_PREFIX}${scope}:`) ||
          k.startsWith(`${SCROLL_STATE_PREFIX}${scope}:`)
        ) {
          toRemove.push(k);
        }
      } else if (k.startsWith(VIEW_STATE_PREFIX) || k.startsWith(SCROLL_STATE_PREFIX)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      window.sessionStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

/**
 * React hook for persisting non-transient view state (active tab, filters, sorting,
 * pagination, expanded panels) per view/entity in user-scoped sessionStorage.
 * Hydration-safe: initial render uses `defaultValue` (or `overrideValue` from URL),
 * then hydrates from sessionStorage after mount.
 */
export function usePersistedViewState<T>(
  stateKey: string,
  defaultValue: T | (() => T),
  options?: {
    scope?: string;
    overrideValue?: T;
    enabled?: boolean;
  },
): [T, (next: T | ((prev: T) => T)) => void] {
  const scope = options?.scope || currentUserScope;
  const enabled = options?.enabled !== false;
  const resolvedDefault = useCallback(
    () => (typeof defaultValue === "function" ? (defaultValue as () => T)() : defaultValue),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [value, setValue] = useState<T>(() =>
    options?.overrideValue !== undefined ? options.overrideValue : resolvedDefault(),
  );
  const hydratedKeyRef = useRef<string | null>(null);
  const lastOverrideRef = useRef<{ key: string; sig: string } | null>(null);
  const latestOverrideValueRef = useRef<T | undefined>(options?.overrideValue);
  latestOverrideValueRef.current = options?.overrideValue;
  const fullStorageKey = `${scope}:${stateKey}`;

  const hasOverride = options?.overrideValue !== undefined;
  let overrideSig: string | undefined;
  if (hasOverride) {
    try {
      overrideSig = JSON.stringify(options.overrideValue);
    } catch {
      overrideSig = String(options.overrideValue);
    }
  }

  useEffect(() => {
    if (!enabled) {
      hydratedKeyRef.current = fullStorageKey;
      return;
    }
    if (hasOverride && overrideSig !== undefined) {
      const prevApplied = lastOverrideRef.current;
      if (prevApplied && prevApplied.key === fullStorageKey && prevApplied.sig === overrideSig) {
        return;
      }
      lastOverrideRef.current = { key: fullStorageKey, sig: overrideSig };
      const nextVal = latestOverrideValueRef.current as T;
      setValue((prev) => {
        try {
          if (Object.is(prev, nextVal) || JSON.stringify(prev) === overrideSig) return prev;
        } catch {
          if (Object.is(prev, nextVal)) return prev;
        }
        return nextVal;
      });
      writeScopedSessionValue(stateKey, nextVal, scope);
      hydratedKeyRef.current = fullStorageKey;
      return;
    }
    lastOverrideRef.current = null;
    const stored = readScopedSessionValue<T>(stateKey, scope);
    if (stored !== null) {
      setValue((prev) => {
        try {
          if (Object.is(prev, stored) || JSON.stringify(prev) === JSON.stringify(stored)) return prev;
        } catch {
          if (Object.is(prev, stored)) return prev;
        }
        return stored;
      });
    }
    hydratedKeyRef.current = fullStorageKey;
  }, [fullStorageKey, stateKey, scope, enabled, hasOverride, overrideSig]);

  const setPersisted = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const computed = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        if (enabled) {
          writeScopedSessionValue(stateKey, computed, scope);
        }
        return computed;
      });
    },
    [enabled, stateKey, scope],
  );

  return [value, setPersisted];
}

/**
 * Restores and persists scroll position for inner scrollable containers (e.g. tables,
 * sub-lists, sidebars) keyed per route/entity/container and waits for async content growth.
 */
export function useContainerScrollPersistence(
  ref: RefObject<HTMLElement | null>,
  containerKey: string,
  contentReady = true,
): void {
  const userInteractedRef = useRef(false);
  const restoredForKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    userInteractedRef.current = false;

    const markUserInput = () => {
      userInteractedRef.current = true;
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (restoredForKeyRef.current === containerKey) {
          writeScopedScrollPosition(`inner:${containerKey}`, el.scrollTop);
        }
      }, 120);
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", markUserInput, { passive: true });
    el.addEventListener("touchmove", markUserInput, { passive: true });

    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", markUserInput);
      el.removeEventListener("touchmove", markUserInput);
      if (timer) clearTimeout(timer);
      if (restoredForKeyRef.current === containerKey) {
        writeScopedScrollPosition(`inner:${containerKey}`, el.scrollTop);
      }
    };
  }, [ref, containerKey]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !contentReady) return;
    const saved = readScopedScrollPosition(`inner:${containerKey}`);
    if (saved === null || saved === 0) {
      el.scrollTop = 0;
      restoredForKeyRef.current = containerKey;
      return;
    }

    let cancelled = false;
    const tryRestore = () => {
      if (cancelled || userInteractedRef.current) return;
      el.scrollTop = saved;
    };

    requestAnimationFrame(() => {
      tryRestore();
      restoredForKeyRef.current = containerKey;
    });
    const t1 = setTimeout(tryRestore, 120);
    const t2 = setTimeout(tryRestore, 400);
    return () => {
      cancelled = true;
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [ref, containerKey, contentReady]);
}
