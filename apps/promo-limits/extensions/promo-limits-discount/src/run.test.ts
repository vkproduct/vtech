import { describe, expect, it } from "vitest";
import { cartLinesDiscountsGenerateRun, type DiscountInput, type DiscountLine } from "./run";

const SHOES = "gid://shopify/Collection/1";
const GIFT_CARDS = "gid://shopify/Collection/2";
const SNEAKERS = "gid://shopify/Collection/3";

function line(id: string, price: string, compareAt: string | null, collections: string[]): DiscountLine {
  return {
    id,
    quantity: 2,
    cost: {
      amountPerQuantity: { amount: price },
      compareAtAmountPerQuantity: compareAt ? { amount: compareAt } : null,
    },
    merchandise: {
      __typename: "ProductVariant",
      product: {
        inCollections: [SHOES, GIFT_CARDS, SNEAKERS].map((c) => ({ collectionId: c, isMember: collections.includes(c) })),
      },
    },
  };
}

const config = {
  v: 1,
  code: "SPRING",
  orderPercent: 10,
  categories: [
    { id: SNEAKERS, percent: 25 },
    { id: SHOES, percent: 15 },
    { id: GIFT_CARDS, percent: 0 },
  ],
  excludeOnSale: true,
};

function run(lines: DiscountLine[], cfg: unknown = config, classes = ["PRODUCT"]): Map<string, number> {
  const input: DiscountInput = {
    triggeringDiscountCode: "spring",
    cart: { lines },
    discount: { discountClasses: classes, metafield: { jsonValue: cfg } },
  };
  const out = new Map<string, number>();
  for (const op of cartLinesDiscountsGenerateRun(input).operations) {
    expect(op.productDiscountsAdd.selectionStrategy).toBe("ALL");
    for (const c of op.productDiscountsAdd.candidates) {
      expect(c.message).toBe("spring");
      for (const t of c.targets) out.set(t.cartLine.id, c.value.percentage.value);
    }
  }
  return out;
}

describe("own discount", () => {
  it("sale items and 0% collections get nothing, others get their percent", () => {
    const got = run([
      line("sale", "50.00", "80.00", [SHOES]),
      line("gift", "25.00", null, [GIFT_CARDS]),
      line("shoe", "90.00", null, [SHOES]),
      line("sneaker", "120.00", "120.00", [SHOES, SNEAKERS]),
      line("hat", "20.00", null, []),
    ]);
    expect(Object.fromEntries(got)).toEqual({ shoe: 15, sneaker: 25, hat: 10 });
  });

  it("sale items are discounted when the option is off", () => {
    const got = run([line("sale", "50.00", "80.00", [SHOES])], { ...config, excludeOnSale: false });
    expect(got.get("sale")).toBe(15);
  });

  it("does nothing without a product discount class or config", () => {
    expect(run([line("hat", "20.00", null, [])], config, ["ORDER"]).size).toBe(0);
    expect(run([line("hat", "20.00", null, [])], null).size).toBe(0);
    expect(run([line("hat", "20.00", null, [])], { ...config, orderPercent: 0 }).size).toBe(0);
  });
});
