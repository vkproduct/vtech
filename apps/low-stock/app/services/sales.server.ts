/* eslint-disable @typescript-eslint/no-explicit-any -- webhook payloads */
/** Sales ledger: quantities per order and variant, from webhooks and a 60-day backfill. */
import db from "../db.server";
import type { AdminGraphql } from "./admin-api.server";
import { iterateOrders, type OrderSales } from "./catalog.server";

const DAY = 24 * 60 * 60 * 1000;

/** Replaces the lines of one order (idempotent: webhook retries and edits overwrite). */
export async function saveOrder(shop: string, order: OrderSales) {
  const byVariant = new Map<string, number>();
  for (const l of order.lines) byVariant.set(l.variantId, (byVariant.get(l.variantId) ?? 0) + l.qty);
  await db.$transaction([
    db.saleLine.deleteMany({ where: { shop, orderId: order.orderId } }),
    ...(order.cancelled
      ? []
      : [...byVariant.entries()]
          .filter(([, qty]) => qty > 0)
          .map(([variantId, qty]) =>
            db.saleLine.create({ data: { shop, orderId: order.orderId, variantId, qty, createdAt: order.createdAt } }),
          )),
  ]);
}

export async function removeOrder(shop: string, orderId: string) {
  await db.saleLine.deleteMany({ where: { shop, orderId } });
}

/** REST-style webhook payload → OrderSales. */
export function orderFromWebhook(payload: any): OrderSales | null {
  const id = payload?.admin_graphql_api_id ?? (payload?.id ? `gid://shopify/Order/${payload.id}` : null);
  if (!id) return null;
  const lines = (payload.line_items ?? [])
    .filter((l: any) => l?.variant_id)
    .map((l: any) => ({
      variantId: `gid://shopify/ProductVariant/${l.variant_id}`,
      qty: Number(l.current_quantity ?? l.quantity ?? 0),
    }))
    .filter((l: { qty: number }) => l.qty > 0);
  return {
    orderId: id,
    createdAt: payload.created_at ? new Date(payload.created_at) : new Date(),
    cancelled: !!payload.cancelled_at,
    lines,
  };
}

export async function backfillSales(shop: string, admin: AdminGraphql, days: number) {
  const since = new Date(Date.now() - Math.min(60, Math.max(1, days)) * DAY);
  let orders = 0;
  for await (const page of iterateOrders(admin, since)) {
    for (const o of page) await saveOrder(shop, o);
    orders += page.length;
  }
  await db.shopSettings.update({ where: { shop }, data: { salesBackfilledAt: new Date() } });
  return orders;
}

/** Units sold per variant since `since`. */
export async function soldByVariant(shop: string, variantIds: string[], since: Date): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < variantIds.length; i += 500) {
    const rows = await db.saleLine.groupBy({
      by: ["variantId"],
      where: { shop, variantId: { in: variantIds.slice(i, i + 500) }, createdAt: { gte: since } },
      _sum: { qty: true },
    });
    for (const r of rows) out.set(r.variantId, r._sum.qty ?? 0);
  }
  return out;
}

/** Keeps a year of history. */
export async function pruneHistory(shop: string, today: string) {
  const cutoff = new Date(Date.now() - 366 * DAY);
  const cutoffDay = new Date(`${today}T00:00:00Z`);
  cutoffDay.setUTCDate(cutoffDay.getUTCDate() - 366);
  await db.saleLine.deleteMany({ where: { shop, createdAt: { lt: cutoff } } });
  await db.stockDaily.deleteMany({ where: { shop, day: { lt: cutoffDay.toISOString().slice(0, 10) } } });
}
