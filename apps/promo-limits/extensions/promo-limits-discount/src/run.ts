/**
 * "Own discount" mode: the app owns the code and gives each cart line the
 * percentage of the first listed collection it belongs to, or the order-wide
 * percentage otherwise. Lines with a compare-at price above the current price
 * (already on sale) and 0% collections get nothing.
 */
import { parseDiscountConfig, type DiscountConfig } from "../../../app/lib/rules";

export interface DiscountLine {
  id: string;
  quantity: number;
  cost: {
    amountPerQuantity: { amount: string | number };
    compareAtAmountPerQuantity?: { amount: string | number } | null;
  };
  merchandise: {
    __typename?: string;
    product?: { inCollections?: { collectionId: string; isMember: boolean }[] | null } | null;
  };
}

export interface DiscountInput {
  triggeringDiscountCode?: string | null;
  cart: { lines: DiscountLine[] };
  discount: { discountClasses: string[]; metafield?: { jsonValue?: unknown } | null };
}

export interface ProductCandidate {
  message: string;
  targets: { cartLine: { id: string } }[];
  value: { percentage: { value: number } };
}

export interface DiscountResult {
  operations: { productDiscountsAdd: { candidates: ProductCandidate[]; selectionStrategy: "ALL" } }[];
}

/** Percentage for one line, or 0 when the line gets no discount. */
export function linePercent(cfg: DiscountConfig, line: DiscountLine): number {
  const price = Number(line.cost.amountPerQuantity.amount);
  const compareAt = line.cost.compareAtAmountPerQuantity ? Number(line.cost.compareAtAmountPerQuantity.amount) : 0;
  if (cfg.excludeOnSale && compareAt > price) return 0;
  const memberships = line.merchandise.product?.inCollections ?? [];
  for (const cat of cfg.categories) {
    if (memberships.some((m) => m.isMember && m.collectionId === cat.id)) return cat.percent;
  }
  return cfg.orderPercent;
}

export function cartLinesDiscountsGenerateRun(input: DiscountInput): DiscountResult {
  if (input.discount.discountClasses.indexOf("PRODUCT") < 0) return { operations: [] };
  const cfg = parseDiscountConfig(input.discount.metafield?.jsonValue);
  if (!cfg) return { operations: [] };
  const label = input.triggeringDiscountCode || cfg.code;

  const byPercent: Record<string, string[]> = {};
  for (const line of input.cart.lines) {
    if (line.merchandise.__typename && line.merchandise.__typename !== "ProductVariant") continue;
    const p = linePercent(cfg, line);
    if (p <= 0) continue;
    (byPercent[String(p)] ??= []).push(line.id);
  }

  const candidates: ProductCandidate[] = Object.keys(byPercent).map((p) => ({
    message: label,
    targets: byPercent[p].map((id) => ({ cartLine: { id } })),
    value: { percentage: { value: Number(p) } },
  }));
  return candidates.length ? { operations: [{ productDiscountsAdd: { candidates, selectionStrategy: "ALL" } }] } : { operations: [] };
}
