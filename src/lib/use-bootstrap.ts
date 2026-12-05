"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth, type AuthUser } from "@/lib/auth-store";
import { QUERY_KEYS, QUERY_POLICIES } from "@/lib/query-policies";

export const SPLASH_DISPLAY_THRESHOLD_MS = 80;
export const SPLASH_MIN_DURATION_MS = 280;
export const SPLASH_EXIT_FADE_MS = 180;

export interface BootstrapControllerState {
  phase: "unauthenticated" | "checking" | "loading" | "ready" | "error";
  showSplash: boolean;
  exitingSplash: boolean;
  error: string | null;
  retry: () => void;
  bootstrapData: any | null;
}

/**
 * Pure helper evaluating whether an authenticated startup splash should render
 * (used by tests to enforce auth boundary and zero splash on fast warm starts).
 */
export function evaluateSplashVisibility(params: {
  isAuthenticated: boolean;
  isSigningOut: boolean;
  hasCompletedInitialBoot: boolean;
  isLoadingBootstrap: boolean;
  elapsedSinceBootStartMs: number;
  splashWasRevealed: boolean;
  elapsedSinceSplashShownMs: number;
}): { shouldShow: boolean; shouldBeginExit: boolean } {
  if (!params.isAuthenticated || params.isSigningOut) {
    return { shouldShow: false, shouldBeginExit: false };
  }
  if (params.hasCompletedInitialBoot) {
    return { shouldShow: false, shouldBeginExit: false };
  }
  if (params.isLoadingBootstrap) {
    const show =
      params.splashWasRevealed || params.elapsedSinceBootStartMs >= SPLASH_DISPLAY_THRESHOLD_MS;
    return { shouldShow: show, shouldBeginExit: false };
  }
  // Bootstrap finished
  if (!params.splashWasRevealed) {
    return { shouldShow: false, shouldBeginExit: false };
  }
  const canExit = params.elapsedSinceSplashShownMs >= SPLASH_MIN_DURATION_MS;
  return { shouldShow: true, shouldBeginExit: canExit };
}

/**
 * Consolidates Tier 0 (user/settings/accounts/ops) + Tier 1 (dashboard + recent trades)
 * into a single authenticated `/api/bootstrap` fetch on first load, seeding React Query caches
 * cleanly so child views render without request waterfalls.
 */
export function useAppBootstrap(options: {
  user: AuthUser | null;
  authChecked: boolean;
  isSigningOut: boolean;
  view: string;
  selectedAccountId: string;
  preset?: string;
}): BootstrapControllerState {
  const { user, authChecked, isSigningOut, view, selectedAccountId, preset = "thisMonth" } = options;
  const qc = useQueryClient();

  const [bootstrapData, setBootstrapData] = useState<any | null>(null);
  const [phase, setPhase] = useState<BootstrapControllerState["phase"]>("checking");
  const [error, setError] = useState<string | null>(null);
  const [showSplash, setShowSplash] = useState(false);
  const [exitingSplash, setExitingSplash] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const bootedUserRef = useRef<string | null>(null);
  const splashShownAtRef = useRef<number | null>(null);
  const thresholdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const retry = useCallback(() => {
    bootedUserRef.current = null;
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    return () => {
      if (thresholdTimerRef.current) clearTimeout(thresholdTimerRef.current);
      if (finishTimerRef.current) clearTimeout(finishTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (isSigningOut || (!user && authChecked)) {
      bootedUserRef.current = null;
      splashShownAtRef.current = null;
      if (thresholdTimerRef.current) clearTimeout(thresholdTimerRef.current);
      if (finishTimerRef.current) clearTimeout(finishTimerRef.current);
      setBootstrapData(null);
      setShowSplash(false);
      setExitingSplash(false);
      setError(null);
      setPhase("unauthenticated");
      return;
    }

    if (!user) {
      setPhase("checking");
      return;
    }

    // Already completed initial boot for this authenticated user session — never flash splash on navigation
    if (bootedUserRef.current === user.id && phase === "ready") {
      return;
    }

    let cancelled = false;
    const includeDashboard = view === "dashboard" || view === "landing" || view === "signin" || view === "signup";
    const existingDash = qc.getQueryData(QUERY_KEYS.dashboard(preset, selectedAccountId || undefined));
    const existingAccs = qc.getQueryData(QUERY_KEYS.accounts(user.id));
    const isAlreadyWarm = Boolean(existingAccs && (!includeDashboard || existingDash));

    if (isAlreadyWarm) {
      bootedUserRef.current = user.id;
      setShowSplash(false);
      setExitingSplash(false);
      setPhase("ready");
      return;
    }

    setPhase("loading");
    setError(null);

    // Wait 80ms before displaying the splash so very fast warm starts transition silently without flashing
    if (thresholdTimerRef.current) clearTimeout(thresholdTimerRef.current);
    thresholdTimerRef.current = setTimeout(() => {
      if (cancelled) return;
      splashShownAtRef.current = Date.now();
      setShowSplash(true);
      setExitingSplash(false);
    }, SPLASH_DISPLAY_THRESHOLD_MS);

    const qs = new URLSearchParams({ preset });
    if (selectedAccountId) qs.set("accountId", selectedAccountId);
    if (!includeDashboard) qs.set("includeDashboard", "0");

    fetch(`/api/bootstrap?${qs.toString()}`, { cache: "no-store", credentials: "include" })
      .then(async (res) => {
        if (!res.ok) {
          if (res.status === 401) {
            useAuth.setState({ user: null, loading: false, authChecked: true });
            return null;
          }
          const d = await res.json().catch(() => null);
          throw new Error(d?.error || `Startup error (${res.status})`);
        }
        return res.json();
      })
      .then((data) => {
        if (cancelled || !data) return;
        if (thresholdTimerRef.current) {
          clearTimeout(thresholdTimerRef.current);
          thresholdTimerRef.current = null;
        }

        const acctId = selectedAccountId || undefined;
        // Seed Tier 0 + Tier 1 React Query caches deterministically
        if (data.settings) {
          qc.setQueryData(QUERY_KEYS.settings(), data.settings);
        }
        if (data.accounts) {
          qc.setQueryData(QUERY_KEYS.accounts(user.id), data.accounts);
        }
        if (data.me) {
          qc.setQueryData(QUERY_KEYS.me(user.id), data.me);
          if (Array.isArray(data.me.instruments)) {
            qc.setQueryData(["instruments"], data.me.instruments);
          }
          if (Array.isArray(data.me.strategies)) {
            qc.setQueryData(["strategies"], data.me.strategies);
            qc.setQueryData(["strategies", user.id], data.me.strategies);
          }
        }
        if (data.operations) {
          qc.setQueryData(QUERY_KEYS.backgroundOps(user.id), data.operations);
        }
        if (data.integrations?.mt5ConnectionsCount != null) {
          qc.setQueryData(["mt5-connections-count", user.id], data.integrations.mt5ConnectionsCount);
        }
        if (data.dashboard) {
          qc.setQueryData(QUERY_KEYS.dashboard(data.dashboard.preset || preset, acctId), data.dashboard);
        }
        if (data.recentTrades) {
          qc.setQueryData(QUERY_KEYS.dashboardRecentTrades(acctId), data.recentTrades);
        }

        // Apply default query options for seeded policies cleanly
        qc.setQueryDefaults(["settings"], { staleTime: QUERY_POLICIES.PREFERENCES.staleTime });
        qc.setQueryDefaults(["accounts"], { staleTime: QUERY_POLICIES.ACCOUNTS.staleTime });

        setBootstrapData(data);
        bootedUserRef.current = user.id;

        const finishTransition = () => {
          if (cancelled) return;
          setPhase("ready");
          if (splashShownAtRef.current !== null) {
            setExitingSplash(true);
            finishTimerRef.current = setTimeout(() => {
              if (cancelled) return;
              setShowSplash(false);
              setExitingSplash(false);
              splashShownAtRef.current = null;
            }, SPLASH_EXIT_FADE_MS);
          } else {
            setShowSplash(false);
            setExitingSplash(false);
          }
        };

        if (splashShownAtRef.current !== null) {
          const shownElapsed = Date.now() - splashShownAtRef.current;
          const remaining = Math.max(0, SPLASH_MIN_DURATION_MS - shownElapsed);
          if (remaining > 0) {
            finishTimerRef.current = setTimeout(finishTransition, remaining);
            return;
          }
        }
        finishTransition();
      })
      .catch((err: any) => {
        if (cancelled) return;
        if (thresholdTimerRef.current) clearTimeout(thresholdTimerRef.current);
        setError(err?.message || "Unable to load your workspace. Please try again.");
        setShowSplash(true);
        setExitingSplash(false);
        setPhase("error");
      });

    return () => {
      cancelled = true;
    };
    // Only run on user/attempt change — never on tab/view changes
  }, [user?.id, authChecked, isSigningOut, attempt]);

  return {
    phase,
    showSplash,
    exitingSplash,
    error,
    retry,
    bootstrapData,
  };
}
