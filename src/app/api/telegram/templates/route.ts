import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";

export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const items = await db.telegramCustomTemplate.findMany({
    where: { userId: user.id },
    orderBy: [{ updatedAt: "desc" }],
  });

  return ok({ items });
}

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson<Record<string, unknown>>(req);
  if (!body) return bad("Invalid JSON body");

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const category = typeof body.category === "string" ? body.category.trim() || "custom" : "custom";
  const content = typeof body.content === "string" ? body.content : "";

  if (!name) return bad("Template name is required.");
  if (name.length > 80) return bad("Template name must be 80 characters or fewer.");
  if (!content.trim()) return bad("Template content cannot be empty.");

  const item = await db.telegramCustomTemplate.create({
    data: {
      userId: user.id,
      name,
      category,
      content,
    },
  });
  return ok({ item });
}

export async function PATCH(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson<Record<string, unknown>>(req);
  if (!body || typeof body.id !== "string") return bad("Template id is required.");

  const existing = await db.telegramCustomTemplate.findFirst({
    where: { id: body.id, userId: user.id },
  });
  if (!existing) return notFound("Template not found.");

  const updates: Record<string, unknown> = {};
  if (typeof body.name === "string") {
    const clean = body.name.trim();
    if (!clean) return bad("Template name cannot be empty.");
    updates.name = clean.slice(0, 80);
  }
  if (typeof body.category === "string") {
    updates.category = body.category.trim() || "custom";
  }
  if (typeof body.content === "string") {
    if (!body.content.trim()) return bad("Template content cannot be empty.");
    updates.content = body.content;
  }

  const item = await db.telegramCustomTemplate.update({
    where: { id: existing.id },
    data: updates,
  });
  return ok({ item });
}

export async function DELETE(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const url = new URL(req.url);
  const queryId = url.searchParams.get("id");
  const body = queryId ? null : await parseJson<Record<string, unknown>>(req).catch(() => null);
  const id = queryId || (typeof body?.id === "string" ? body.id : "");
  if (!id) return bad("Template id is required.");

  const deleted = await db.telegramCustomTemplate.deleteMany({
    where: { id, userId: user.id },
  });
  if (deleted.count === 0) return notFound("Template not found.");

  return ok({ deleted: true });
}
