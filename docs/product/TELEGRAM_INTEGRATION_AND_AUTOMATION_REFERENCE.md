# AlphaPips — Telegram Integration & Automation Reference

**Components:** `src/components/telegram/telegram-post-composer.tsx` · `src/components/telegram/trade-telegram-composer-dialog.tsx` · `src/components/views/trade-form-view.tsx` · `src/components/settings/telegram-settings-tab.tsx`  
**Backend:** `src/lib/telegram/delivery-engine.ts` · `src/lib/telegram/formatter.ts` · `src/lib/telegram/bot-api.ts` · `src/lib/telegram/encryption.ts`

---

## 1. Where Capabilities Live

- **Inside New Trade / Edit Trade (`src/components/views/trade-form-view.tsx`)**:
  - Unified `#publish-telegram-toggle` (`Post this trade to Telegram`) in Quick Entry and Advanced Mode Step 5 (`review`).
  - Inline `TelegramPostComposer` with blank default box, optional starter & user-saved templates (`Manage Templates` via `/api/telegram/templates`), `{{placeholder}}` insertion, `Plain Text` / `Telegram HTML` mode, live formatted preview, and per-post screenshot selection/reordering.
- **Inside Trade Detail / Trades Log (`TradeTelegramComposerDialog`)**:
  - Post-save composition/republishing for saved trades sharing the exact same `TelegramPostComposer` component.
- **Inside Settings → Telegram (`src/components/settings/telegram-settings-tab.tsx`)**:
  - Bot Connection (AES-256-GCM encrypted token), Channel Verification, Webhook Diagnostics, Trade Publishing behavior switches, Trading To-Do Reminders, Daily Major Economic News Alerts, and Delivery History & Outbox.
  - *(Note: Standalone `Advanced Message Templates & Album Publishing` and bottom template management panels were removed from Settings.)*

---

## 2. Save-Then-Publish Workflow

```mermaid
sequenceDiagram
  participant UI as TradeFormView
  participant API as POST /api/trades (or PATCH)
  participant DB as PostgreSQL (Prisma)
  participant Engine as persistAndQueueTradeTelegramPost
  participant TG as Telegram Bot API

  UI->>API: Validate & submit trade + publishToTelegram + telegramPost
  API->>DB: 1. Persist Trade + Executions + Targets
  API->>DB: 2. Link body.mediaIds to tradeId
  API->>Engine: 3. Run after persistence (non-fatal)
  alt isDraft == true or publishToTelegram == false
    Engine-->>API: skipped_draft / skipped_disabled (no delivery queued)
  else Channel not verified
    Engine->>DB: Save TelegramTradePost (status: failed)
    Engine-->>API: not_connected (trade remains saved)
  else Connected & Verified
    Engine->>DB: Resolve {{placeholders}} from saved Trade & upsert TelegramTradePost
    Engine->>DB: Queue TelegramDelivery (idempotent requestId)
    Engine->>TG: processDueJobs() -> sendMessage / sendPhoto / sendMediaGroup
    Engine-->>API: published / partial_failed / queued / failed
  end
  API-->>UI: { ...trade, telegramStatus }
```

---

## 3. Formatting, Placeholders & Multi-Image Rules

- **Open Trade Guard**: `buildTradePlaceholderValues` (`src/lib/telegram/formatter.ts`) leaves `net_pnl`, `r_multiple`, and `closed_at` empty (`""`) for `open`, `planned`, and `cancelled` trades instead of fabricating `$0.00` or `0R`.
- **Media Exclusion Safety**: Unchecking a screenshot in `TelegramPostComposer` only excludes it from `selectedMediaIds` (`TelegramTradePost.selectedMediaIdsJson`); the `TradeMedia` row and Supabase object remain untouched on the trade.
- **Album Chunking & Long Captions**:
  - `1` image: `sendPhoto` (caption `<= 1024`, or reply `sendMessage` if `> 1024`).
  - `2–10` images: `sendMediaGroup` (caption on item 0 if `<= 1024`, else reply `sendMessage`).
  - `11+` images: `chunkArray(..., 10)` sends sequential albums/photos chained by `reply_to_message_id`, plus companion text message if `> 1024` chars.
- **Partial / Full Failure Safety**: Trade creation/updates **never roll back** if Telegram is disconnected or rejects a payload; failures surface in `telegramStatus` and `TelegramDelivery` / `TelegramTradePost` for retry.
