/**
 * The storefront widget's pure core (math + HTML), shared with the admin preview and tests.
 * The source of truth is the theme app extension asset, which must stay a plain browser script.
 */
import "../../extensions/cart-goals-theme/assets/cart-goals.js";

export interface CartLike {
  items: Array<Record<string, unknown>>;
  item_count: number;
  currency?: string;
  cart_level_discount_applications?: Array<Record<string, unknown>>;
}

export interface RenderOptions {
  cart: CartLike;
  rate?: number;
  currency?: string;
  locale?: string;
  context: "cart" | "product";
}

export interface WidgetCore {
  GIFT_PROP: string;
  toCents(major: number, rate?: number): number;
  cartBase(cart: CartLike, config: unknown): number;
  progress(
    baseCents: number,
    config: unknown,
    rate?: number,
  ): { base: number; reached: number; remaining: number; fill: number; next: unknown; tiers: unknown[] };
  formatMoney(cents: number, currency: string, locale?: string): string;
  render(config: unknown, opts: RenderOptions): string;
  giftActions(
    cart: CartLike,
    config: unknown,
    rate?: number,
    declined?: Record<string, boolean>,
  ): { add: string[]; remove: string[] };
}

export const widget = (globalThis as unknown as { CartGoalsCore: WidgetCore }).CartGoalsCore;

/** A one-line cart worth `amount` (major units) for the admin preview. */
export function sampleCart(amount: number, currency: string): CartLike {
  const cents = Math.round(amount * 100);
  if (cents <= 0) return { items: [], item_count: 0, currency };
  return {
    currency,
    item_count: 1,
    items: [{ variant_id: 1, key: "1:sample", quantity: 1, original_line_price: cents, final_line_price: cents }],
  };
}
