import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, toApiError, parseJson } from "@/lib/api";
import { saveUpload, ensureStorage, isAllowedImageMime, isAllowedVideoMime, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, buildSignedUrl } from "@/lib/storage";
import { audit } from "@/lib/audit";
import { invalidateCache } from "@/lib/server-cache";

export async function GET(req: NextRequest) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }
  const url = new URL(req.url);
  const tradeId = url.searchParams.get("tradeId");
  const strategyId = url.searchParams.get("strategyId");
  const kind = url.searchParams.get("kind");

  // Strictly trade/strategy-scoped evidence only. Global media library is not supported.
  if (!tradeId && !strategyId) {
    return bad("tradeId or strategyId is required to access evidence attachments.");
  }

  const where: any = { userId: user.id };
  if (tradeId) where.tradeId = tradeId;
  if (strategyId) where.strategyId = strategyId;
  if (kind) where.kind = kind;
  const items = await db.tradeMedia.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: { annotations: true },
  });
  // Inline the signed URL into each item so the client doesn't have to make
  // N+1 follow-up GET /api/media/[id] requests just to render thumbnails.
  // The signed token is short-lived (15 min) but matches the typical view
  // session length; re-fetching the list refreshes them as needed.
  const withUrls = await Promise.all(items.map(async (m) => ({ ...m, url: await buildSignedUrl(m.storedPath) })));
  return ok({ items: withUrls });
}

export async function POST(req: NextRequest) {
  let user;
  try { user = await requireUser(); } catch (e) { return toApiError(e); }
  await ensureStorage();
  const formData = await req.formData();
  const file = formData.get("file") as File | null;
  const tradeId = (formData.get("tradeId") as string | null) ?? null;
  const strategyId = (formData.get("strategyId") as string | null) ?? null;
  const stage = (formData.get("stage") as string | null) ?? null;
  const timeframe = (formData.get("timeframe") as string | null) ?? null;
  const caption = (formData.get("caption") as string | null) ?? null;

  if (!file) return bad("File is required");
  if (file.size <= 0) return bad("Selected file is empty.");

  // Validate ownership of parent when provided.
  // Note: tradeId is null during new trade creation (staged upload).
  // Once the trade record is created, the client attaches it via PATCH /api/media/[id].
  if (tradeId) {
    const trade = await db.trade.findFirst({ where: { id: tradeId, userId: user.id } });
    if (!trade) return bad("Trade not found or not owned by user");
  }
  if (strategyId) {
    const strat = await db.strategy.findFirst({ where: { id: strategyId, userId: user.id } });
    if (!strat) return bad("Strategy not found or not owned by user");
  }

  // Validate MIME/size (spec section 104)
  const isImage = isAllowedImageMime(file.type);
  const isVideo = isAllowedVideoMime(file.type);
  if (!isImage && !isVideo) return bad("Unsupported file type. Allowed: PNG, JPEG, WebP, GIF, MP4, WebM, MOV.");
  const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
  if (file.size > maxBytes) {
    return bad(`File too large. Max ${isImage ? "20 MB" : "500 MB"}.`);
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  const storedPath = await saveUpload(user.id, file.name, buffer, isImage ? "images" : "videos", file.type);

  const media = await db.tradeMedia.create({
    data: {
      userId: user.id,
      tradeId,
      strategyId,
      kind: isImage ? "image" : "video",
      stage: stage && stage.trim() ? stage.trim() : null,
      timeframe: timeframe && timeframe.trim() ? timeframe.trim() : null,
      filename: file.name,
      storedPath,
      mimeType: file.type,
      sizeBytes: file.size,
      uploadStatus: "ready",
      caption: caption && caption.trim() ? caption.trim() : null,
    },
    include: { annotations: true },
  });
  await audit("media.uploaded", "trade_media", media.id, { kind: media.kind });
  if (tradeId) {
    invalidateCache(`trade:${user.id}:${tradeId}`);
  }
  return ok({ ...media, url: await buildSignedUrl(media.storedPath) });
}
