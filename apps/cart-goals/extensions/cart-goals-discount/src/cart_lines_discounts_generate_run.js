// @ts-check
import { cents, configFromInput, hasClass, reachedTiers } from "./goals.js";

/**
 * Order discount: the highest percent among the reached tiers (one candidate, so it can
 * never be applied twice). Product discount: 100% off one unit of each reached gift.
 * @param {any} input
 * @returns {{ operations: any[] }}
 */
export function cartLinesDiscountsGenerateRun(input) {
  const config = configFromInput(input);
  if (!config || !input.cart.lines.length) return { operations: [] };
  const { reached, giftLines } = reachedTiers(input, config);
  /** @type {any[]} */
  const operations = [];

  // Gift lines are never discounted twice and never part of the order discount base.
  const giftLineIds = [...giftLines.values()].map((l) => l.id);

  if (config.discountEnabled && hasClass(input, "ORDER")) {
    const best = reached
      .filter((t) => t.reward === "percent" && t.percent > 0)
      .reduce((/** @type {any} */ max, t) => (!max || t.percent > max.percent ? t : max), null);
    if (best) {
      /** @type {any} */
      let value = { percentage: { value: best.percent } };
      if (config.round) {
        const subtotal = input.cart.lines
          .filter((/** @type {any} */ l) => !giftLineIds.includes(l.id))
          .reduce((/** @type {number} */ s, /** @type {any} */ l) => s + cents(l.cost.subtotalAmount.amount), 0);
        const whole = Math.round((subtotal * best.percent) / 100 / 100);
        value = whole > 0 ? { fixedAmount: { amount: whole.toFixed(2) } } : null;
      }
      if (value) {
        operations.push({
          orderDiscountsAdd: {
            candidates: [
              {
                message: config.title,
                targets: [{ orderSubtotal: { excludedCartLineIds: giftLineIds } }],
                value,
              },
            ],
            selectionStrategy: "FIRST",
          },
        });
      }
    }
  }

  if (hasClass(input, "PRODUCT")) {
    const targets = reached
      .filter((t) => t.reward === "gift" && giftLines.has(t.giftVariantId))
      .map((t) => ({ cartLine: { id: giftLines.get(t.giftVariantId).id, quantity: 1 } }));
    if (targets.length) {
      operations.push({
        productDiscountsAdd: {
          candidates: [{ message: config.title, targets, value: { percentage: { value: 100 } } }],
          selectionStrategy: "FIRST",
        },
      });
    }
  }

  return { operations };
}
