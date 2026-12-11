import { describe, expect, it } from "vitest";
import { normalizeConfig, storefrontConfig } from "./config";
import { widget } from "./widget";

const config = storefrontConfig(
  normalizeConfig({
    tiers: [
      { amount: 50, reward: "shipping", goalLabel: "free shipping", rewardLabel: "free shipping" },
      { amount: 100, reward: "percent", percent: 10, goalLabel: "10% off", rewardLabel: "10% off" },
      { amount: 150, reward: "gift", giftVariantId: "999", goalLabel: "a gift", rewardLabel: "a free gift" },
    ],
  }),
);

function item(variant: number, qty: number, unitCents: number, extra: Record<string, unknown> = {}) {
  return {
    variant_id: variant,
    key: `${variant}:k`,
    quantity: qty,
    original_line_price: qty * unitCents,
    final_line_price: qty * unitCents,
    ...extra,
  };
}

function cart(items: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  return { items, item_count: items.length, currency: "USD", ...extra };
}

describe("progress", () => {
  it("below the first goal shows the remaining amount", () => {
    const state = widget.progress(2600, config, 1);
    expect(state.reached).toBe(0);
    expect(state.remaining).toBe(2400);
    const html = widget.render(config, { cart: cart([item(1, 1, 2600)]), context: "cart", locale: "en-US" });
    expect(html).toContain("Only <strong>$24</strong> away from free shipping!");
  });

  it("exactly at the goal counts as reached", () => {
    const state = widget.progress(5000, config, 1);
    expect(state.reached).toBe(1);
    expect(state.remaining).toBe(5000);
    const html = widget.render(config, { cart: cart([item(1, 1, 5000)]), context: "cart", locale: "en-US" });
    expect(html).toContain("unlocked free shipping! Add <strong>$50</strong> more for 10% off.");
  });

  it("all goals reached lists every reward", () => {
    const html = widget.render(config, { cart: cart([item(1, 2, 10000)]), context: "cart", locale: "en-US" });
    expect(html).toContain("Congrats! You&#39;ve unlocked free shipping, 10% off, a free gift.");
    expect(html).toContain('data-reached="3"');
    expect(html).toContain("width:100.00%");
  });

  it("converts thresholds to the customer's currency", () => {
    // 50 USD at rate 18.5 MXN = 925 MXN
    expect(widget.toCents(50, 18.5)).toBe(92500);
    const state = widget.progress(90000, config, 18.5);
    expect(state.reached).toBe(0);
    expect(state.remaining).toBe(2500);
  });

  it("uses the empty-cart text on product pages only", () => {
    const html = widget.render(config, { cart: cart([]), context: "product", locale: "en-US" });
    expect(html).toContain("Spend <strong>$50</strong> and get free shipping");
    const cartHtml = widget.render(config, { cart: cart([]), context: "cart", locale: "en-US" });
    expect(cartHtml).toContain("Only <strong>$50</strong> away");
  });

  it("renders nothing when disabled or without goals", () => {
    expect(widget.render({ ...config, enabled: false }, { cart: cart([]), context: "cart" })).toBe("");
    expect(widget.render({ ...config, tiers: [] }, { cart: cart([]), context: "cart" })).toBe("");
  });
});

describe("cart base", () => {
  it("never counts our own discount and leaves one gift unit out", () => {
    const own = { discount_application: { title: config.discount.title } };
    const c = cart(
      [
        item(1, 1, 16000),
        item(999, 1, 2000, { final_line_price: 0, line_level_discount_allocations: [{ amount: 2000, ...own }] }),
      ],
      {
        cart_level_discount_applications: [
          { title: config.discount.title, total_allocated_amount: 1600 },
          { title: "WELCOME5", total_allocated_amount: 500 },
        ],
      },
    );
    expect(widget.cartBase(c, config)).toBe(16000);
    expect(widget.cartBase(c, { ...config, base: "discounted" })).toBe(15500);
  });

  it("original base ignores line discounts", () => {
    const c = cart([item(1, 2, 3000, { final_line_price: 5000 })]);
    expect(widget.cartBase(c, config)).toBe(6000);
    expect(widget.cartBase(c, { ...config, base: "discounted" })).toBe(5000);
  });
});

describe("escaping and style", () => {
  it("escapes merchant text but keeps placeholders", () => {
    const c = { ...config, texts: { ...config.texts, none: "<img src=x onerror=alert(1)> {remaining}" } };
    const html = widget.render(c, { cart: cart([item(1, 1, 1000)]), context: "cart", locale: "en-US" });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; <strong>$40</strong>");
  });

  it("can render amounts without bold", () => {
    const c = { ...config, style: { ...config.style, boldAmount: false } };
    const html = widget.render(c, { cart: cart([item(1, 1, 1000)]), context: "cart", locale: "en-US" });
    expect(html).toContain("Only $40 away");
  });

  it("formats cents and whole amounts", () => {
    expect(widget.formatMoney(1250, "USD", "en-US")).toBe("$12.50");
    expect(widget.formatMoney(1200, "USD", "en-US")).toBe("$12");
    expect(widget.formatMoney(150000, "BRL", "pt-BR")).toMatch(/R\$\s?1\.500/);
  });
});

describe("gift actions", () => {
  it("adds a reached gift once and respects a customer's removal", () => {
    const c = cart([item(1, 1, 16000)]);
    expect(widget.giftActions(c, config, 1, {})).toEqual({ add: ["999"], remove: [] });
    expect(widget.giftActions(c, config, 1, { "999": true })).toEqual({ add: [], remove: [] });
  });

  it("removes our gift when the cart drops below its goal", () => {
    const gift = item(999, 1, 2000, { properties: { _cart_goals_gift: "1" } });
    const c = cart([item(1, 1, 12000), gift]);
    expect(widget.giftActions(c, config, 1, {})).toEqual({ add: [], remove: ["999:k"] });
  });

  it("does nothing when auto-add is off", () => {
    const c = cart([item(1, 1, 16000)]);
    expect(widget.giftActions(c, { ...config, gift: { autoAdd: false } }, 1, {})).toEqual({ add: [], remove: [] });
  });
});
