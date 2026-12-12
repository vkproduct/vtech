import { describe, expect, it } from "vitest";
import { fromMinor, toMinor } from "./money";
import {
  applyRounding,
  computePrice,
  priceVariant,
  validateRule,
  type PricingRule,
  type PricingSettings,
  type VariantInput,
} from "./pricing";

const rule = (over: Partial<PricingRule> = {}): PricingRule => ({
  id: "r1",
  enabled: true,
  scopeType: "all",
  scopeValue: "",
  costMin: "",
  costMax: "",
  markupPercent: "50",
  addAmount: "",
  rounding: "90",
  ...over,
});

const settings = (over: Partial<PricingSettings> = {}): PricingSettings => ({
  allowDecrease: false,
  compareAtMode: "keep",
  excludeTag: "manual-price",
  ...over,
});

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
  variantId: "gid://shopify/ProductVariant/1",
  productId: "gid://shopify/Product/1",
  cost: "470.00",
  price: "500.00",
  compareAtPrice: null,
  productType: "Shoes",
  vendor: "Acme",
  tags: [],
  collectionIds: [],
  ...over,
});

describe("money", () => {
  it("round-trips minor units", () => {
    expect(fromMinor(toMinor("790.00", 2), 2)).toBe("790.00");
    expect(fromMinor(toMinor("0.5", 2), 2)).toBe("0.50");
    expect(fromMinor(toMinor("1990", 0), 0)).toBe("1990");
    expect(toMinor("1.005", 2)).toBe(101n);
  });
});

describe("rounding endings", () => {
  const r = (v: string, e: string, d = 2) => fromMinor(applyRounding(toMinor(v, d), e, d), d);
  it("rounds up to the ending", () => {
    expect(r("705", "90")).toBe("790.00");
    expect(r("705", "9")).toBe("709.00");
    expect(r("705", "99")).toBe("799.00");
    expect(r("705", "990")).toBe("990.00");
    expect(r("705", "9.99")).toBe("709.99");
    expect(r("12.10", ".99")).toBe("12.99");
    expect(r("12.10", ".00")).toBe("13.00");
    expect(r("12.96", ".95")).toBe("13.95");
    expect(r("12.00", ".00")).toBe("12.00");
  });
  it("keeps a price that already has the ending", () => {
    expect(r("790", "90")).toBe("790.00");
    expect(r("12.99", ".99")).toBe("12.99");
  });
  it("supports zero-decimal currencies (CLP)", () => {
    expect(r("14523", "990", 0)).toBe("14990");
    expect(() => r("14523", ".99", 0)).toThrow();
  });
});

describe("computePrice", () => {
  it("acceptance: cost 470, markup 50%, ending …90 → 790", () => {
    expect(computePrice("470", rule(), 2)).toBe("790.00");
  });
  it("adds the fixed amount after the markup", () => {
    expect(computePrice("10", rule({ markupPercent: "30", addAmount: "2.5", rounding: "" }), 2)).toBe("15.50");
  });
  it("rounds fractional cents up, not to nearest", () => {
    expect(computePrice("9.99", rule({ markupPercent: "33.3", rounding: "" }), 2)).toBe("13.32");
  });
});

describe("priceVariant", () => {
  it("first matching rule wins", () => {
    const rules = [
      rule({ id: "vendor", scopeType: "vendor", scopeValue: "acme", markupPercent: "100", rounding: "" }),
      rule({ id: "all" }),
    ];
    const res = priceVariant(variant(), rules, settings(), 2);
    expect(res).toMatchObject({ status: "change", ruleId: "vendor", newPrice: "940.00" });
  });

  it("respects cost ranges (inclusive)", () => {
    const rules = [rule({ id: "cheap", costMax: "100" }), rule({ id: "expensive", costMin: "100.01", markupPercent: "20" })];
    expect(priceVariant(variant({ cost: "100" }), rules, settings(), 2)).toMatchObject({ ruleId: "cheap" });
    expect(priceVariant(variant({ cost: "470" }), rules, settings(), 2)).toMatchObject({ ruleId: "expensive" });
  });

  it("matches collections, product types and tags", () => {
    const v = variant({ collectionIds: ["gid://shopify/Collection/7"], tags: ["Summer"] });
    expect(priceVariant(v, [rule({ scopeType: "collection", scopeValue: "gid://shopify/Collection/7" })], settings(), 2).status).toBe("change");
    expect(priceVariant(v, [rule({ scopeType: "tag", scopeValue: "summer" })], settings(), 2).status).toBe("change");
    expect(priceVariant(v, [rule({ scopeType: "productType", scopeValue: "Hats" })], settings(), 2)).toMatchObject({ reason: "no_rule" });
  });

  it("never touches products with the exclusion tag", () => {
    const res = priceVariant(variant({ tags: ["Manual-Price"] }), [rule()], settings(), 2);
    expect(res).toMatchObject({ status: "skip", reason: "excluded_tag" });
  });

  it("skips variants without cost", () => {
    expect(priceVariant(variant({ cost: null }), [rule()], settings(), 2)).toMatchObject({ reason: "no_cost" });
    expect(priceVariant(variant({ cost: "0.00" }), [rule()], settings(), 2)).toMatchObject({ reason: "no_cost" });
  });

  it("blocks price decreases unless allowed", () => {
    const v = variant({ price: "900.00" });
    expect(priceVariant(v, [rule()], settings(), 2)).toMatchObject({ status: "skip", reason: "decrease_blocked" });
    expect(priceVariant(v, [rule()], settings({ allowDecrease: true }), 2)).toMatchObject({ status: "change", newPrice: "790.00" });
  });

  it("reports unchanged when the price is already right (idempotent re-run)", () => {
    expect(priceVariant(variant({ price: "790.00" }), [rule()], settings(), 2).status).toBe("unchanged");
  });

  it("compare-at: keep / keepPercent / clear", () => {
    const v = variant({ price: "500.00", compareAtPrice: "625.00" }); // 20% off
    expect(priceVariant(v, [rule()], settings(), 2)).toMatchObject({ newCompareAtPrice: "625.00" });
    expect(priceVariant(v, [rule()], settings({ compareAtMode: "keepPercent" }), 2)).toMatchObject({ newCompareAtPrice: "987.50" });
    expect(priceVariant(v, [rule()], settings({ compareAtMode: "clear" }), 2)).toMatchObject({ newCompareAtPrice: null });
  });
});

describe("validateRule", () => {
  it("flags bad input", () => {
    const e = validateRule(rule({ scopeType: "vendor", scopeValue: "", costMin: "10", costMax: "5", markupPercent: "abc", rounding: ".999" }), 2);
    expect(Object.keys(e).sort()).toEqual(["costMax", "markupPercent", "rounding", "scopeValue"]);
  });
});
