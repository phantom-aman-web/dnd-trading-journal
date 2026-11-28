import puppeteer from "puppeteer";
import fs from "node:fs";
import path from "node:path";
import { createSessionToken } from "../src/lib/auth.ts";

const view = process.argv[2] || "dashboard";
const theme = process.argv[3] || "nordic";
const outputPath = process.argv[4] || `artifacts/ui-redesign/before/${view}_${theme}.png`;

const outputDir = path.dirname(outputPath);
if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir, { recursive: true });
}

// Generate valid session token for phantom@aman.com (111 trades)
const token = await createSessionToken({
  sub: "cmu2vpkss0000l304ui9fj3pw",
  email: "phantom@aman.com",
});

const browser = await puppeteer.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: "new",
  args: [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--window-size=1440,900",
  ],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });

  // Set auth cookie
  await page.setCookie({
    name: "dnd_session",
    value: token,
    domain: "localhost",
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
  });

  await page.goto("http://localhost:3000", { waitUntil: "networkidle2", timeout: 30000 });

  // Set the theme and view in localStorage / zustand
  await page.evaluate((targetView, targetTheme) => {
    localStorage.setItem("alphapips-theme", targetTheme);
    document.documentElement.setAttribute("data-theme", targetTheme);
    
    // Set dnd-nav in localStorage
    try {
      const navStore = JSON.parse(localStorage.getItem("dnd-nav") || "{}");
      navStore.state = navStore.state || {};
      navStore.state.view = targetView;
      localStorage.setItem("dnd-nav", JSON.stringify(navStore));
    } catch {}

    // Also call __navStore if loaded
    if (window.__navStore) {
      window.__navStore.getState().navigate(targetView);
    }
  }, view, theme);

  // Reload to ensure view is mounted
  await page.goto("http://localhost:3000", { waitUntil: "networkidle2", timeout: 30000 });
  
  // Call navigate once more on live store
  await page.evaluate((targetView, targetTheme) => {
    document.documentElement.setAttribute("data-theme", targetTheme);
    if (window.__navStore) {
      window.__navStore.getState().navigate(targetView);
    }
  }, view, theme);

  // Wait for data loading / rendering to settle
  await new Promise((r) => setTimeout(r, 2500));
  await page.screenshot({ path: outputPath, fullPage: true });
  console.log(`Captured ${view} (${theme}) -> ${outputPath}`);
} catch (err) {
  console.error("Capture error:", err);
  process.exit(1);
} finally {
  await browser.close();
}
