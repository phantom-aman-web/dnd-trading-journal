import { describe, it, expect } from "bun:test";
import fs from "fs";
import path from "path";
import { normalizeTheme } from "@/components/theme-provider";

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = [r, g, b].map((c) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  );
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(hex1: string, hex2: string): number {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

describe("Hybrid Sleek Terminal Palette (#BBE6E4, #FFFFFF, #3C6E71)", () => {
  it("defines hybrid light-workspace + deep-teal-sidebar tokens and preserves canonical theme mapping", () => {
    const cssPath = path.resolve(process.cwd(), "src/app/globals.css");
    const css = fs.readFileSync(cssPath, "utf8");

    expect(css).not.toContain("#55C8F2");
    expect(css).toContain("--terminal-canvas: #F3FAFA;");
    expect(css).toContain("--terminal-sidebar: #3C6E71;");
    expect(css).toContain("--terminal-sidebar-active: #BBE6E4;");
    expect(css).toContain("--terminal-surface: #FFFFFF;");
    expect(css).toContain("--terminal-primary-action: #3C6E71;");
    expect(css).toContain("--terminal-chart-primary: #3C6E71;");
    expect(css).toContain("--terminal-chart-secondary: #BBE6E4;");
    // Ensure old dark-canvas terminal colors were replaced cleanly
    expect(css).not.toContain("#081314");
    expect(css).not.toContain("#0F2123");

    expect(normalizeTheme("terminal")).toBe("terminal");
    expect(normalizeTheme("sleek-terminal")).toBe("terminal");
    expect(normalizeTheme("institutional")).toBe("institutional");
    expect(normalizeTheme("slate")).toBe("institutional");
    expect(normalizeTheme("nordic")).toBe("nordic");
    expect(normalizeTheme("unknown")).toBe("nordic");

    const prefsPath = path.resolve(
      process.cwd(),
      "src/components/settings/preferences-center-tab.tsx"
    );
    const prefs = fs.readFileSync(prefsPath, "utf8");
    expect(prefs).toContain('sidebarBg: "#3C6E71"');
    expect(prefs).toContain('cardBg: "#FFFFFF"');
    expect(prefs).toContain('workspaceBg: "#F3FAFA"');
  });

  it("maintains WCAG AA+ contrast across hybrid light and dark teal surfaces", () => {
    // Deep teal sidebar & primary CTA button: white text on #3C6E71
    expect(contrastRatio("#FFFFFF", "#3C6E71")).toBeGreaterThanOrEqual(4.5);
    // Active aqua pill: deep teal text (#1F4447) on #BBE6E4
    expect(contrastRatio("#1F4447", "#BBE6E4")).toBeGreaterThanOrEqual(7.0);
    // White workspace cards: primary text (#1F3F42) on #FFFFFF
    expect(contrastRatio("#1F3F42", "#FFFFFF")).toBeGreaterThanOrEqual(10.0);
    // Muted workspace text (#52797C) on #FFFFFF
    expect(contrastRatio("#52797C", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });
});
