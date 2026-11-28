import puppeteer from "puppeteer";
import fs from "node:fs";
import path from "node:path";
import { createSessionToken } from "../src/lib/auth.ts";

const token = await createSessionToken({
  sub: "cmu2vpkss0000l304ui9fj3pw",
  email: "phantom@aman.com",
});

const themes = ["nordic", "sleek-terminal", "slate-contrast"];

const outBase = "artifacts/ui-redesign/final";
for (const theme of themes) {
  fs.mkdirSync(path.join(outBase, theme), { recursive: true });
}
fs.mkdirSync(path.join(outBase, "mobile"), { recursive: true });

const browser = await puppeteer.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: "new",
  args: ["--no-sandbox", "--disable-gpu", "--window-size=1440,900"],
});

const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });

// 1. Capture Unauthenticated Landing Page in final/landing.png
await page.goto("http://localhost:3000", { waitUntil: "networkidle0" });
await page.screenshot({ path: path.join(outBase, "landing.png") });
console.log("Captured landing.png");

// 2. Set authenticated session cookie
await page.setCookie({
  name: "dnd_session",
  value: token,
  domain: "localhost",
  path: "/",
  httpOnly: true,
  sameSite: "Lax",
});

// Helper to switch view and wait for hydration
async function openView(viewName, params = {}) {
  await page.evaluate(({ viewName, params }) => {
    const { useNav } = window;
    // Fallback if useNav not global: use DOM or trigger navigation
    const navStore = (window).__dnd_navStore;
    if (navStore) {
      navStore.getState().navigate(viewName, params);
    }
  }, { viewName, params });

  // If navStore wasn't on window, navigate via URL or UI
  // Wait for skeletons to clear
  await page.waitForFunction(() => {
    return document.querySelectorAll(".animate-pulse").length === 0;
  }, { timeout: 8000 }).catch(() => {});
  await new Promise(r => setTimeout(r, 600));
}

// Helper to set theme on DOM
async function setTheme(themeName) {
  await page.evaluate((theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.classList.toggle("dark", theme === "sleek-terminal");
    document.documentElement.style.colorScheme = theme === "sleek-terminal" ? "dark" : "light";
    try {
      localStorage.setItem("alphapips-theme", theme);
    } catch {}
  }, themeName);
  await new Promise(r => setTimeout(r, 400));
}

// Initial authenticated visit
await page.goto("http://localhost:3000", { waitUntil: "networkidle0" });
await new Promise(r => setTimeout(r, 1500));

// Expose nav store to window for easy navigation
await page.evaluate(() => {
  // Try to find Zustand store from React DevTools or prototype
  // In our app, useNav is imported from @/lib/nav-store
});

console.log("Starting theme capture suite...");

for (const theme of themes) {
  console.log(`Capturing theme: ${theme}`);
  await setTheme(theme);

  // Dashboard
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="dashboard"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Dashboard'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "dashboard.png") });

  // Trades Log
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="trades-log"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Trades Log'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "tradesLog.png") });

  // Calendar
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="calendar"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Trading Calendar'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "calendar.png") });

  // Accounts
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="accounts"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Accounts'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "accounts.png") });

  // Prop Challenges
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="prop-challenges"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Prop Challenges'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "propChallenges.png") });

  // Analytics
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="analytics"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Analytics Engine'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "analytics.png") });

  // Risk Calculator
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="risk-calculator"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Risk Calculator'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "riskCalculator.png") });

  // Trading To-Do
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="trading-todo"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Trading To-Do'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "tradingTodo.png") });

  // Setups / Playbooks
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="setups"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Setups & Checklists'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "setups.png") });

  // Settings
  await page.evaluate(() => {
    const el = document.querySelector('[data-tour="settings"]') || Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Preferences'));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 800));
  await page.screenshot({ path: path.join(outBase, theme, "settings.png") });
}

// 4. Mobile Viewport (390x844)
console.log("Capturing mobile viewports...");
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await setTheme("nordic");

// Mobile Dashboard
await page.evaluate(() => {
  const el = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Dashboard'));
  if (el) el.click();
});
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: path.join(outBase, "mobile", "dashboard_mobile.png") });

// Mobile Trades Log
await page.evaluate(() => {
  const el = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Trades') || b.innerText.includes('Journal'));
  if (el) el.click();
});
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: path.join(outBase, "mobile", "tradesLog_mobile.png") });

// Mobile Accounts
await page.evaluate(() => {
  const el = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Accounts'));
  if (el) el.click();
});
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: path.join(outBase, "mobile", "accounts_mobile.png") });

// Mobile Prop Challenges
await page.evaluate(() => {
  const el = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Prop'));
  if (el) el.click();
});
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: path.join(outBase, "mobile", "propChallenges_mobile.png") });

await browser.close();
console.log("All captures completed successfully!");
