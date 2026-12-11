import { describe, expect, it } from "vitest";
import { cartValidationsGenerateRun, type ValidationInput } from "./run";
import { buildLimitConfig, type UsageRow } from "../../../app/lib/usage";

const coupon = {
  code: "WELCOME10",
  usageLimit: 1,
  audienceMode: "all",
  audienceTags: "[]",
  orderPercent: "0",
  categories: "[]",
  excludeOnSale: true,
};

function cfg(rows: UsageRow[], over: Partial<typeof coupon> = {}) {
  return buildLimitConfig({ ...coupon, ...over }, rows, "US").config;
}

function input(config: unknown, buyer: { email?: string; phone?: string; customer?: { id: string; tags?: string[] } }, lang = "en"): ValidationInput {
  return {
    buyerJourney: { step: "CHECKOUT_INTERACTION" },
    localization: { language: { isoCode: lang } },
    cart: {
      buyerIdentity: {
        email: buyer.email ?? null,
        phone: buyer.phone ?? null,
        customer: buyer.customer
          ? { id: buyer.customer.id, hasTags: (buyer.customer.tags ?? []).map((tag) => ({ tag, hasTag: true })) }
          : null,
      },
      discountApplications: [{ metafield: config ? { jsonValue: config } : null }],
    },
  };
}

const firstOrder: UsageRow = { customerId: null, email: "ivan@example.com", phone: "12125550100", active: true };

describe("checkout validation", () => {
  it("refuses a second order from the same email in another spelling", () => {
    const res = cartValidationsGenerateRun(input(cfg([firstOrder]), { email: "Ivan+sale@Example.com" }));
    expect(res.operations).toHaveLength(1);
    const [err] = res.operations[0].validationAdd.errors;
    expect(err.target).toBe("$.cart.buyerIdentity.email");
    expect(err.message).toContain("WELCOME10");
  });

  it("refuses the same phone in another format", () => {
    const res = cartValidationsGenerateRun(input(cfg([firstOrder]), { email: "other@example.com", phone: "+1 (212) 555-0100" }));
    expect(res.operations[0].validationAdd.errors[0].target).toBe("$.cart.buyerIdentity.phone");
  });

  it("allows the code again after the first order is cancelled", () => {
    const res = cartValidationsGenerateRun(input(cfg([{ ...firstOrder, active: false }]), { email: "ivan@example.com" }));
    expect(res.operations).toEqual([]);
  });

  it("allows other buyers and respects a higher limit", () => {
    expect(cartValidationsGenerateRun(input(cfg([firstOrder]), { email: "maria@example.com" })).operations).toEqual([]);
    const two = cfg([firstOrder], { usageLimit: 2 });
    expect(cartValidationsGenerateRun(input(two, { email: "ivan@example.com" })).operations).toEqual([]);
    const twoUsed = cfg([firstOrder, { customerId: null, email: "ivan@example.com", phone: null, active: true }], { usageLimit: 2 });
    const res = cartValidationsGenerateRun(input(twoUsed, { email: "IVAN@example.com" }));
    expect(res.operations[0].validationAdd.errors[0].message).toContain("2 times");
  });

  it("0 = unlimited", () => {
    const res = cartValidationsGenerateRun(input(cfg([firstOrder], { usageLimit: 0 }), { email: "ivan@example.com" }));
    expect(res.operations).toEqual([]);
  });

  it("recognizes a logged-in customer by account", () => {
    const rows = [{ customerId: "42", email: null, phone: null, active: true }];
    const res = cartValidationsGenerateRun(input(cfg(rows), { customer: { id: "gid://shopify/Customer/42" } }));
    expect(res.operations).toHaveLength(1);
    expect(res.operations[0].validationAdd.errors[0].target).toBe("$.cart");
  });

  it("audience: only / except tagged customers", () => {
    const only = cfg([], { audienceMode: "only", audienceTags: '["VIP"]' });
    expect(cartValidationsGenerateRun(input(only, { email: "a@b.co", customer: { id: "1", tags: ["vip"] } })).operations).toEqual([]);
    expect(cartValidationsGenerateRun(input(only, { email: "a@b.co" })).operations).toHaveLength(1);
    const except = cfg([], { audienceMode: "except", audienceTags: '["wholesale"]' });
    expect(cartValidationsGenerateRun(input(except, { email: "a@b.co" })).operations).toEqual([]);
    const res = cartValidationsGenerateRun(input(except, { email: "a@b.co", customer: { id: "1", tags: ["wholesale"] } }, "es"));
    expect(res.operations[0].validationAdd.errors[0].message).toContain("no está disponible");
  });

  it("ignores discounts the app doesn't manage and empty carts", () => {
    expect(cartValidationsGenerateRun(input(null, { email: "ivan@example.com" })).operations).toEqual([]);
    expect(cartValidationsGenerateRun({ cart: {} }).operations).toEqual([]);
  });

  it("Portuguese message", () => {
    const res = cartValidationsGenerateRun(input(cfg([firstOrder]), { email: "ivan@example.com" }, "pt-BR"));
    expect(res.operations[0].validationAdd.errors[0].message).toContain("já foi usado");
  });
});
