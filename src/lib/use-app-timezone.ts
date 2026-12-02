"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  formatTimezoneDisplayLabel,
  resolveAppTimezone,
} from "@/lib/trading-session";

export interface AppTimezoneState {
  timezone: string;
  timezoneLabel: string;
  dateFormat: string;
  timeFormat: string;
  isLoading: boolean;
}

/**
 * Single client-side timezone hook backed by GET /api/settings.
 * Guarantees every trade logging, modal, detail, log, and dashboard view
 * uses the exact same configured application IANA timezone.
 */
export function useAppTimezone(): AppTimezoneState {
  const { data, isLoading } = useQuery({
    queryKey: ["settings"],
    queryFn: async () => {
      const res = await fetch("/api/settings", { cache: "no-store" });
      if (!res.ok) return null;
      return res.json();
    },
    staleTime: 60_000,
  });

  const settings = data?.settings ?? data ?? null;
  const timezone = useMemo(() => resolveAppTimezone(settings), [settings]);
  const timezoneLabel = useMemo(
    () => formatTimezoneDisplayLabel(timezone, new Date()),
    [timezone],
  );

  return {
    timezone,
    timezoneLabel,
    dateFormat: settings?.dateFormat ?? "MMM D, YYYY",
    timeFormat: settings?.timeFormat ?? "HH:mm",
    isLoading,
  };
}
