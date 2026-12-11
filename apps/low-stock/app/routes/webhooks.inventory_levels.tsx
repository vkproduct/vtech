import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { requestItemCheck } from "../services/check.server";

/**
 * inventory_levels/update: stock changed at a location (order, return, transfer, manual edit).
 * We answer immediately and re-check that item a few seconds later (bursts are merged).
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const p = payload as { inventory_item_id?: number };
  if (p.inventory_item_id) requestItemCheck(shop, [`gid://shopify/InventoryItem/${p.inventory_item_id}`]);
  return new Response();
};
