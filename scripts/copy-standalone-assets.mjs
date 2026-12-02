import fs from "fs";

const distDir = process.env.ALPHAPIPS_NEXT_DIST_DIR || ".next";

try {
  if (fs.existsSync(`${distDir}/standalone`)) {
    if (fs.existsSync(`${distDir}/static`)) {
      fs.mkdirSync(`${distDir}/standalone/${distDir}`, { recursive: true });
      fs.cpSync(`${distDir}/static`, `${distDir}/standalone/${distDir}/static`, { recursive: true });
    }
    if (fs.existsSync("public")) {
      fs.cpSync("public", `${distDir}/standalone/public`, { recursive: true });
    }
  }
} catch (e) {
  console.warn("Notice: standalone copy skipped or completed with notice:", e.message);
}
