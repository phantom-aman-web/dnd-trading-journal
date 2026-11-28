import puppeteer from "puppeteer";
import fs from "node:fs";
import path from "node:path";
import { createSessionToken } from "../src/lib/auth.ts";

const views = [
  "dashboard",
  "tradesLog",
  "calendar",
  "accounts",
  "propChallenges",
  "analytics",
  "riskCalculator",
  "tradingTodo",
  "settings",
  "backup",
  "setups",
  "archived",
];

const themes = ["nordic", "sleek-terminal", "slate-contrast"];

const token = await createSessionToken({
  sub: "cmu2vpkss0000l304ui9fj3pw",
  email: "phantom@aman.com",
});

const browser = await puppeteer.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: "new",
  args: ["--no-sandbox", "--disable-gpu", "--window-size=1440,900"],
});

const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
await page.setCookie({
  name: "dnd_session",
  value: token,
  domain: "localhost",
  path: "/",
  httpOnly: true,
  sameSite: "Lax",
});

// Ensure dirs
for (const theme of themes) {
  fs.mkdirSync(`artifacts/ui-redesign/after/${theme}`, { recursive: true });
}
fs.mkdirSync(`artifacts/ui-redesign/after/mobile`, { recursive: true });

async function waitForPageData() {
  try {
    await page.waitForFunction(() => {
      const pulses = document.querySelectorAll(".animate-pulse");
      return pulses.length === 0;
    }, { timeout: 10000 });
  } catch (e) {
    // continue
  }
  await new Promise((r) => setTimeout(r, 1200));
}

// 1. Capture Desktop for each theme
for (const theme of themes) {
  console.log(`\n=== Capturing Theme: ${theme} ===`);
  await page.setViewport({ width: 1440, height: 900 });

  for (const v of views) {
    try {
      await page.goto("http://localhost:3000", { waitUntil: "networkidle2", timeout: 30000 });
      await page.evaluate((targetView, targetTheme) => {
        document.documentElement.setAttribute("data-theme", targetTheme);
        document.documentElement.classList.toggle("dark", targetTheme === "sleek-terminal");
        document.documentElement.style.colorScheme = targetTheme === "sleek-terminal" ? "dark" : "light";
        if (window.__navStore) {
          window.__navStore.getState().navigate(targetView);
        }
      }, v, theme);

      await waitForPageData();

      const out = `artifacts/ui-redesign/after/${theme}/${v}.png`;
      await page.screenshot({ path: out, fullPage: false });
      console.log(`[${theme}] ${v} -> ${out}`);
    } catch (e) {
      console.error(`Error capturing [${theme}] ${v}:`, e.message);
    }
  }
}

// 2. Capture Mobile Responsive (390px)
console.log(`\n=== Capturing Mobile (390px) ===`);
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });

for (const v of ["dashboard", "tradesLog", "calendar", "accounts", "propChallenges", "riskCalculator", "settings"]) {
  try {
    await page.goto("http://localhost:3000", { waitUntil: "networkidle2", timeout: 30000 });
    await page.evaluate((targetView) => {
      document.documentElement.setAttribute("data-theme", "nordic");
      document.documentElement.classList.remove("dark");
      document.documentElement.style.colorScheme = "light";
      if (window.__navStore) {
        window.__navStore.getState().navigate(targetView);
      }
    }, v);

    await waitForPageData();

    const out = `artifacts/ui-redesign/after/mobile/${v}_mobile.png`;
    await page.screenshot({ path: out, fullPage: false });
    console.log(`[mobile] ${v} -> ${out}`);
  } catch (e) {
    console.error(`Error capturing [mobile] ${v}:`, e.message);
  }
}

await browser.close();
console.log("\nAll themes & responsive views captured successfully!");
