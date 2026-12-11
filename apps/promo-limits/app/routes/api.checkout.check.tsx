import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate, unauthenticated } from "../shopify.server";
import type { AdminGraphql } from "../services/admin-api.server";
import { checkBuyer } from "../services/checkout.server";
import { getCustomerTags } from "../services/shopify-data.server";

/** CORS preflight from the checkout extension. */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { cors } = await authenticate.public.checkout(request);
  return cors(Response.json({ ok: true }));
};

/** POST {codes, email, phone, language} with the checkout session token → {refusals}. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { sessionToken, cors } = await authenticate.public.checkout(request);
  const shop = String(sessionToken.dest).replace(/^https?:\/\//, "");
  let body: { codes?: unknown; email?: unknown; phone?: unknown; language?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return cors(Response.json({ refusals: [] }, { status: 400 }));
  }
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 320) : null);
  const codes = Array.isArray(body.codes) ? body.codes.filter((c): c is string => typeof c === "string").slice(0, 10) : [];
  // `sub` is the logged-in customer's GID, when there is one.
  const customerId = typeof sessionToken.sub === "string" && sessionToken.sub.includes("Customer") ? sessionToken.sub : null;

  const refusals = await checkBuyer(
    shop,
    { codes, email: str(body.email), phone: str(body.phone), customerId, language: str(body.language) },
    async (id) => {
      const { admin } = await unauthenticated.admin(shop);
      return getCustomerTags(admin as unknown as AdminGraphql, id);
    },
  );
  return cors(Response.json({ refusals }));
};
