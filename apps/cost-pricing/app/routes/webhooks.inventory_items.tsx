import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { handleCostWebhook } from "../services/jobs.server";

/**
 * inventory_items/create and inventory_items/update.
 * The payload carries the new `cost`; we answer immediately and reprice in the background.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const p = payload as { admin_graphql_api_id?: string; id?: number; cost?: string | null };
  const gid = p.admin_graphql_api_id ?? (p.id ? `gid://shopify/InventoryItem/${p.id}` : null);
  if (gid) {
    handleCostWebhook(shop, gid, p.cost ?? null).catch((err) =>
      console.error(`[cost-pricing] webhook recalculation failed for ${shop}`, err),
    );
  }
  return new Response();
};
