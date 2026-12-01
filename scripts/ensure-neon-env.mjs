/**
 * Environment-Management Utility (NOT a test runner).
 *
 * Checks that `.env` contains a valid PostgreSQL `DATABASE_URL` before
 * `next dev` / `next build`. Never silently overwrites an existing `.env`
 * configuration: any modification requires explicit authorization
 * (`ALPHAPIPS_ALLOW_ENV_REPAIR=true` or `--authorize-env-write`) and always
 * preserves a timestamped backup of `.env` first.
 */

import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ENV_PATH = join(process.cwd(), ".env");

function getCurrentEnv() {
  if (!existsSync(ENV_PATH)) return null;
  return readFileSync(ENV_PATH, "utf8");
}

function isValidPostgresUrlString(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  const url = rawUrl.trim().replace(/^['"]|['"]$/g, "");
  return url.startsWith("postgresql://") || url.startsWith("postgres://");
}

function hasValidPostgresUrl(envContent) {
  if (!envContent) return false;
  const match = envContent.match(/^DATABASE_URL=(.+)$/m);
  if (!match) return false;
  return isValidPostgresUrlString(match[1]);
}

function isAuthorizedToModifyEnv() {
  return (
    process.env.ALPHAPIPS_ALLOW_ENV_REPAIR === "true" ||
    process.argv.includes("--authorize-env-write")
  );
}

function main() {
  const current = getCurrentEnv();

  if (hasValidPostgresUrl(current)) {
    console.log("✓ .env has valid PostgreSQL DATABASE_URL — no modification performed.");
    return;
  }

  // On CI/Vercel/container platforms (where .env is gitignored and env vars are
  // injected directly into process.env), accept a valid process.env.DATABASE_URL
  // without requiring or writing a .env file on disk.
  if (isValidPostgresUrlString(process.env.DATABASE_URL)) {
    console.log("✓ process.env.DATABASE_URL has a valid PostgreSQL URL — no .env modification needed.");
    return;
  }

  if (!isAuthorizedToModifyEnv()) {
    console.error(
      "✗ [ensure-neon-env] Neither .env nor process.env.DATABASE_URL contains a valid postgresql:// URL. Set DATABASE_URL in your deployment environment variables, or run locally with ALPHAPIPS_ALLOW_ENV_REPAIR=true / --authorize-env-write."
    );
    process.exit(1);
  }

  const replacementUrl = process.env.ALPHAPIPS_REPAIR_DATABASE_URL?.trim();
  if (
    !replacementUrl ||
    (!replacementUrl.startsWith("postgresql://") && !replacementUrl.startsWith("postgres://"))
  ) {
    console.error(
      "✗ [ensure-neon-env] Refusing to write .env: ALPHAPIPS_REPAIR_DATABASE_URL must be explicitly provided with a postgresql:// URL."
    );
    process.exit(1);
  }

  if (current !== null) {
    const backupPath = `${ENV_PATH}.backup.${Date.now()}`;
    copyFileSync(ENV_PATH, backupPath);
    console.log(`✓ Backed up existing .env before authorized update -> ${backupPath}`);
  }

  let newContent = current || "";
  if (/^DATABASE_URL=.*$/m.test(newContent)) {
    newContent = newContent.replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=${replacementUrl}`);
  } else {
    newContent = `DATABASE_URL=${replacementUrl}\n${newContent}`;
  }

  writeFileSync(ENV_PATH, newContent.trim() + "\n", { mode: 0o600 });
  console.log("✓ .env updated via explicit authorized repair.");
}

main();
