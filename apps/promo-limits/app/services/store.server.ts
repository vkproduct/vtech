import db from "../db.server";
import { normalizeCustomerId, normalizeEmail, normalizePhone, callingCodeFor } from "../lib/identity";

export async function getSettings(shop: string) {
  return db.shopSettings.upsert({ where: { shop }, create: { shop }, update: {} });
}

export async function listCoupons(shop: string) {
  return db.managedCoupon.findMany({ where: { shop }, orderBy: { createdAt: "desc" } });
}

export async function getCoupon(shop: string, id: string) {
  return db.managedCoupon.findFirst({ where: { shop, id } });
}

/** Removes everything we store for a shop (shop/redact compliance webhook). */
export async function purgeShop(shop: string) {
  await db.$transaction([
    db.refusal.deleteMany({ where: { shop } }),
    db.couponUsage.deleteMany({ where: { shop } }),
    db.managedCoupon.deleteMany({ where: { shop } }),
    db.shopSettings.deleteMany({ where: { shop } }),
    db.session.deleteMany({ where: { shop } }),
  ]);
}

/**
 * customers/redact: forget a customer's email, phone and id in the logs.
 * Usage rows are kept (anonymized) so that order counts stay right.
 * Returns the coupon ids whose blocked lists must be re-synced.
 */
export async function redactCustomer(
  shop: string,
  customer: { id?: string | number | null; email?: string | null; phone?: string | null },
): Promise<string[]> {
  const settings = await getSettings(shop);
  const id = normalizeCustomerId(customer.id ?? null);
  const email = normalizeEmail(customer.email ?? null);
  const phone = normalizePhone(customer.phone ?? null, callingCodeFor(settings.countryCode));
  const or = [
    ...(id ? [{ customerId: id }] : []),
    ...(email ? [{ email }] : []),
    ...(phone ? [{ phone }] : []),
  ];
  if (!or.length) return [];
  const usages = await db.couponUsage.findMany({ where: { shop, OR: or }, select: { couponId: true } });
  await db.couponUsage.updateMany({ where: { shop, OR: or }, data: { customerId: null, email: null, phone: null } });
  await db.refusal.deleteMany({ where: { shop, OR: or } });
  return [...new Set(usages.map((u) => u.couponId))];
}
