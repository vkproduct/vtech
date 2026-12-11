/**
 * Pure helpers that turn the usage log into what the checkout functions need.
 */
import {
  callingCodeFor,
  HASH_WIDTH,
  identityHash,
  identityKeys,
  normalizeCustomerId,
  normalizeEmail,
  normalizePhone,
} from "./identity";
import type { AudienceMode, DiscountConfig, LimitConfig } from "./rules";

/** What we keep from an order, whether it came from a webhook or from a backfill query. */
export interface OrderFacts {
  orderId: string;
  name: string;
  codes: string[];
  customerId: string | null;
  email: string | null;
  phone: string | null;
  cancelled: boolean;
  orderedAt: Date;
}

export interface UsageRow {
  customerId: string | null;
  email: string | null;
  phone: string | null;
  active: boolean;
}

/**
 * Upper bound for the packed hash list in the discount metafield. Shopify passes
 * function inputs up to a limited size, so we stay well below it (~7,500 buyers' identities).
 */
export const MAX_BLOCKED_CHARS = 60_000;

/* eslint-disable @typescript-eslint/no-explicit-any -- raw webhook JSON */
/** Orders webhook payload (REST shape) → OrderFacts. */
export function factsFromWebhook(p: any, shopCountry: string): OrderFacts {
  const country =
    p?.billing_address?.country_code || p?.shipping_address?.country_code || shopCountry;
  const cc = callingCodeFor(country);
  const rawEmail = p?.email || p?.contact_email || p?.customer?.email || null;
  const rawPhone =
    p?.phone || p?.customer?.phone || p?.billing_address?.phone || p?.shipping_address?.phone || null;
  return {
    orderId: p?.admin_graphql_api_id || `gid://shopify/Order/${p?.id}`,
    name: String(p?.name ?? ""),
    codes: Array.isArray(p?.discount_codes)
      ? p.discount_codes.map((d: any) => String(d?.code ?? "")).filter(Boolean)
      : [],
    customerId: normalizeCustomerId(p?.customer?.id),
    email: normalizeEmail(rawEmail),
    phone: normalizePhone(rawPhone, cc),
    cancelled: !!p?.cancelled_at,
    orderedAt: p?.created_at ? new Date(p.created_at) : new Date(),
  };
}

/** Admin GraphQL order node (backfill) → OrderFacts. */
export function factsFromGraphql(o: any, shopCountry: string): OrderFacts {
  const country = o?.billingAddress?.countryCodeV2 || o?.shippingAddress?.countryCodeV2 || shopCountry;
  const cc = callingCodeFor(country);
  const rawPhone = o?.phone || o?.customer?.defaultPhoneNumber?.phoneNumber || o?.billingAddress?.phone || o?.shippingAddress?.phone || null;
  return {
    orderId: String(o?.id),
    name: String(o?.name ?? ""),
    codes: Array.isArray(o?.discountCodes) ? o.discountCodes.map(String) : [],
    customerId: normalizeCustomerId(o?.customer?.id),
    email: normalizeEmail(o?.email || o?.customer?.defaultEmailAddress?.emailAddress || null),
    phone: normalizePhone(rawPhone, cc),
    cancelled: !!o?.cancelledAt,
    orderedAt: o?.createdAt ? new Date(o.createdAt) : new Date(),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export function usesCode(facts: Pick<OrderFacts, "codes">, code: string): boolean {
  const c = code.trim().toLowerCase();
  return facts.codes.some((x) => x.trim().toLowerCase() === c);
}

/** Number of active orders per identity key. */
export function countByIdentity(rows: UsageRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (!r.active) continue;
    // One order counts once per key even if e.g. email and customer point to the same person.
    for (const key of new Set(identityKeys(r))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Packed hashes of identities that reached the limit (sorted, de-duplicated). */
export function blockedHashes(rows: UsageRow[], limit: number): string[] {
  if (limit <= 0) return [];
  const out = new Set<string>();
  for (const [key, n] of countByIdentity(rows)) if (n >= limit) out.add(identityHash(key));
  return [...out].sort();
}

export interface CouponLike {
  code: string;
  usageLimit: number;
  audienceMode: string;
  audienceTags: string;
  orderPercent: string;
  categories: string;
  excludeOnSale: boolean;
}

export function parseTags(json: string): string[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export interface Category {
  id: string;
  title: string;
  percent: number;
}

export function parseCategories(json: string): Category[] {
  try {
    const v = JSON.parse(json);
    if (!Array.isArray(v)) return [];
    return v
      .filter((c) => c && typeof c.id === "string")
      .map((c) => ({ id: c.id, title: String(c.title ?? ""), percent: clampPercent(c.percent) }));
  } catch {
    return [];
  }
}

export function clampPercent(x: unknown): number {
  const n = Number(String(x ?? "").replace(",", "."));
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n * 100) / 100));
}

export function audienceOf(mode: string): AudienceMode {
  return mode === "only" || mode === "except" ? mode : "all";
}

export function buildLimitConfig(
  coupon: CouponLike,
  rows: UsageRow[],
  shopCountry: string,
): { config: LimitConfig; blockedCount: number; truncated: boolean } {
  let hashes = blockedHashes(rows, coupon.usageLimit);
  const max = Math.floor(MAX_BLOCKED_CHARS / HASH_WIDTH);
  const truncated = hashes.length > max;
  if (truncated) hashes = hashes.slice(0, max);
  return {
    config: {
      v: 1,
      code: coupon.code,
      limit: Math.max(0, coupon.usageLimit),
      audience: audienceOf(coupon.audienceMode),
      tags: parseTags(coupon.audienceTags),
      blocked: hashes.join(""),
      cc: callingCodeFor(shopCountry),
    },
    blockedCount: hashes.length,
    truncated,
  };
}

export function buildDiscountConfig(coupon: CouponLike): DiscountConfig {
  return {
    v: 1,
    code: coupon.code,
    orderPercent: clampPercent(coupon.orderPercent),
    categories: parseCategories(coupon.categories).map((c) => ({ id: c.id, percent: c.percent })),
    excludeOnSale: coupon.excludeOnSale,
  };
}
