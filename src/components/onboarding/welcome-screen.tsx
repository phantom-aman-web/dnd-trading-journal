"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import {
  useOnboarding,
  CURRENT_ONBOARDING_VERSION,
} from "@/lib/onboarding-store";
import { ArrowRight, CheckCircle2, ShieldCheck, Sparkles, X } from "lucide-react";

async function dismissWelcomeServer() {
  try {
    await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        onboardingVersion: CURRENT_ONBOARDING_VERSION,
        onboardingCompletedAt: true,
      }),
    });
  } catch {
    // Non-fatal
  }
}

export function WelcomeScreen() {
  const { state, setState } = useOnboarding();
  const visible = state === "welcome";

  function handleDismiss() {
    setState("skipped");
    void dismissWelcomeServer();
  }

  useEffect(() => {
    if (!visible) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleDismiss();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
      aria-describedby="welcome-subtitle"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-300"
    >
      <button
        aria-label="Close welcome screen"
        onClick={handleDismiss}
        className="absolute top-4 right-4 inline-flex h-9 w-9 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-5 w-5" />
      </button>

      <div className="w-full max-w-lg rounded-2xl border border-border bg-card text-card-foreground shadow-2xl animate-in zoom-in-95 duration-300 overflow-hidden">
        <div className="px-6 pt-8 pb-6 text-center space-y-4">
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-muted/60 px-3 py-1 text-[11px] font-medium text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5 text-primary" />
            AlphaPips Workspace Setup · 5 Quick Steps
          </div>

          <div className="flex items-center justify-center gap-2.5">
            <div className="h-10 w-10 rounded-full bg-primary flex items-center justify-center text-primary-foreground font-bold text-lg shadow-sm">
              α
            </div>
            <span className="font-semibold tracking-tight text-xl">AlphaPips</span>
          </div>

          <h1 id="welcome-title" className="text-2xl md:text-3xl font-semibold tracking-tight">
            Set up your trading OS.
          </h1>
          <p
            id="welcome-subtitle"
            className="text-sm md:text-base text-muted-foreground max-w-md mx-auto"
          >
            Personalize your theme, core markets, account defaults, risk guardrails, and daily news alerts in under two minutes.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 text-left text-xs">
            <div className="rounded-lg border border-border bg-muted/30 p-3 flex items-start gap-2.5">
              <CheckCircle2 className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-foreground">Markets &amp; Risk Ready</div>
                <div className="text-muted-foreground mt-0.5">
                  Forex, Gold, Silver, Indices, Futures &amp; Crypto.
                </div>
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-3 flex items-start gap-2.5">
              <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-foreground">Skip Any Optional Step</div>
                <div className="text-muted-foreground mt-0.5">
                  Change any preference later in Settings.
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-col-reverse sm:flex-row items-center justify-between gap-2.5 border-t border-border bg-muted/20 px-6 py-4">
          <Button
            type="button"
            variant="ghost"
            onClick={handleDismiss}
            className="w-full sm:w-auto text-muted-foreground"
          >
            Skip for now
          </Button>
          <Button
            type="button"
            size="lg"
            onClick={() => setState("setup")}
            className="w-full sm:w-auto"
          >
            Start 5-Step Setup
            <ArrowRight className="ml-1.5 h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
