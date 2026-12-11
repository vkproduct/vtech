// @ts-check
/**
 * Shared math for both targets of the Cart Goals Discount Function.
 *
 * All cart amounts arrive in the presentment (customer) currency; thresholds are
 * configured in the shop's base currency and converted with presentmentCurrencyRate.
 * Everything is compared in integer cents, so a cart exactly at a threshold counts as reached.
 *
 * Discount Functions run in parallel and never see each other's discounts, so the base is
 * always the merchandise subtotal: our own discount can never feed back into the base.
 */

/**
 * @typedef {{ amount: number, reward: "shipping"|"percent"|"gift"|"other", percent: number, giftVariantId: string }} Tier
 * @typedef {{ tiers: Tier[], discountEnabled: boolean, round: boolean, title: string, applyShipping: boolean }} FunctionConfig
 */

/** @param {unknown} raw @returns {FunctionConfig | null} */
export function readConfig(raw) {
  if (!raw || typeof raw !== "object") return null;
  const c = /** @type {any} */ (raw);
  if (!Array.isArray(c.tiers)) return null;
  return {
    tiers: c.tiers
      .filter((/** @type {any} */ t) => t && Number(t.amount) > 0)
      .map((/** @type {any} */ t) => ({
        amount: Number(t.amount),
        reward: t.reward,
        percent: Math.min(100, Math.max(0, Number(t.percent) || 0)),
        giftVariantId: String(t.giftVariantId || ""),
      }))
      .sort((/** @type {Tier} */ a, /** @type {Tier} */ b) => a.amount - b.amount),
    discountEnabled: c.discountEnabled !== false,
    round: !!c.round,
    title: String(c.title || "Order value discount"),
    applyShipping: !!c.applyShipping,
  };
}

/** @param {string | number} amount */
export function cents(amount) {
  return Math.round(Number(amount) * 100);
}

/** @param {number} major @param {string | number | undefined} rate */
export function thresholdCents(major, rate) {
  const r = Number(rate) > 0 ? Number(rate) : 1;
  return Math.round(major * r * 100);
}

/**
 * @param {any[]} lines
 * @param {FunctionConfig} config
 * @returns {{ base: number, giftLines: Map<string, any> }}
 *   base: cart value in cents with one unit of each gift variant left out;
 *   giftLines: first cart line of each gift variant.
 */
export function cartBase(lines, config) {
  const giftIds = new Set(config.tiers.filter((t) => t.reward === "gift" && t.giftVariantId).map((t) => t.giftVariantId));
  /** @type {Map<string, any>} */
  const giftLines = new Map();
  let base = 0;
  for (const line of lines) {
    const variantId = line.merchandise && line.merchandise.id;
    let value = cents(line.cost.subtotalAmount.amount);
    if (variantId && giftIds.has(variantId) && !giftLines.has(variantId)) {
      giftLines.set(variantId, line);
      value -= cents(line.cost.amountPerQuantity.amount);
    }
    base += value;
  }
  return { base: Math.max(0, base), giftLines };
}

/**
 * Tiers reached by the cart.
 * @param {any} input Function input
 * @param {FunctionConfig} config
 */
export function reachedTiers(input, config) {
  const { base, giftLines } = cartBase(input.cart.lines, config);
  const reached = config.tiers.filter((t) => base >= thresholdCents(t.amount, input.presentmentCurrencyRate));
  return { base, giftLines, reached };
}

/** @param {any} input */
export function configFromInput(input) {
  const mf = input.discount && input.discount.metafield;
  return readConfig(mf ? mf.jsonValue : null);
}

/** @param {any} input @param {string} cls */
export function hasClass(input, cls) {
  const classes = (input.discount && input.discount.discountClasses) || [];
  return classes.includes(cls);
}
