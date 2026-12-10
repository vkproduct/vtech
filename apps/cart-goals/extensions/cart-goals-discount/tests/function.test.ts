import { describe, expect, it } from "vitest";
import { cartLinesDiscountsGenerateRun } from "../src/cart_lines_discounts_generate_run.js";
import { cartDeliveryOptionsDiscountsGenerateRun } from "../src/cart_delivery_options_discounts_generate_run.js";

const GIFT = "gid://shopify/ProductVariant/999";

const baseConfig = {
  tiers: [
    { amount: 50, reward: "shipping", percent: 0, giftVariantId: "" },
    { amount: 100, reward: "percent", percent: 10, giftVariantId: "" },
    { amount: 150, reward: "percent", percent: 15, giftVariantId: "" },
    { amount: 120, reward: "gift", percent: 0, giftVariantId: GIFT },
  ],
  discountEnabled: true,
  round: false,
  title: "Order value discount",
  applyShipping: false,
};

let lineSeq = 0;
function line(variant: string, qty: number, unit: number) {
  lineSeq += 1;
  return {
    id: `gid://shopify/CartLine/${lineSeq}`,
    quantity: qty,
    cost: { amountPerQuantity: { amount: unit.toFixed(2) }, subtotalAmount: { amount: (unit * qty).toFixed(2) } },
    merchandise: { __typename: "ProductVariant", id: variant },
  };
}

function input(lines: unknown[], config: unknown = baseConfig, opts: { rate?: string; classes?: string[] } = {}) {
  return {
    presentmentCurrencyRate: opts.rate ?? "1.0",
    cart: { lines, deliveryGroups: [{ id: "gid://shopify/CartDeliveryGroup/1" }] },
    discount: {
      discountClasses: opts.classes ?? ["ORDER", "PRODUCT", "SHIPPING"],
      metafield: config === null ? null : { jsonValue: config },
    },
  };
}

const P = "gid://shopify/ProductVariant/1";

describe("cart lines discounts", () => {
  it("no discount below the first percent goal", () => {
    expect(cartLinesDiscountsGenerateRun(input([line(P, 1, 99.99)])).operations).toEqual([]);
  });

  it("exactly at the goal applies its percent", () => {
    const ops = cartLinesDiscountsGenerateRun(input([line(P, 2, 50)])).operations;
    expect(ops).toEqual([
      {
        orderDiscountsAdd: {
          candidates: [
            {
              message: "Order value discount",
              targets: [{ orderSubtotal: { excludedCartLineIds: [] } }],
              value: { percentage: { value: 10 } },
            },
          ],
          selectionStrategy: "FIRST",
        },
      },
    ]);
  });

  it("only the highest reached percent applies, once", () => {
    const ops = cartLinesDiscountsGenerateRun(input([line(P, 1, 200)])).operations;
    const order = ops.filter((o: Record<string, unknown>) => "orderDiscountsAdd" in o);
    expect(order).toHaveLength(1);
    expect(order[0].orderDiscountsAdd.candidates).toHaveLength(1);
    expect(order[0].orderDiscountsAdd.candidates[0].value).toEqual({ percentage: { value: 15 } });
  });

  it("gift: 100% off one unit, excluded from the base and from the order discount", () => {
    const gift = line(GIFT, 2, 30);
    // 100 + 2*30 = 160, minus one gift unit = 130 -> gift (120) and 10% reached, 15% (150) not.
    const ops = cartLinesDiscountsGenerateRun(input([line(P, 1, 100), gift])).operations;
    expect(ops).toContainEqual({
      productDiscountsAdd: {
        candidates: [
          {
            message: "Order value discount",
            targets: [{ cartLine: { id: gift.id, quantity: 1 } }],
            value: { percentage: { value: 100 } },
          },
        ],
        selectionStrategy: "FIRST",
      },
    });
    const order = ops.find((o: Record<string, unknown>) => "orderDiscountsAdd" in o);
    expect(order.orderDiscountsAdd.candidates[0].value).toEqual({ percentage: { value: 10 } });
    expect(order.orderDiscountsAdd.candidates[0].targets[0].orderSubtotal.excludedCartLineIds).toEqual([gift.id]);
  });

  it("the gift itself never reaches its own goal", () => {
    // 100 + gift 30 = 130 in the cart, but only 100 counts: gift goal (120) not reached.
    const ops = cartLinesDiscountsGenerateRun(input([line(P, 1, 100), line(GIFT, 1, 30)])).operations;
    expect(ops.some((o: Record<string, unknown>) => "productDiscountsAdd" in o)).toBe(false);
  });

  it("rounds to whole units with a fixed amount", () => {
    const cfg = { ...baseConfig, round: true };
    const ops = cartLinesDiscountsGenerateRun(input([line(P, 1, 123.45)], cfg)).operations;
    // 10% of 123.45 = 12.345 -> 12
    expect(ops[0].orderDiscountsAdd.candidates[0].value).toEqual({ fixedAmount: { amount: "12.00" } });
  });

  it("converts thresholds with the presentment currency rate", () => {
    // 100 USD goal at 18.5 MXN/USD = 1850 MXN
    expect(cartLinesDiscountsGenerateRun(input([line(P, 1, 1849.99)], baseConfig, { rate: "18.5" })).operations).toEqual([]);
    const ops = cartLinesDiscountsGenerateRun(input([line(P, 1, 1850)], baseConfig, { rate: "18.5" })).operations;
    expect(ops[0].orderDiscountsAdd.candidates[0].value).toEqual({ percentage: { value: 10 } });
  });

  it("respects discount classes, the on/off switch and a missing config", () => {
    expect(cartLinesDiscountsGenerateRun(input([line(P, 1, 200)], baseConfig, { classes: ["PRODUCT"] })).operations).toEqual([]);
    expect(cartLinesDiscountsGenerateRun(input([line(P, 1, 200)], { ...baseConfig, discountEnabled: false })).operations).toEqual([]);
    expect(cartLinesDiscountsGenerateRun(input([line(P, 1, 200)], null)).operations).toEqual([]);
    expect(cartLinesDiscountsGenerateRun(input([], baseConfig)).operations).toEqual([]);
  });
});

describe("delivery discounts", () => {
  it("free shipping is only announced by default", () => {
    expect(cartDeliveryOptionsDiscountsGenerateRun(input([line(P, 1, 60)])).operations).toEqual([]);
  });

  it("applies free shipping when the merchant turned it on and the goal is reached", () => {
    const cfg = { ...baseConfig, applyShipping: true };
    expect(cartDeliveryOptionsDiscountsGenerateRun(input([line(P, 1, 49.99)], cfg)).operations).toEqual([]);
    expect(cartDeliveryOptionsDiscountsGenerateRun(input([line(P, 1, 50)], cfg)).operations).toEqual([
      {
        deliveryDiscountsAdd: {
          candidates: [
            {
              message: "Order value discount",
              targets: [{ deliveryGroup: { id: "gid://shopify/CartDeliveryGroup/1" } }],
              value: { percentage: { value: 100 } },
            },
          ],
          selectionStrategy: "ALL",
        },
      },
    ]);
  });
});
