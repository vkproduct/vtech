import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import type { AdminGraphql } from "../services/admin-api.server";
import { purgeShop, redactCustomer } from "../services/store.server";
import { syncMany } from "../services/coupons.server";

/**
 * Mandatory GDPR/CCPA webhooks. The usage and refusal logs hold customer ids,
 * normalized emails and phones: customers/redact anonymizes them,
 * customers/data_request is answered by the merchant from the coupon pages
 * (we only log it), shop/redact deletes everything for the shop.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);
  if (topic === "SHOP_REDACT") {
    await purgeShop(shop);
  } else if (topic === "CUSTOMERS_REDACT") {
    const p = payload as { customer?: { id?: number; email?: string; phone?: string } };
    const coupons = await redactCustomer(shop, p.customer ?? {});
    if (coupons.length && admin) await syncMany(admin as unknown as AdminGraphql, coupons);
  } else if (topic === "CUSTOMERS_DATA_REQUEST") {
    console.log(`[promo-limits] customers/data_request for ${shop}`);
  }
  return new Response();
};
