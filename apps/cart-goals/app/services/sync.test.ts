import { describe, expect, it } from "vitest";
import { discountNeeded, syncToShopify } from "./sync.server";
import { normalizeConfig } from "../lib/config";

type Call = { query: string; variables?: Record<string, unknown> };

function fakeAdmin(responses: (q: string, v?: Record<string, unknown>) => unknown) {
  const calls: Call[] = [];
  return {
    calls,
    admin: {
      graphql: async (query: string, options?: { variables?: Record<string, unknown> }) => {
        calls.push({ query, variables: options?.variables });
        return new Response(JSON.stringify({ data: responses(query, options?.variables) }));
      },
    },
  };
}

const ctx = { currentAppInstallation: { id: "gid://shopify/AppInstallation/1" }, shop: { currencyCode: "USD" } };
const ok = { userErrors: [] };

function responder(node: unknown = null) {
  return (q: string) => {
    if (q.includes("CartGoalsContext")) return ctx;
    if (q.includes("CartGoalsMetafields")) return { metafieldsSet: ok };
    if (q.includes("query CartGoalsDiscount(")) return { discountNode: node };
    if (q.includes("CartGoalsDiscountCreate"))
      return { discountAutomaticAppCreate: { ...ok, automaticAppDiscount: { discountId: "gid://shopify/DiscountAutomaticNode/5" } } };
    if (q.includes("CartGoalsDiscountUpdate"))
      return { discountAutomaticAppUpdate: { ...ok, automaticAppDiscount: { discountId: "gid://shopify/DiscountAutomaticNode/5" } } };
    if (q.includes("CartGoalsDiscountActivate")) return { discountAutomaticActivate: ok };
    if (q.includes("CartGoalsDiscountDeactivate")) return { discountAutomaticDeactivate: ok };
    throw new Error("unexpected query " + q);
  };
}

const percentConfig = normalizeConfig({ tiers: [{ amount: 100, reward: "percent", percent: 10 }] });
const shippingOnly = normalizeConfig({ tiers: [{ amount: 50, reward: "shipping" }] });

describe("syncToShopify", () => {
  it("publishes the storefront metafield and creates the discount on first save", async () => {
    const { admin, calls } = fakeAdmin(responder());
    const res = await syncToShopify(admin, percentConfig, null);
    expect(res).toEqual({ discountId: "gid://shopify/DiscountAutomaticNode/5", currencyCode: "USD" });
    const mf = calls.find((c) => c.query.includes("CartGoalsMetafields"))!;
    const set = (mf.variables!.metafields as Array<Record<string, string>>)[0];
    expect(set).toMatchObject({ ownerId: "gid://shopify/AppInstallation/1", namespace: "cart_goals", key: "config", type: "json" });
    const create = calls.find((c) => c.query.includes("CartGoalsDiscountCreate"))!;
    expect(create.variables!.discount).toMatchObject({
      functionHandle: "cart-goals-discount",
      title: "Order value discount",
      discountClasses: ["ORDER", "PRODUCT", "SHIPPING"],
      combinesWith: { orderDiscounts: false, productDiscounts: true, shippingDiscounts: true },
    });
  });

  it("does not create a discount when nothing needs one", async () => {
    const { admin, calls } = fakeAdmin(responder());
    expect(discountNeeded(shippingOnly)).toBe(false);
    expect((await syncToShopify(admin, shippingOnly, null)).discountId).toBeNull();
    expect(calls.some((c) => c.query.includes("Create"))).toBe(false);
  });

  it("updates an existing discount and re-activates it", async () => {
    const node = { id: "gid://shopify/DiscountAutomaticNode/5", discount: { __typename: "DiscountAutomaticApp", status: "EXPIRED" } };
    const { admin, calls } = fakeAdmin(responder(node));
    await syncToShopify(admin, percentConfig, "gid://shopify/DiscountAutomaticNode/5");
    const names = calls.map((c) => c.query.match(/(query|mutation) (\w+)/)![2]);
    expect(names).toEqual([
      "CartGoalsContext",
      "CartGoalsMetafields",
      "CartGoalsDiscount",
      "CartGoalsDiscountUpdate",
      "CartGoalsMetafields",
      "CartGoalsDiscountActivate",
    ]);
  });

  it("deactivates the discount when the app is switched off", async () => {
    const node = { id: "x", discount: { __typename: "DiscountAutomaticApp", status: "ACTIVE" } };
    const { admin, calls } = fakeAdmin(responder(node));
    await syncToShopify(admin, { ...percentConfig, enabled: false }, "x");
    expect(calls.some((c) => c.query.includes("CartGoalsDiscountDeactivate"))).toBe(true);
  });

  it("re-creates a discount the merchant deleted", async () => {
    const { admin } = fakeAdmin(responder(null));
    const res = await syncToShopify(admin, percentConfig, "gid://shopify/DiscountAutomaticNode/old");
    expect(res.discountId).toBe("gid://shopify/DiscountAutomaticNode/5");
  });

  it("reports user errors", async () => {
    const { admin } = fakeAdmin((q) =>
      q.includes("CartGoalsMetafields") ? { metafieldsSet: { userErrors: [{ message: "nope" }] } } : responder()(q),
    );
    await expect(syncToShopify(admin, percentConfig, null)).rejects.toThrow("metafieldsSet: nope");
  });
});
