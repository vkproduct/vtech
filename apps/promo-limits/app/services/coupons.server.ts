/**
 * Managing coupons: enabling the app on a store coupon, "own discount" mode,
 * the usage log and keeping the checkout functions' data in sync.
 */
import db from "../db.server";
import type { ManagedCoupon } from "@prisma/client";
import type { AdminGraphql } from "./admin-api.server";
import {
  createAppDiscount,
  createValidation,
  deleteCodeDiscount,
  deleteMetafields,
  getCodeDiscount,
  getValidation,
  ordersWithCode,
  renameNativeDiscount,
  setDiscountActive,
  setMetafields,
  type StoreDiscount,
} from "./shopify-data.server";
import { getSettings } from "./store.server";
import { buildDiscountConfig, buildLimitConfig, parseCategories, parseTags, usesCode, type OrderFacts } from "../lib/usage";

/** Where the checkout functions read this coupon's settings from. */
export function ownerOf(c: Pick<ManagedCoupon, "mode" | "appDiscountId" | "nativeId">): string {
  return c.mode === "own" && c.appDiscountId ? c.appDiscountId : c.nativeId;
}

/** Saved state of a store discount before "own discount" mode paused it. */
export interface OriginalSnapshot {
  type: string;
  code: string;
  title: string;
  status: string;
}

export function pausedCode(code: string): string {
  return `${code}-PAUSED-PL`;
}

export function pausedTitle(title: string, code: string): string {
  return `${title} [paused by Promo Limits, code ${code}]`;
}

// ---------------------------------------------------------------------------
// Usage log
// ---------------------------------------------------------------------------

/**
 * Records one order for every managed coupon of the shop: an order that uses
 * the code counts unless it is cancelled; if the code is no longer on the
 * order (edited) or the order is cancelled, its row stops counting.
 * Returns the ids of coupons whose usage changed.
 */
export async function recordOrder(shop: string, facts: OrderFacts, only?: ManagedCoupon[]): Promise<string[]> {
  const coupons = only ?? (await db.managedCoupon.findMany({ where: { shop, enabled: true } }));
  const changed: string[] = [];
  for (const c of coupons) {
    const uses = usesCode(facts, c.code);
    const existing = await db.couponUsage.findUnique({ where: { couponId_orderId: { couponId: c.id, orderId: facts.orderId } } });
    if (!uses && !existing) continue;
    const active = uses && !facts.cancelled;
    const data = {
      orderName: facts.name,
      customerId: facts.customerId,
      email: facts.email,
      phone: facts.phone,
      active,
      orderedAt: facts.orderedAt,
    };
    if (existing) {
      const same =
        existing.active === active &&
        existing.email === facts.email &&
        existing.phone === facts.phone &&
        existing.customerId === facts.customerId;
      if (same) continue;
      await db.couponUsage.update({ where: { id: existing.id }, data });
    } else {
      await db.couponUsage.create({ data: { shop, couponId: c.id, orderId: facts.orderId, ...data } });
    }
    changed.push(c.id);
  }
  return changed;
}

/** orders/delete: a deleted order no longer counts. */
export async function forgetOrder(shop: string, orderId: string): Promise<string[]> {
  const rows = await db.couponUsage.findMany({ where: { shop, orderId, active: true } });
  if (!rows.length) return [];
  await db.couponUsage.updateMany({ where: { shop, orderId }, data: { active: false } });
  return [...new Set(rows.map((r) => r.couponId))];
}

/** Fills the usage log from existing orders with the code. */
export async function backfill(admin: AdminGraphql, coupon: ManagedCoupon): Promise<number> {
  const settings = await getSettings(coupon.shop);
  let count = 0;
  for await (const page of ordersWithCode(admin, coupon.code, settings.countryCode)) {
    for (const facts of page) {
      await recordOrder(coupon.shop, facts, [coupon]);
      if (usesCode(facts, coupon.code) && !facts.cancelled) count++;
    }
  }
  await db.managedCoupon.update({ where: { id: coupon.id }, data: { backfilledAt: new Date(), backfillCount: count } });
  return count;
}

// ---------------------------------------------------------------------------
// Sync to Shopify
// ---------------------------------------------------------------------------

/** Writes the coupon's limit config (and own-discount config) to its discount metafields. */
export async function syncCoupon(admin: AdminGraphql, couponId: string): Promise<void> {
  const coupon = await db.managedCoupon.findUnique({ where: { id: couponId } });
  if (!coupon || !coupon.enabled) return;
  const settings = await getSettings(coupon.shop);
  const rows = await db.couponUsage.findMany({
    where: { couponId, active: true },
    select: { customerId: true, email: true, phone: true, active: true },
  });
  const { config, blockedCount, truncated } = buildLimitConfig(coupon, rows, settings.countryCode);
  try {
    const values: Record<string, unknown> = { config };
    if (coupon.mode === "own" && coupon.appDiscountId) {
      values.discount = buildDiscountConfig(coupon);
      values.vars = { collectionIds: parseCategories(coupon.categories).map((c) => c.id) };
    }
    await setMetafields(admin, ownerOf(coupon), values);
    await db.managedCoupon.update({
      where: { id: couponId },
      data: { syncedAt: new Date(), syncError: truncated ? "truncated" : null, blockedCount },
    });
  } catch (err) {
    await db.managedCoupon.update({ where: { id: couponId }, data: { syncError: (err as Error).message } });
    throw err;
  }
}

export async function syncMany(admin: AdminGraphql, couponIds: string[]): Promise<void> {
  for (const id of new Set(couponIds)) {
    try {
      await syncCoupon(admin, id);
    } catch (err) {
      console.error("[promo-limits] sync failed", id, err);
    }
  }
}

/**
 * Makes sure the checkout validation exists and knows every audience tag in use.
 * Returns an error message to show in the admin, or null.
 */
export async function ensureValidation(admin: AdminGraphql, shop: string, title = "Promo Limits"): Promise<string | null> {
  const settings = await getSettings(shop);
  try {
    let id = settings.validationId;
    if (id) {
      const v = await getValidation(admin, id);
      if (!v) id = null;
      else if (!v.enabled) {
        await db.shopSettings.update({ where: { shop }, data: { validationError: "disabled" } });
        return "disabled";
      }
    }
    if (!id) id = await createValidation(admin, title);
    const coupons = await db.managedCoupon.findMany({ where: { shop, enabled: true }, select: { audienceTags: true } });
    const audienceTags = [...new Set(coupons.flatMap((c) => parseTags(c.audienceTags)))].sort();
    await setMetafields(admin, id, { vars: { audienceTags } });
    await db.shopSettings.update({ where: { shop }, data: { validationId: id, validationError: null } });
    return null;
  } catch (err) {
    const message = (err as Error).message;
    await db.shopSettings.update({ where: { shop }, data: { validationError: message } });
    return message;
  }
}

// ---------------------------------------------------------------------------
// Enabling, modes, disabling
// ---------------------------------------------------------------------------

export async function enableOnDiscount(admin: AdminGraphql, shop: string, discountId: string): Promise<ManagedCoupon> {
  const d = await getCodeDiscount(admin, discountId);
  if (!d) throw new Error("not_found");
  if (d.isApp) throw new Error("app_discount");
  const existing = await db.managedCoupon.findUnique({ where: { shop_nativeId: { shop, nativeId: d.id } } });
  const coupon = existing
    ? await db.managedCoupon.update({
        where: { id: existing.id },
        data: { enabled: true, code: d.code, title: d.title, discountType: d.type },
      })
    : await db.managedCoupon.create({
        data: { shop, nativeId: d.id, code: d.code, title: d.title, discountType: d.type },
      });
  await backfill(admin, coupon);
  await syncCoupon(admin, coupon.id);
  await ensureValidation(admin, shop);
  return (await db.managedCoupon.findUnique({ where: { id: coupon.id } }))!;
}

/**
 * "Own discount": the store's discount is paused (code renamed, deactivated,
 * everything else untouched) and an app discount with the same code gives
 * percent off by collection. Restoring reverts exactly those changes.
 */
export async function switchToOwn(admin: AdminGraphql, coupon: ManagedCoupon): Promise<void> {
  if (coupon.mode === "own" && coupon.appDiscountId) return;
  const d = await getCodeDiscount(admin, coupon.nativeId);
  if (!d) throw new Error("not_found");
  const original: OriginalSnapshot = { type: d.type, code: d.code, title: d.title, status: d.status };
  // Save first, so a crash half-way can still be restored.
  await db.managedCoupon.update({ where: { id: coupon.id }, data: { original: JSON.stringify(original) } });

  await renameNativeDiscount(admin, d.type, d.id, pausedCode(d.code), pausedTitle(d.title, d.code));
  try {
    if (d.status !== "EXPIRED") await setDiscountActive(admin, d.id, false);
    await deleteMetafields(admin, d.id, ["config"]).catch(() => undefined);
    const settings = await getSettings(coupon.shop);
    const rows = await db.couponUsage.findMany({ where: { couponId: coupon.id, active: true } });
    const own = { ...coupon, mode: "own" };
    const appDiscountId = await createAppDiscount(admin, {
      code: d.code,
      title: d.title,
      startsAt: d.startsAt,
      endsAt: d.endsAt,
      usageLimit: d.usageLimit,
      combinesWith: d.combinesWith,
      metafields: {
        config: buildLimitConfig(own, rows, settings.countryCode).config,
        discount: buildDiscountConfig(own),
        vars: { collectionIds: parseCategories(coupon.categories).map((c) => c.id) },
      },
    });
    await db.managedCoupon.update({ where: { id: coupon.id }, data: { mode: "own", appDiscountId, code: d.code } });
  } catch (err) {
    await restoreNative(admin, { ...coupon, original: JSON.stringify(original) }).catch((e) =>
      console.error("[promo-limits] rollback failed", e),
    );
    throw err;
  }
}

/** Removes the app discount and gives the store's discount back its code, title and status. */
export async function restoreNative(admin: AdminGraphql, coupon: ManagedCoupon): Promise<void> {
  if (coupon.appDiscountId) await deleteCodeDiscount(admin, coupon.appDiscountId);
  if (coupon.original) {
    const o = JSON.parse(coupon.original) as OriginalSnapshot;
    await renameNativeDiscount(admin, o.type, coupon.nativeId, o.code, o.title);
    if (o.status === "ACTIVE" || o.status === "SCHEDULED") await setDiscountActive(admin, coupon.nativeId, true);
  }
  await db.managedCoupon.update({
    where: { id: coupon.id },
    data: { mode: "limit", appDiscountId: null, original: null },
  });
}

/** Turns the app off for a coupon: the store's discount works exactly as before. */
export async function disableCoupon(admin: AdminGraphql, coupon: ManagedCoupon): Promise<void> {
  if (coupon.mode === "own" || coupon.original) await restoreNative(admin, coupon);
  await deleteMetafields(admin, coupon.nativeId, ["config"]).catch(() => undefined);
  await db.managedCoupon.update({ where: { id: coupon.id }, data: { enabled: false } });
  await ensureValidation(admin, coupon.shop);
}

export async function deleteCoupon(admin: AdminGraphql, coupon: ManagedCoupon): Promise<void> {
  await disableCoupon(admin, coupon);
  await db.managedCoupon.delete({ where: { id: coupon.id } });
}

export type { StoreDiscount };
