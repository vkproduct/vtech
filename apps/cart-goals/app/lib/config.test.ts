import { describe, expect, it } from "vitest";
import {
  configFromForm,
  configWarnings,
  defaultConfig,
  functionConfig,
  normalizeConfig,
  storefrontConfig,
  variantGid,
} from "./config";

describe("normalizeConfig", () => {
  it("returns defaults for garbage", () => {
    expect(normalizeConfig(null)).toEqual(defaultConfig("en"));
    expect(normalizeConfig("x", "es").texts).toEqual(defaultConfig("es").texts);
  });

  it("keeps at most 3 tiers, sorted, drops empty and duplicate amounts", () => {
    const c = normalizeConfig({
      tiers: [
        { amount: 100, reward: "percent", percent: 10 },
        { amount: "0", reward: "shipping" },
        { amount: "50,5", reward: "shipping" },
        { amount: 50.5, reward: "other" },
        { amount: 200, reward: "gift", giftVariantId: "123" },
        { amount: 300, reward: "other" },
      ],
    });
    expect(c.tiers.map((t) => t.amount)).toEqual([50.5, 100, 200]);
    expect(c.tiers[2].giftVariantId).toBe("gid://shopify/ProductVariant/123");
  });

  it("clamps percent and only keeps it for percent tiers", () => {
    const c = normalizeConfig({
      tiers: [
        { amount: 10, reward: "percent", percent: 150 },
        { amount: 20, reward: "shipping", percent: 30 },
      ],
    });
    expect(c.tiers[0].percent).toBe(100);
    expect(c.tiers[1].percent).toBe(0);
  });

  it("fills default labels in the admin language", () => {
    const c = normalizeConfig({ tiers: [{ amount: 10, reward: "percent", percent: 15 }] }, "pt");
    expect(c.tiers[0].goalLabel).toBe("15% de desconto");
  });

  it("sanitizes colors, font and selectors", () => {
    const c = normalizeConfig({
      style: { textColor: "red;background:url(x)", barColor: "#ABC", fontFamily: "Inter; } body{", radius: -5 },
      placement: { cartSelector: "<script>.cart{}" },
    });
    expect(c.style.textColor).toBe(defaultConfig().style.textColor);
    expect(c.style.barColor).toBe("#ABC");
    expect(c.style.fontFamily).toBe("Inter  body");
    expect(c.style.radius).toBe(0);
    expect(c.placement.cartSelector).toBe("script.cart");
  });
});

describe("configFromForm", () => {
  it("builds nested config from flat fields; unchecked boxes are off", () => {
    const c = configFromForm(
      {
        enabled: "on",
        "tier0.amount": "75",
        "tier0.reward": "percent",
        "tier0.percent": "5",
        "tier0.goalLabel": "",
        "tier1.amount": "",
        "tier1.reward": "shipping",
        "tier2.amount": "40",
        "tier2.reward": "shipping",
        "discount.enabled": "",
        "discount.round": "on",
        "style.fontSize": "18",
        "placement.cart": "selector",
        "placement.cartSelector": ".cart__footer",
      },
      "en",
    );
    expect(c.tiers.map((t) => [t.amount, t.reward])).toEqual([
      [40, "shipping"],
      [75, "percent"],
    ]);
    expect(c.tiers[1].goalLabel).toBe("5% off");
    expect(c.discount.enabled).toBe(false);
    expect(c.discount.round).toBe(true);
    expect(c.style.fontSize).toBe(18);
    expect(c.placement.cartSelector).toBe(".cart__footer");
  });
});

describe("warnings and derived configs", () => {
  it("warns about free shipping that is only announced and missing gifts", () => {
    const c = normalizeConfig({ tiers: [{ amount: 10, reward: "shipping" }, { amount: 20, reward: "gift" }] });
    expect(configWarnings(c)).toEqual(expect.arrayContaining(["shippingSetup", "giftMissing"]));
    expect(configWarnings(normalizeConfig({ tiers: [] }))).toContain("noTiers");
  });

  it("function config is small and storefront config uses numeric variant ids", () => {
    const c = normalizeConfig({ tiers: [{ amount: 20, reward: "gift", giftVariantId: "gid://shopify/ProductVariant/77" }] });
    expect(functionConfig(c)).toEqual({
      tiers: [{ amount: 20, reward: "gift", percent: 0, giftVariantId: "gid://shopify/ProductVariant/77" }],
      discountEnabled: true,
      round: false,
      title: "Order value discount",
      applyShipping: false,
    });
    expect(storefrontConfig(c).tiers[0].giftVariantId).toBe("77");
  });

  it("variantGid accepts ids and gids only", () => {
    expect(variantGid("5")).toBe("gid://shopify/ProductVariant/5");
    expect(variantGid("gid://shopify/Product/5")).toBe("");
  });
});
