# AlphaPips — File Storage & Media Reference

**Storage Service:** `src/lib/storage.ts` · **Bucket:** Supabase Storage (`media`, private bucket)

---

## 1. Upload & Validation Architecture

- **Endpoints**:
  - Trade attachments: `POST /api/media` (`src/app/api/media/route.ts`)
  - Economic Calendar screenshots: `POST /api/economic-calendar/batches`
- **Accepted Types & Limits** (`src/lib/storage.ts`):
  - Images (`MAX_IMAGE_BYTES = 20 MB`): `image/png`, `image/jpeg`, `image/webp`, `image/gif`.
  - Videos (`MAX_VIDEO_BYTES = 500 MB`): `video/mp4`, `video/webm`, `video/quicktime`.
- **Security**: Magic-byte binary inspection (`validateScreenshotMagicBytes` in `src/lib/economic-calendar-ocr.ts` and media route validation) prevents spoofed extensions.

---

## 2. Storage Key Conventions & Access Control

- **Path Format**: `${userId}/${subdir}/${uuid}-${sanitizedFilename}`
- **Private Bucket + Signed URLs**: `BUCKET_NAME = "media"` is non-public. `GET /api/media/[id]` and `GET /api/economic-calendar/screenshots/[id]` check `userId` ownership before calling `buildSignedUrl(storedPath)` (`SIGNED_URL_TTL = 900s` / 15 minutes).

---

## 3. Annotations, Backups & Telegram Multi-Image Publishing

- **Annotations**: Stored in `MediaAnnotation` (`payloadJson`) linked to `TradeMedia.id` and rendered by `ImageAnnotator` / `ImageViewer`.
- **Telegram Composer Selection**: Excluding a screenshot in `TelegramPostComposer` omits its ID from `TelegramTradePost.selectedMediaIdsJson` without deleting the `TradeMedia` row or Supabase object. During delivery, `delivery-engine.ts` reads buffers via `readStored()` / filesystem fallback and chunks into 10-photo `sendMediaGroup` albums.
- **Deletion & Retry**: `deleteStored()` removes objects from Supabase Storage. During `deleteAllUserData` (`src/lib/user-data-deletion.ts`), any failed external object deletion is queued in `StorageCleanupJob` (`status`, `attempts`, `lastError`) for later cleanup retry.
