import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ok, bad, notFound, toApiError, parseJson } from "@/lib/api";
import {
  ensureUserRulebookTemplates,
  serializeTemplateRow,
} from "@/lib/prop-rules/service";
import {
  extractCandidateRulesFromText,
  instantiateRulebookFromTemplate,
} from "@/lib/prop-rules/templates";

export async function GET(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const templates = await ensureUserRulebookTemplates(user.id);
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug");
  const sizeCentsParam = url.searchParams.get("accountSizeCents");

  if (slug) {
    const tpl = templates.find((t) => t.slug === slug || t.id === slug);
    if (!tpl) return notFound("Template not found");

    const accountSizeCents = sizeCentsParam ? Number(sizeCentsParam) : 1000000;
    const addonsParam = url.searchParams.get("addons");
    const selectedAddonKeys = addonsParam ? addonsParam.split(",").filter(Boolean) : [];
    const preview = instantiateRulebookFromTemplate(tpl, {
      accountSizeCents: Number.isFinite(accountSizeCents) && accountSizeCents > 0 ? accountSizeCents : 1000000,
      selectedAddonKeys,
    });
    return ok({ template: tpl, preview });
  }

  return ok({ items: templates });
}

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson(req);
  if (!body) return bad("Invalid JSON body");

  // Mode 1: Guided text extraction for preview/review
  if (body.action === "extract_text") {
    const rawText = typeof body.text === "string" ? body.text : "";
    if (!rawText.trim()) return bad("Rulebook text is required for extraction.");
    const result = extractCandidateRulesFromText(rawText);
    return ok(result);
  }

  // Mode 2: Duplicate existing template into editable custom template
  if (body.action === "duplicate") {
    await ensureUserRulebookTemplates(user.id);
    const source = await db.propRulebookTemplate.findFirst({
      where: {
        userId: user.id,
        OR: [{ id: String(body.sourceId || "") }, { slug: String(body.sourceSlug || "") }],
      },
    });
    if (!source) return notFound("Source template not found");

    const newSlug = `${source.slug}-custom-${Date.now()}`;
    const created = await db.propRulebookTemplate.create({
      data: {
        userId: user.id,
        slug: newSlug,
        name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : `${source.name} (Copy)`,
        propFirm: typeof body.propFirm === "string" && body.propFirm.trim() ? body.propFirm.trim() : source.propFirm,
        accountModel: source.accountModel,
        description: source.description,
        sourceLabel: "Duplicated & Editable User Template",
        sourceUrl: source.sourceUrl,
        isBuiltIn: false,
        defaultCurrency: source.defaultCurrency,
        supportedTiersJson: source.supportedTiersJson,
        addonsJson: source.addonsJson,
        phasesJson: source.phasesJson,
        rulesJson: source.rulesJson,
        payoutConfigJson: source.payoutConfigJson,
        unresolvedItemsJson: source.unresolvedItemsJson,
        sourceText: source.sourceText,
        lastReviewedAt: new Date(),
      },
    });
    return ok({ template: serializeTemplateRow(created) }, 201);
  }

  // Mode 3: Create brand-new custom firm/program template
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const propFirm = typeof body.propFirm === "string" ? body.propFirm.trim() : "";
  if (!name || !propFirm) return bad("name and propFirm are required");

  const slug =
    typeof body.slug === "string" && body.slug.trim()
      ? body.slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-")
      : `${propFirm.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now()}`;

  const existing = await db.propRulebookTemplate.findUnique({
    where: { userId_slug: { userId: user.id, slug } },
  });
  if (existing) return bad(`Template slug "${slug}" already exists.`);

  const created = await db.propRulebookTemplate.create({
    data: {
      userId: user.id,
      slug,
      name,
      propFirm,
      accountModel: body.accountModel || "two_step",
      description: typeof body.description === "string" ? body.description : "",
      sourceLabel: typeof body.sourceLabel === "string" ? body.sourceLabel : "User Custom Rulebook",
      sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : null,
      isBuiltIn: false,
      defaultCurrency: body.defaultCurrency || "USD",
      supportedTiersJson: JSON.stringify(Array.isArray(body.supportedTiers) ? body.supportedTiers : []),
      addonsJson: JSON.stringify(Array.isArray(body.addons) ? body.addons : []),
      phasesJson: JSON.stringify(Array.isArray(body.phases) ? body.phases : []),
      rulesJson: JSON.stringify(Array.isArray(body.rules) ? body.rules : []),
      payoutConfigJson: JSON.stringify(body.payoutConfig || {}),
      unresolvedItemsJson: JSON.stringify(Array.isArray(body.unresolvedItems) ? body.unresolvedItems : []),
      sourceText: typeof body.sourceText === "string" ? body.sourceText : null,
      lastReviewedAt: new Date(),
    },
  });

  return ok({ template: serializeTemplateRow(created) }, 201);
}

export async function PATCH(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const body = await parseJson(req);
  if (!body || !body.id) return bad("Template id is required");

  const existing = await db.propRulebookTemplate.findFirst({
    where: { id: String(body.id), userId: user.id },
  });
  if (!existing) return notFound("Template not found");

  const updated = await db.propRulebookTemplate.update({
    where: { id: existing.id },
    data: {
      ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
      ...(typeof body.propFirm === "string" && body.propFirm.trim() ? { propFirm: body.propFirm.trim() } : {}),
      ...(typeof body.accountModel === "string" ? { accountModel: body.accountModel } : {}),
      ...(typeof body.description === "string" ? { description: body.description } : {}),
      ...(typeof body.sourceLabel === "string" ? { sourceLabel: body.sourceLabel } : {}),
      ...(Array.isArray(body.supportedTiers) ? { supportedTiersJson: JSON.stringify(body.supportedTiers) } : {}),
      ...(Array.isArray(body.addons) ? { addonsJson: JSON.stringify(body.addons) } : {}),
      ...(Array.isArray(body.phases) ? { phasesJson: JSON.stringify(body.phases) } : {}),
      ...(Array.isArray(body.rules) ? { rulesJson: JSON.stringify(body.rules) } : {}),
      ...(body.payoutConfig && typeof body.payoutConfig === "object"
        ? { payoutConfigJson: JSON.stringify(body.payoutConfig) }
        : {}),
      ...(Array.isArray(body.unresolvedItems)
        ? { unresolvedItemsJson: JSON.stringify(body.unresolvedItems) }
        : {}),
      ...(typeof body.sourceText === "string" ? { sourceText: body.sourceText } : {}),
      lastReviewedAt: new Date(),
    },
  });

  return ok({ template: serializeTemplateRow(updated) });
}

export async function DELETE(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (e) {
    return toApiError(e);
  }

  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  if (!id) return bad("Template id is required");

  const existing = await db.propRulebookTemplate.findFirst({
    where: { id, userId: user.id },
  });
  if (!existing) return notFound("Template not found");
  if (existing.isBuiltIn) {
    return bad("Built-in starter templates cannot be deleted (you can edit or duplicate them instead).");
  }

  await db.propRulebookTemplate.delete({ where: { id: existing.id } });
  return ok({ deleted: true, id: existing.id });
}
