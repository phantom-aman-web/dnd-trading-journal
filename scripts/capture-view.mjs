import puppeteer from "puppeteer";
import fs from "node:fs";
import { createSessionToken } from "../src/lib/auth.ts";

const view = process.argv[2] || "dashboard";
const theme = process.argv[3] || "nordic";
const outPath = process.argv[4] || `artifacts/ui-redesign/before/${view}_${theme}.png`;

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

await page.goto("http://localhost:3000", { waitUntil: "networkidle2", timeout: 30000 });
await page.evaluate((targetView, targetTheme) => {
  document.documentElement.setAttribute("data-theme", targetTheme);
  if (window.__navStore) {
    window.__navStore.getState().navigate(targetView);
  }
}, view, theme);

// Wait for skeletons to resolve
try {
  await page.waitForFunction(() => {
    const pulses = document.querySelectorAll('.animate-pulse');
    return pulses.length === 0;
  }, { timeout: 10000 });
} catch (e) {
  // timed out waiting for pulse, continue
}
await new Promise((r) => setTimeout(r, 1500));

await page.screenshot({ path: outPath, fullPage: false });
console.log(`Captured ${view} (${theme}) -> ${outPath}`);

await browser.close();
