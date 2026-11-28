"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronRight, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { useNav } from "@/lib/nav-store";
import { useOnboarding, type SetupStep } from "@/lib/onboarding-store";

interface MeResponse {
  accounts?: unknown[];
  instruments?: unknown[];
  strategies?: unknown[];
  tradeCount?: number;
  onboardingVersion?: number;
}

async function fetchMe(): Promise<MeResponse> {
  const res = await fetch("/api/me", { cache: "no-store" });
  if (!res.ok) return {};
  return res.json();
}

interface Item {
  key: SetupStep;
  label: string;
  onClick: () => void;
  isRealDone: () => boolean;
}

export function GettingStartedCard() {
  const { state, completedSteps, replaySetup } = useOnboarding();
  const { navigate } = useNav();
  const { data: meData } = useQuery({ queryKey: ["me"], queryFn: fetchMe });
  const [hidden, setHidden] = useState(false);

  const realData = {
    account: (meData?.accounts?.length ?? 0) > 0,
    instruments: (meData?.instruments?.length ?? 0) > 0,
    strategy: (meData?.strategies?.length ?? 0) > 0,
    trade: (meData?.tradeCount ?? 0) > 0,
  };

  const items: Item[] = [
    {
      key: "welcome",
      label: "Workspace Theme & Timezone",
      onClick: () => replaySetup(),
      isRealDone: () => (meData?.onboardingVersion ?? 0) >= 2,
    },
    {
      key: "instruments",
      label: "Favorite Markets & Instruments",
      onClick: () => navigate("settings", { tab: "trading" }),
      isRealDone: () => realData.instruments,
    },
    {
      key: "account",
      label: "Connect or Add Trading Account",
      onClick: () => navigate("accounts"),
      isRealDone: () => realData.account,
    },
    {
      key: "preferences",
      label: "Create Setup or Strategy Rules",
      onClick: () => navigate("setups"),
      isRealDone: () => realData.strategy,
    },
    {
      key: "alerts",
      label: "Log First Executed Trade",
      onClick: () => navigate("tradeNew"),
      isRealDone: () => realData.trade,
    },
  ];

  const doneCount = items.filter(
    (it) => completedSteps.includes(it.key) || it.isRealDone(),
  ).length;
  const total = items.length;
  const allDone = doneCount === total;

  useEffect(() => {
    if (!allDone) return;
    const t = setTimeout(() => setHidden(true), 1500);
    return () => clearTimeout(t);
  }, [allDone]);

  if (
    state === "completed" ||
    state === "skipped" ||
    state === "tour"
  ) {
    return null;
  }
  if (hidden) return null;

  const pct = Math.round((doneCount / total) * 100);

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold tracking-tight">Getting Started</h2>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Finish these milestones to unlock full AlphaPips workflows.
          </p>
        </div>
        <div className="text-right shrink-0">
          <div className="text-xs font-medium tnum">
            {doneCount}/{total}
          </div>
          <div className="text-[10px] text-muted-foreground">{pct}%</div>
        </div>
      </div>

      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary transition-all duration-300"
          style={{ width: `${pct}%` }}
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        />
      </div>

      <ul className="mt-3 space-y-0.5">
        {items.map((it) => {
          const done = completedSteps.includes(it.key) || it.isRealDone();
          return (
            <li key={it.key}>
              <button
                onClick={it.onClick}
                className={cn(
                  "group w-full flex items-center gap-3 rounded-md px-2 py-2 text-left transition-colors",
                  "hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                )}
              >
                <span
                  className={cn(
                    "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                    done
                      ? "border-profit bg-profit text-profit-foreground"
                      : "border-border bg-background text-transparent",
                  )}
                  aria-hidden="true"
                >
                  {done && <Check className="h-3 w-3" />}
                </span>
                <span
                  className={cn(
                    "flex-1 text-sm",
                    done ? "text-muted-foreground line-through" : "text-foreground",
                  )}
                >
                  {it.label}
                </span>
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground opacity-70 sm:opacity-0 transition-opacity sm:group-hover:opacity-100" />
              </button>
            </li>
          );
        })}
      </ul>

      {allDone && (
        <div className="mt-3 rounded-md border border-profit/30 bg-profit/5 p-2 text-xs text-profit">
          All set — your trading workspace is ready.
        </div>
      )}

      <div className="mt-3 flex justify-end">
        <Button
          size="sm"
          variant="ghost"
          className="text-xs text-muted-foreground h-7"
          onClick={() => setHidden(true)}
        >
          Dismiss
        </Button>
      </div>
    </Card>
  );
}
