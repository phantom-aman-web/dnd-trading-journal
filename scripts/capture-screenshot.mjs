import puppeteer from "puppeteer";
import fs from "node:fs";
import path from "node:path";

const targetUrl = process.argv[2] || "http://localhost:3000";
const outputPath = process.argv[3] || "artifacts/ui-redesign/initial_page.png";

const outputDir = path.dirname(outputPath);
if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir, { recursive: true });
}

console.log(`Connecting to ${targetUrl}...`);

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
  await page.goto(targetUrl, { waitUntil: "networkidle2", timeout: 30000 });
  
  // Wait a moment for dynamic hydration/animations
  await new Promise((r) => setTimeout(r, 1500));
  
  await page.screenshot({ path: outputPath, fullPage: false });
  console.log(`Screenshot saved successfully to ${outputPath}`);
} catch (err) {
  console.error("Error capturing screenshot:", err);
  process.exit(1);
} finally {
  await browser.close();
}
