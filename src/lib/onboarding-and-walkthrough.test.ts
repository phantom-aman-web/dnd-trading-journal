import { describe, it, expect } from "bun:test";
import { APP_NAV_GROUPS } from "./navigation-config";
import { TOUR_STEPS } from "@/components/onboarding/tour";
import {
  CURRENT_ONBOARDING_VERSION,
  CURRENT_WALKTHROUGH_VERSION,
  TOTAL_SETUP_STEPS,
  TOTAL_TOUR_STEPS,
} from "./onboarding-store";

describe("Navigation Config, 5-Step Setup & Product Walkthrough Alignment", () => {
  it("defines matching onboarding & walkthrough versions and step counts", () => {
    expect(CURRENT_ONBOARDING_VERSION).toBeGreaterThanOrEqual(2);
    expect(CURRENT_WALKTHROUGH_VERSION).toBeGreaterThanOrEqual(2);
    expect(TOTAL_SETUP_STEPS).toBe(5);
    expect(TOUR_STEPS.length).toBe(TOTAL_TOUR_STEPS);
  });

  it("ensures walkthrough steps stay aligned with active navigation views", () => {
    const validViews = new Set(
      APP_NAV_GROUPS.flatMap((g) => g.items.map((item) => item.view)),
    );
    for (const step of TOUR_STEPS) {
      if (step.view) {
        expect(validViews.has(step.view)).toBe(true);
      }
    }
  });

  it("excludes deprecated All Entries / All Trades terminology from tour & nav descriptions", () => {
    const combinedText = [
      ...APP_NAV_GROUPS.flatMap((g) => g.items.map((i) => `${i.label} ${i.tourSummary}`)),
      ...TOUR_STEPS.map((s) => `${s.title} ${s.description}`),
    ].join("\n");

    expect(combinedText).not.toMatch(/All Entries/i);
    expect(combinedText).not.toMatch(/All Trades/i);
    expect(combinedText).toMatch(/Executed Trades/i);
    expect(combinedText).toMatch(/Observations/i);
    expect(combinedText).toMatch(/Favorites/i);
    expect(combinedText).toMatch(/Forex Factory JSON/i);
    expect(combinedText).toMatch(/Telegram/i);
  });
});
