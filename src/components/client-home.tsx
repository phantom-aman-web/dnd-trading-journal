"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth, type AuthUser } from "@/lib/auth-store";
import { useNav, ALL_APP_VIEWS, type ViewKey } from "@/lib/nav-store";
import { parseNavUrlSearch, setActiveViewUserScope } from "@/lib/view-state";
import { useOnboarding } from "@/lib/onboarding-store";
import { LandingView } from "@/components/views/landing-view";
import { AuthView } from "@/components/views/auth-view";
import { AppShell } from "@/components/app-shell";
import { StartupSplash } from "@/components/brand/startup-splash";
import { useAppBootstrap } from "@/lib/use-bootstrap";
import { usePersistedViewState } from "@/lib/view-state";
import { WelcomeScreen } from "@/components/onboarding/welcome-screen";
import { SetupWizard } from "@/components/onboarding/setup-wizard";
import { Tour, TourCompletion } from "@/components/onboarding/tour";
import { CookieConsent } from "@/components/public/cookie-consent";
import { LegalDocViewer } from "@/components/public/legal-doc-viewer";
import { setTheme } from "@/components/theme-provider";

const LEGAL_VIEWS: ViewKey[] = ["terms", "privacy", "cookies"];

interface ClientHomeProps {
  initialUser: AuthUser | null;
}

export function ClientHome({ initialUser }: ClientHomeProps) {
  // Synchronize the auth store state synchronously during initial setup
  // so the first hydration render matches the SSR render exactly.
  const [initialUserBound] = useState(() => {
    setActiveViewUserScope(initialUser?.id ?? null);
    if (initialUser) {
      useAuth.setState({ user: initialUser, loading: false, authChecked: true });
    } else {
      useAuth.setState({ user: null, loading: false, authChecked: true });
    }
    return true;
  });

  const { user, fetchUser, authChecked, signOut } = useAuth();
  const { view, params, selectedAccountId, navigate, hydrateFromUrl, applyPopState, bindUser } = useNav();
  const [dashPreset] = usePersistedViewState<string>("dashboard:preset", "thisMonth");
  const setState = useOnboarding((s) => s.setState);
  const bootstrappedRef = useRef<string | null>(null);

  const isSigningOut =
    typeof window !== "undefined" && sessionStorage.getItem("dnd-signing-out") === "1";

  const {
    phase: bootstrapPhase,
    showSplash,
    exitingSplash,
    error: bootstrapError,
    retry: retryBootstrap,
    bootstrapData,
  } = useAppBootstrap({
    user,
    authChecked,
    isSigningOut,
    view,
    selectedAccountId: selectedAccountId || params.accountId || "",
    preset: dashPreset || "thisMonth",
  });

  // Scope session persistence to active authenticated user & restore URL query state
  useEffect(() => {
    bindUser(user?.id ?? null);
  }, [user?.id, bindUser]);

  useEffect(() => {
    hydrateFromUrl();
    const onPopState = (e: PopStateEvent) => {
      const stateNav = (e.state as any)?.alphapipsNav;
      if (stateNav?.view) {
        applyPopState(stateNav.view, stateNav.params || {}, stateNav.selectedAccountId || "");
        return;
      }
      const parsed = parseNavUrlSearch(window.location.search);
      if (parsed.view) {
        applyPopState(parsed.view, parsed.params, parsed.selectedAccountId);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [hydrateFromUrl, applyPopState]);

  // Silent auth revalidation: skip redundant startup RTT when SSR already provided `initialUser`.
  useEffect(() => {
    if (!initialUser) {
      fetchUser();
      return;
    }
    const timer = setTimeout(() => {
      fetchUser();
    }, 60_000);
    return () => clearTimeout(timer);
  }, [initialUser, fetchUser]);

  // Global Keyboard shortcut: Cmd/Ctrl+K for command palette
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        const { setCommandOpen, commandOpen } = useNav.getState();
        setCommandOpen(!commandOpen);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // When authenticated, if active view is a landing or auth screen, seamlessly transition to dashboard
  useEffect(() => {
    if (user && (view === "landing" || view === "signin" || view === "signup")) {
      navigate("dashboard");
    }
  }, [user, view, navigate]);

  // First-time onboarding resolution from Tier 0 bootstrap (avoids extra /api/me call)
  useEffect(() => {
    if (!user || !bootstrapData?.me) return;
    if (bootstrappedRef.current === user.id) return;
    bootstrappedRef.current = user.id;

    useOnboarding.getState().bindToUser(user.id);

    const savedTheme = bootstrapData?.settings?.settings?.theme;
    if (savedTheme) {
      setTheme(savedTheme);
    }

    const currentState = useOnboarding.getState().state;
    if (currentState !== "not_started") return;

    const me = bootstrapData.me;
    const hasAccounts = (me?.accounts?.length ?? 0) > 0;
    const hasTrades = (me?.tradeCount ?? 0) > 0;
    const onboardingVer = Number(me?.onboardingVersion ?? 0);
    if (onboardingVer >= 2 || hasAccounts || hasTrades) {
      setState("completed");
    } else {
      setState("welcome");
    }
  }, [user, bootstrapData, setState]);

  // Sign-out flag clean up
  useEffect(() => {
    if (isSigningOut && typeof window !== "undefined") {
      sessionStorage.removeItem("dnd-signing-out");
    }
  }, [isSigningOut]);

  const isLegalView = LEGAL_VIEWS.includes(view);

  // Authenticated user: wait cleanly for Tier 0+1 bootstrap readiness so AppShell mounts
  // pre-warmed without firing duplicate startup waterfalls; StartupSplash guards >80ms waits.
  if (user && !isSigningOut) {
    const isBootstrapReady = bootstrapPhase === "ready";
    return (
      <>
        {isBootstrapReady ? (
          <AppShell />
        ) : (
          <div className="min-h-screen bg-background" aria-busy="true" />
        )}
        <StartupSplash
          visible={showSplash}
          exiting={exitingSplash}
          error={bootstrapError}
          onRetry={retryBootstrap}
          onSignOut={() => signOut()}
        />
        {isBootstrapReady && (
          <>
            <WelcomeScreen />
            <SetupWizard />
            <Tour />
            <TourCompletion />
            {isLegalView && <LegalDocViewer view={view} />}
          </>
        )}
      </>
    );
  }

  // During auth check if initialUser was known and not signing out
  if (!authChecked && initialUser && !isSigningOut) {
    return <div className="min-h-screen bg-background" aria-busy="true" />;
  }

  // Unauthenticated user: render AuthView or LandingView
  if (view === "signin" || view === "signup") {
    return (
      <>
        <AuthView />
        {isLegalView && <LegalDocViewer view={view} />}
        <CookieConsent />
      </>
    );
  }

  return (
    <>
      <LandingView />
      {isLegalView && <LegalDocViewer view={view} />}
      <CookieConsent />
    </>
  );
}
