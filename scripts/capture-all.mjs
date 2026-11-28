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

fs.mkdirSync("artifacts/ui-redesign/before", { recursive: true });

for (const v of views) {
  try {
    await page.goto("http://localhost:3000", { waitUntil: "networkidle2", timeout: 30000 });
    await page.evaluate((targetView) => {
      document.documentElement.setAttribute("data-theme", "nordic");
      if (window.__navStore) {
        window.__navStore.getState().navigate(targetView);
      }
    }, v);
    await new Promise((r) => setTimeout(r, 2000));
    const out = `artifacts/ui-redesign/before/${v}_nordic.png`;
    await page.screenshot({ path: out, fullPage: false });
    console.log(`Captured ${v} -> ${out}`);
  } catch (e) {
    console.error(`Failed ${v}:`, e.message);
  }
}

await browser.close();
console.log("All baseline views captured!");
