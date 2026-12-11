import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import type { AdminGraphql } from "../services/admin-api.server";
import { getSettings } from "../services/store.server";
import { forgetOrder, recordOrder, syncMany } from "../services/coupons.server";
import { factsFromWebhook } from "../lib/usage";

/** orders/create, orders/updated, orders/cancelled, orders/delete → usage log → checkout data. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);

  const hasCoupons = await db.managedCoupon.count({ where: { shop, enabled: true } });
  if (!hasCoupons) return new Response();

  let changed: string[];
  if (topic === "ORDERS_DELETE") {
    changed = await forgetOrder(shop, `gid://shopify/Order/${(payload as { id: number }).id}`);
  } else {
    const settings = await getSettings(shop);
    changed = await recordOrder(shop, factsFromWebhook(payload, settings.countryCode));
  }

  if (changed.length && admin) await syncMany(admin as unknown as AdminGraphql, changed);
  return new Response();
};
