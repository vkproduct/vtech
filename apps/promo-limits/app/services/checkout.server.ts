/**
 * The light check called by the checkout extension as soon as the buyer enters
 * an email or phone. Same rules as the validation function, plus the refusal log.
 */
import db from "../db.server";
import { normalizeCustomerId, normalizeEmail, normalizePhone, callingCodeFor } from "../lib/identity";
import { evaluate, langOf, refusalMessage, type Buyer } from "../lib/rules";
import { buildLimitConfig, parseTags } from "../lib/usage";
import { getSettings } from "./store.server";

export interface CheckRequest {
  codes: string[];
  email?: string | null;
  phone?: string | null;
  customerId?: string | null;
  language?: string | null;
}

export interface CheckRefusal {
  code: string;
  reason: "limit" | "audience";
  message: string;
}

/** Same buyer, code and reason within this window is logged once. */
const DEDUPE_MS = 10 * 60 * 1000;

export async function checkBuyer(
  shop: string,
  req: CheckRequest,
  loadTags: (customerId: string) => Promise<string[]>,
): Promise<CheckRefusal[]> {
  const wanted = new Set(req.codes.map((c) => c.trim().toLowerCase()).filter(Boolean));
  if (!wanted.size) return [];
  const coupons = (await db.managedCoupon.findMany({ where: { shop, enabled: true } })).filter((c) =>
    wanted.has(c.code.toLowerCase()),
  );
  if (!coupons.length) return [];

  const settings = await getSettings(shop);
  const cc = callingCodeFor(settings.countryCode);
  const customerId = normalizeCustomerId(req.customerId ?? null);
  const needsTags = coupons.some((c) => c.audienceMode !== "all" && parseTags(c.audienceTags).length);
  const tags = customerId && needsTags ? await loadTags(customerId).catch(() => []) : [];
  const buyer: Buyer = { customerId, email: req.email ?? null, phone: req.phone ?? null, tags, loggedIn: !!customerId };
  const lang = langOf(req.language);

  const out: CheckRefusal[] = [];
  for (const c of coupons) {
    const rows = await db.couponUsage.findMany({
      where: { couponId: c.id, active: true },
      select: { customerId: true, email: true, phone: true, active: true },
    });
    const { config } = buildLimitConfig(c, rows, settings.countryCode);
    const verdict = evaluate(config, buyer);
    if (verdict.ok) continue;
    out.push({ code: c.code, reason: verdict.reason, message: refusalMessage(lang, verdict.reason, c.code, c.usageLimit) });
    await logRefusal(shop, c.id, c.code, verdict.reason, {
      email: normalizeEmail(req.email ?? null),
      phone: normalizePhone(req.phone ?? null, cc),
      customerId,
    });
  }
  return out;
}

export async function logRefusal(
  shop: string,
  couponId: string | null,
  code: string,
  reason: string,
  who: { email: string | null; phone: string | null; customerId: string | null },
): Promise<void> {
  const recent = await db.refusal.findFirst({
    where: {
      shop,
      code,
      reason,
      email: who.email,
      phone: who.phone,
      customerId: who.customerId,
      createdAt: { gte: new Date(Date.now() - DEDUPE_MS) },
    },
  });
  if (recent) return;
  await db.refusal.create({ data: { shop, couponId, code, reason, ...who } });
}
