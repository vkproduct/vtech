import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { orderFromWebhook, removeOrder, saveOrder } from "../services/sales.server";
import { requestItemCheck } from "../services/check.server";

/**
 * orders/create, orders/cancelled, orders/delete → sales ledger for the forecast.
 * After a sale the sold items are re-checked (the days-of-sales rule depends on velocity).
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  try {
    if (topic === "ORDERS_DELETE") {
      const id = (payload as { id?: number }).id;
      if (id) await removeOrder(shop, `gid://shopify/Order/${id}`);
    } else {
      const order = orderFromWebhook(payload);
      if (order) {
        await saveOrder(shop, order);
        requestItemCheck(shop, order.lines.map((l) => l.variantId));
      }
    }
  } catch (err) {
    console.error(`[low-stock] ${topic} webhook failed for ${shop}`, err);
  }
  return new Response();
};
