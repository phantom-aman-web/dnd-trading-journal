import crypto from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { MT5_SCHEMA_VERSION, SUPPORTED_MT5_SCHEMA_VERSIONS } from "./types";

/**
 * AlphaPips — MT5 Connector Cryptographic Pairing, Token Security & Read-Only Boundary
 */

const FORBIDDEN_TRADE_SCOPES = [
  "trade",
  "orders_write",
  "trading",
  "withdraw",
  "account_write",
  "order_create",
  "order_modify",
  "order_cancel",
  "position_close",
  "position_modify",
  "order_send",
] as const;

const FORBIDDEN_PAYLOAD_KEYS = [
  "order_send",
  "orderSend",
  "trade_request",
  "tradeRequest",
  "mt5Password",
  "masterPassword",
  "brokerPassword",
  "investorPassword",
] as const;

const RATE_LIMIT_BUCKETS = new Map<string, number[]>();

export function checkMt5RateLimit(
  bucketKey: string,
  maxRequests = 120,
  windowMs = 60_000,
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const timestamps = (RATE_LIMIT_BUCKETS.get(bucketKey) ?? []).filter((ts) => ts > cutoff);
  if (timestamps.length >= maxRequests) {
    const oldest = timestamps[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    RATE_LIMIT_BUCKETS.set(bucketKey, timestamps);
    return { allowed: false, retryAfterSec };
  }
  timestamps.push(now);
  RATE_LIMIT_BUCKETS.set(bucketKey, timestamps);
  return { allowed: true, retryAfterSec: 0 };
}

export function clearMt5RateLimitsForTest() {
  RATE_LIMIT_BUCKETS.clear();
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function assertSupportedSchemaVersion(version: string | null | undefined): {
  supported: boolean;
  reason?: string;
} {
  if (!version || typeof version !== "string") {
    return { supported: false, reason: `Missing schemaVersion. Supported: ${MT5_SCHEMA_VERSION}` };
  }
  if (!SUPPORTED_MT5_SCHEMA_VERSIONS.includes(version as any)) {
    return {
      supported: false,
      reason: `Unsupported MT5 connector schemaVersion "${version}". Supported: ${SUPPORTED_MT5_SCHEMA_VERSIONS.join(", ")}.`,
    };
  }
  return { supported: true };
}

export function assertReadOnlyMt5Scopes(scopes: string[] = []): {
  valid: boolean;
  rejectedScope?: string;
} {
  for (const raw of scopes) {
    const lower = String(raw || "").trim().toLowerCase();
    for (const bad of FORBIDDEN_TRADE_SCOPES) {
      if (lower === bad || lower.includes(bad)) {
        return { valid: false, rejectedScope: raw };
      }
    }
  }
  return { valid: true };
}

export function assertNoTradingExecutionOrPasswordPayload(payload: unknown): {
  valid: boolean;
  reason?: string;
} {
  if (!payload || typeof payload !== "object") return { valid: true };
  const serialized = JSON.stringify(payload);
  for (const key of FORBIDDEN_PAYLOAD_KEYS) {
    if (serialized.includes(`"${key}"`)) {
      return {
        valid: false,
        reason: `Rejected forbidden field "${key}". AlphaPips MT5 integration is strictly read-only and never accepts trading requests or broker passwords.`,
      };
    }
  }
  return { valid: true };
}

const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateMt5PairingCode(): {
  code: string;
  codeHash: string;
  codePrefix: string;
} {
  const bytes = crypto.randomBytes(12);
  let chars = "";
  for (let i = 0; i < 12; i++) {
    chars += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
  }
  const code = `AP5-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  return {
    code,
    codeHash: sha256Hex(normalizePairingCode(code)),
    codePrefix: code.slice(0, 8),
  };
}

export function normalizePairingCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function resolveSigningEncryptionKey(): Buffer | null {
  const secret =
    process.env.MT5_SIGNING_ENCRYPTION_KEY?.trim() ||
    process.env.TELEGRAM_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    (process.env.NODE_ENV !== "production" ? "alphapips-dev-mt5-signing-fallback-key" : "");
  if (!secret || secret.length < 16) return null;
  return crypto.scryptSync(secret, "alphapips-mt5-signing-salt", 32);
}

export function encryptSigningSecret(secret: string): {
  enc: string | null;
  iv: string | null;
  tag: string | null;
} {
  const key = resolveSigningEncryptionKey();
  if (!key) return { enc: null, iv: null, tag: null };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return {
    enc: encrypted.toString("hex"),
    iv: iv.toString("hex"),
    tag: cipher.getAuthTag().toString("hex"),
  };
}

export function decryptSigningSecret(
  enc: string | null | undefined,
  ivHex: string | null | undefined,
  tagHex: string | null | undefined,
): string | null {
  if (!enc || !ivHex || !tagHex) return null;
  const key = resolveSigningEncryptionKey();
  if (!key) return null;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(enc, "hex")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function generateMt5DeviceCredentials(): {
  deviceToken: string;
  tokenHash: string;
  tokenPrefix: string;
  signingSecret: string;
  signingKeyHash: string;
  signingSecretEnc: string | null;
  signingSecretIv: string | null;
  signingSecretTag: string | null;
} {
  const deviceToken = `apmt5_live_${crypto.randomBytes(24).toString("hex")}`;
  const signingSecret = crypto.randomBytes(32).toString("hex");
  const encrypted = encryptSigningSecret(signingSecret);
  return {
    deviceToken,
    tokenHash: sha256Hex(deviceToken),
    tokenPrefix: `${deviceToken.slice(0, 16)}••••`,
    signingSecret,
    signingKeyHash: sha256Hex(signingSecret),
    signingSecretEnc: encrypted.enc,
    signingSecretIv: encrypted.iv,
    signingSecretTag: encrypted.tag,
  };
}

export function maskSecretPrefix(prefix: string | null | undefined): string {
  return prefix || "apmt5_••••";
}

export function computeMt5RequestHmac(
  signingSecret: string,
  timestampHeader: string,
  requestIdHeader: string,
  rawBodyText: string,
): string {
  const bodyHash = sha256Hex(rawBodyText);
  return crypto
    .createHmac("sha256", signingSecret)
    .update(`${timestampHeader}:${requestIdHeader}:${bodyHash}`, "utf8")
    .digest("hex");
}

export function safeTimingEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export async function authenticateMt5DeviceRequest(
  req: NextRequest | { headers: Headers },
  rawBodyText: string,
): Promise<
  | {
      authenticated: true;
      device: {
        id: string;
        userId: string;
        name: string;
        connectorVersion: string;
        schemaVersion: string;
        status: string;
      };
      requestId: string;
      timestampSec: number;
    }
  | { authenticated: false; statusCode: number; error: string }
> {
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : (req.headers.get("x-alphapips-device-token") || "").trim();

  if (!token || !token.startsWith("apmt5_")) {
    return { authenticated: false, statusCode: 401, error: "Missing or malformed MT5 device token." };
  }

  const timestampHeader = (req.headers.get("x-alphapips-timestamp") || "").trim();
  const requestIdHeader = (req.headers.get("x-alphapips-request-id") || "").trim();
  const signatureHeader = (req.headers.get("x-alphapips-signature") || "").trim();

  if (!timestampHeader || !requestIdHeader) {
    return {
      authenticated: false,
      statusCode: 401,
      error: "Missing replay-protection headers (X-AlphaPips-Timestamp and X-AlphaPips-Request-Id).",
    };
  }

  const timestampSec = parseInt(timestampHeader, 10);
  if (!Number.isFinite(timestampSec)) {
    return { authenticated: false, statusCode: 401, error: "Invalid request timestamp header." };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestampSec) > 300) {
    return {
      authenticated: false,
      statusCode: 401,
      error: "Request timestamp outside 300-second replay window.",
    };
  }

  const tokenHash = sha256Hex(token);
  const device = await db.mt5Device.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      userId: true,
      name: true,
      connectorVersion: true,
      schemaVersion: true,
      status: true,
      revokedAt: true,
      tokenExpiresAt: true,
      signingSecretEnc: true,
      signingSecretIv: true,
      signingSecretTag: true,
    },
  });

  if (!device) {
    return { authenticated: false, statusCode: 401, error: "Invalid MT5 device credential." };
  }

  if (device.revokedAt || device.status === "revoked") {
    return { authenticated: false, statusCode: 401, error: "MT5 device credential has been revoked." };
  }

  if (device.tokenExpiresAt && device.tokenExpiresAt.getTime() <= Date.now()) {
    return { authenticated: false, statusCode: 401, error: "MT5 device credential has expired." };
  }

  const deviceIdHeader = (req.headers.get("x-alphapips-device-id") || "").trim();
  if (deviceIdHeader && deviceIdHeader !== device.id) {
    return { authenticated: false, statusCode: 403, error: "Device ID mismatch." };
  }

  const signingSecret = decryptSigningSecret(
    device.signingSecretEnc,
    device.signingSecretIv,
    device.signingSecretTag,
  );
  if (signingSecret) {
    if (!signatureHeader) {
      return { authenticated: false, statusCode: 401, error: "Missing X-AlphaPips-Signature HMAC header." };
    }
    const expectedSig = computeMt5RequestHmac(
      signingSecret,
      timestampHeader,
      requestIdHeader,
      rawBodyText,
    );
    if (!safeTimingEqualHex(signatureHeader.toLowerCase(), expectedSig.toLowerCase())) {
      return { authenticated: false, statusCode: 401, error: "Invalid MT5 request HMAC signature." };
    }
  }

  const rate = checkMt5RateLimit(`mt5:device:${device.id}`, 300, 60_000);
  if (!rate.allowed) {
    return {
      authenticated: false,
      statusCode: 429,
      error: `Rate limit exceeded. Retry after ${rate.retryAfterSec}s.`,
    };
  }

  return {
    authenticated: true,
    device: {
      id: device.id,
      userId: device.userId,
      name: device.name,
      connectorVersion: device.connectorVersion,
      schemaVersion: device.schemaVersion,
      status: device.status,
    },
    requestId: requestIdHeader,
    timestampSec,
  };
}
