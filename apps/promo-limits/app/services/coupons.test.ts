/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * End-to-end: enabling the app on a store coupon, the usage log from order
 * webhooks, the data the checkout functions read, "own discount" mode and
 * turning the app off — against a fake Admin API and the local SQLite db.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const SHOP = "promo-test.myshopify.com";
const NATIVE = "gid://shopify/DiscountCodeNode/100";

interface FakeDiscount {
  id: string;
  type: string;
  title: string;
  code: string;
  status: string;
  isApp?: boolean;
  metafields: Record<string, unknown>;
}

const store: {
  discounts: FakeDiscount[];
  orders: any[];
  validation: { id: string; enabled: boolean; metafields: Record<string, unknown> } | null;
  nextId: number;
} = { discounts: [], orders: [], validation: null, nextId: 500 };

const find = (id: string) => store.discounts.find((d) => d.id === id);

function node(d: FakeDiscount) {
  return {
    id: d.id,
    codeDiscount: {
      __typename: d.type,
      title: d.title,
      status: d.status,
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: null,
      usageLimit: null,
      appliesOncePerCustomer: false,
      summary: "10% off",
      combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
      codes: { nodes: [{ code: d.code }] },
    },
  };
}

const fakeAdmin = {
  graphql: async (query: string, opts?: { variables?: any }) => {
    const v = opts?.variables ?? {};
    const name = query.match(/(query|mutation) (\w+)/)?.[2];
    const ok = { userErrors: [] };
    let data: any;
    switch (name) {
      case "PromoLimitsShop":
        data = { shop: { currencyCode: "USD", billingAddress: { countryCodeV2: "US" } } };
        break;
      case "PromoLimitsDiscounts":
        data = { codeDiscountNodes: { nodes: store.discounts.map(node) } };
        break;
      case "PromoLimitsDiscount": {
        const d = find(v.id);
        data = { codeDiscountNode: d ? node(d) : null };
        break;
      }
      case "PromoLimitsSetMetafields":
        for (const m of v.metafields) {
          const owner = m.ownerId === store.validation?.id ? store.validation : find(m.ownerId);
          if (!owner) throw new Error(`no owner ${m.ownerId}`);
          owner.metafields[m.key] = JSON.parse(m.value);
        }
        data = { metafieldsSet: ok };
        break;
      case "PromoLimitsDeleteMetafields":
        for (const m of v.metafields) delete find(m.ownerId)?.metafields[m.key];
        data = { metafieldsDelete: ok };
        break;
      case "PromoLimitsOrders": {
        const code = v.query.match(/"(.*)"/)[1].toLowerCase();
        const nodes = store.orders.filter((o) => o.discountCodes.some((c: string) => c.toLowerCase() === code));
        data = { orders: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } };
        break;
      }
      case "PromoLimitsRename": {
        const d = find(v.id)!;
        d.code = v.input.code;
        d.title = v.input.title;
        data = { discountCodeBasicUpdate: ok };
        break;
      }
      case "PromoLimitsActivate": {
        const activate = query.includes("discountCodeActivate");
        find(v.id)!.status = activate ? "ACTIVE" : "EXPIRED";
        data = { [activate ? "discountCodeActivate" : "discountCodeDeactivate"]: ok };
        break;
      }
      case "PromoLimitsCreateAppDiscount": {
        const id = `gid://shopify/DiscountCodeNode/${store.nextId++}`;
        if (store.discounts.some((d) => d.code.toLowerCase() === v.discount.code.toLowerCase() && d.status === "ACTIVE")) {
          data = { discountCodeAppCreate: { codeAppDiscount: null, userErrors: [{ field: ["code"], message: "Code must be unique" }] } };
          break;
        }
        store.discounts.push({
          id,
          type: "DiscountCodeApp",
          title: v.discount.title,
          code: v.discount.code,
          status: "ACTIVE",
          isApp: true,
          metafields: Object.fromEntries(v.discount.metafields.map((m: any) => [m.key, JSON.parse(m.value)])),
        });
        data = { discountCodeAppCreate: { codeAppDiscount: { discountId: id }, userErrors: [] } };
        break;
      }
      case "PromoLimitsDeleteDiscount":
        store.discounts = store.discounts.filter((d) => d.id !== v.id);
        data = { discountCodeDelete: ok };
        break;
      case "PromoLimitsValidation":
        data = { validation: store.validation && store.validation.id === v.id ? store.validation : null };
        break;
      case "PromoLimitsCreateValidation":
        store.validation = { id: "gid://shopify/Validation/1", enabled: true, metafields: {} };
        data = { validationCreate: { validation: { id: store.validation.id }, userErrors: [] } };
        break;
      case "PromoLimitsCustomerTags":
        data = { customer: { tags: ["VIP"] } };
        break;
      default:
        throw new Error(`Unexpected query ${name}`);
    }
    return new Response(JSON.stringify({ data }));
  },
};

vi.mock("../shopify.server", () => ({
  unauthenticated: { admin: async () => ({ admin: fakeAdmin }) },
}));

const { default: db } = await import("../db.server");
const coupons = await import("./coupons.server");
const { purgeShop, redactCustomer } = await import("./store.server");
const { checkBuyer } = await import("./checkout.server");
const { factsFromWebhook } = await import("../lib/usage");
const { cartValidationsGenerateRun } = await import("../../extensions/promo-limits-validation/src/run");

function webhookOrder(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    admin_graphql_api_id: `gid://shopify/Order/${id}`,
    name: `#${id}`,
    email: "ivan@example.com",
    phone: null,
    created_at: "2026-12-01T10:00:00Z",
    cancelled_at: null,
    customer: null,
    billing_address: { phone: "(212) 555-0100", country_code: "US" },
    discount_codes: [{ code: "welcome10", amount: "5.00", type: "percentage" }],
    ...extra,
  };
}

async function receive(payload: any) {
  const changed = await coupons.recordOrder(SHOP, factsFromWebhook(payload, "US"));
  await coupons.syncMany(fakeAdmin, changed);
}

/** What the validation function would answer at checkout for this buyer. */
function checkoutBlocks(buyer: { email?: string; phone?: string }, ownerId = NATIVE): boolean {
  const owner = find(ownerId)!;
  const res = cartValidationsGenerateRun({
    cart: {
      buyerIdentity: { email: buyer.email ?? null, phone: buyer.phone ?? null, customer: null },
      discountApplications: [{ metafield: { jsonValue: owner.metafields.config } }],
    },
  });
  return res.operations.length > 0;
}

beforeEach(async () => {
  await purgeShop(SHOP);
  store.validation = null;
  store.discounts = [
    { id: NATIVE, type: "DiscountCodeBasic", title: "Welcome 10%", code: "WELCOME10", status: "ACTIVE", metafields: {} },
  ];
  store.orders = [
    {
      id: "gid://shopify/Order/1",
      name: "#1",
      email: "Maria+news@Example.com",
      phone: null,
      createdAt: "2026-11-01T10:00:00Z",
      cancelledAt: null,
      discountCodes: ["WELCOME10"],
      customer: null,
      billingAddress: { phone: "+52 1 55 1234 5678", countryCodeV2: "MX" },
      shippingAddress: null,
    },
    {
      id: "gid://shopify/Order/2",
      name: "#2",
      email: "old@example.com",
      phone: null,
      createdAt: "2026-11-02T10:00:00Z",
      cancelledAt: "2026-11-03T10:00:00Z",
      discountCodes: ["WELCOME10"],
      customer: null,
      billingAddress: null,
      shippingAddress: null,
    },
  ];
  await db.shopSettings.create({ data: { shop: SHOP, countryCode: "US" } });
});

describe("promo limits", () => {
  it("enabling backfills past orders and sets up the checkout rule", async () => {
    const c = await coupons.enableOnDiscount(fakeAdmin, SHOP, NATIVE);
    expect(c.code).toBe("WELCOME10");
    expect(c.backfillCount).toBe(1); // the cancelled order doesn't count
    expect(store.validation?.metafields.vars).toEqual({ audienceTags: [] });
    expect(checkoutBlocks({ email: "maria@example.com" })).toBe(true);
    expect(checkoutBlocks({ email: "x@example.com", phone: "+52 55 1234 5678" })).toBe(true);
    expect(checkoutBlocks({ email: "old@example.com" })).toBe(false);
    // the store discount itself is untouched in limit mode
    expect(find(NATIVE)).toMatchObject({ code: "WELCOME10", status: "ACTIVE" });
  });

  it("second order from the same buyer is refused; cancelling the first frees the code", async () => {
    await coupons.enableOnDiscount(fakeAdmin, SHOP, NATIVE);
    expect(checkoutBlocks({ email: "Ivan+sale@example.com" })).toBe(false);

    await receive(webhookOrder(10));
    expect(checkoutBlocks({ email: "Ivan+sale@example.com" })).toBe(true);
    expect(checkoutBlocks({ email: "someone@else.com", phone: "+1 212-555-0100" })).toBe(true);

    await receive(webhookOrder(10, { cancelled_at: "2026-12-02T10:00:00Z" }));
    expect(checkoutBlocks({ email: "ivan@example.com" })).toBe(false);

    // deleted orders don't count either
    await receive(webhookOrder(11));
    expect(checkoutBlocks({ email: "ivan@example.com" })).toBe(true);
    const changed = await coupons.forgetOrder(SHOP, "gid://shopify/Order/11");
    await coupons.syncMany(fakeAdmin, changed);
    expect(checkoutBlocks({ email: "ivan@example.com" })).toBe(false);

    // an order edited to drop the code stops counting
    await receive(webhookOrder(12));
    await receive(webhookOrder(12, { discount_codes: [] }));
    expect(checkoutBlocks({ email: "ivan@example.com" })).toBe(false);

    // webhook retries don't create duplicates
    await receive(webhookOrder(13));
    await receive(webhookOrder(13));
    expect(await db.couponUsage.count({ where: { orderId: "gid://shopify/Order/13" } })).toBe(1);
  });

  it("checkout check endpoint: refusal with message, logged once", async () => {
    await coupons.enableOnDiscount(fakeAdmin, SHOP, NATIVE);
    await receive(webhookOrder(20));
    const req = { codes: ["welcome10"], email: "IVAN@example.com", language: "es" };
    const r1 = await checkBuyer(SHOP, req, async () => []);
    expect(r1).toHaveLength(1);
    expect(r1[0]).toMatchObject({ code: "WELCOME10", reason: "limit" });
    expect(r1[0].message).toContain("ya se usó");
    await checkBuyer(SHOP, req, async () => []);
    expect(await db.refusal.count({ where: { shop: SHOP } })).toBe(1);
    expect(await checkBuyer(SHOP, { codes: ["OTHER"], email: "ivan@example.com" }, async () => [])).toEqual([]);

    // audience via customer tags
    const c = (await db.managedCoupon.findFirst({ where: { shop: SHOP } }))!;
    await db.managedCoupon.update({ where: { id: c.id }, data: { audienceMode: "only", audienceTags: '["VIP"]', usageLimit: 0 } });
    const guest = await checkBuyer(SHOP, { codes: ["WELCOME10"], email: "new@example.com" }, async () => ["VIP"]);
    expect(guest[0]?.reason).toBe("audience");
    const vip = await checkBuyer(SHOP, { codes: ["WELCOME10"], email: "new@example.com", customerId: "gid://shopify/Customer/7" }, async () => ["vip"]);
    expect(vip).toEqual([]);
    await coupons.ensureValidation(fakeAdmin, SHOP);
    expect(store.validation?.metafields.vars).toEqual({ audienceTags: ["VIP"] });
  });

  it("own discount mode pauses the store discount and restores it exactly", async () => {
    const c = await coupons.enableOnDiscount(fakeAdmin, SHOP, NATIVE);
    await db.managedCoupon.update({
      where: { id: c.id },
      data: {
        orderPercent: "10",
        categories: JSON.stringify([{ id: "gid://shopify/Collection/5", title: "Shoes", percent: 0 }]),
      },
    });
    await coupons.switchToOwn(fakeAdmin, (await db.managedCoupon.findUnique({ where: { id: c.id } }))!);

    const own = (await db.managedCoupon.findUnique({ where: { id: c.id } }))!;
    expect(own.mode).toBe("own");
    expect(find(NATIVE)).toMatchObject({ code: "WELCOME10-PAUSED-PL", status: "EXPIRED" });
    const app = find(own.appDiscountId!)!;
    expect(app).toMatchObject({ code: "WELCOME10", type: "DiscountCodeApp" });
    expect(app.metafields.discount).toMatchObject({ orderPercent: 10, categories: [{ id: "gid://shopify/Collection/5", percent: 0 }] });
    expect(app.metafields.vars).toEqual({ collectionIds: ["gid://shopify/Collection/5"] });
    expect(checkoutBlocks({ email: "maria@example.com" }, app.id)).toBe(true);

    // usage keeps flowing to the app discount
    await receive(webhookOrder(30));
    expect(checkoutBlocks({ email: "ivan@example.com" }, app.id)).toBe(true);

    await coupons.disableCoupon(fakeAdmin, own);
    expect(store.discounts).toHaveLength(1);
    expect(find(NATIVE)).toMatchObject({ code: "WELCOME10", title: "Welcome 10%", status: "ACTIVE" });
    expect(find(NATIVE)!.metafields.config).toBeUndefined();
  });

  it("customers/redact anonymizes the logs", async () => {
    await coupons.enableOnDiscount(fakeAdmin, SHOP, NATIVE);
    await receive(webhookOrder(40));
    const ids = await redactCustomer(SHOP, { email: "ivan@example.com", phone: "+12125550100" });
    await coupons.syncMany(fakeAdmin, ids);
    expect(await db.couponUsage.count({ where: { shop: SHOP, email: "ivan@example.com" } })).toBe(0);
    expect(checkoutBlocks({ email: "ivan@example.com" })).toBe(false);
  });
});
