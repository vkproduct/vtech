import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { purgeShop } from "../services/store.server";

/**
 * Mandatory GDPR/CCPA webhooks. The app stores no customer data, so the
 * customer topics need no action; shop/redact deletes everything for the shop.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  if (topic === "SHOP_REDACT") await purgeShop(shop);
  return new Response();
};
