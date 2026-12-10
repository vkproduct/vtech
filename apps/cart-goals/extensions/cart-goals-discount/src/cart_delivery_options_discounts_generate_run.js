// @ts-check
import { configFromInput, hasClass, reachedTiers } from "./goals.js";

/**
 * Free shipping for a reached "free shipping" tier, only when the merchant chose to apply
 * it through the discount. By default free shipping is only announced and the merchant
 * sets it up in Settings -> Shipping with the same threshold.
 * @param {any} input
 * @returns {{ operations: any[] }}
 */
export function cartDeliveryOptionsDiscountsGenerateRun(input) {
  const config = configFromInput(input);
  if (!config || !config.applyShipping || !hasClass(input, "SHIPPING")) return { operations: [] };
  const groups = input.cart.deliveryGroups || [];
  if (!groups.length || !input.cart.lines.length) return { operations: [] };
  const { reached } = reachedTiers(input, config);
  if (!reached.some((t) => t.reward === "shipping")) return { operations: [] };
  return {
    operations: [
      {
        deliveryDiscountsAdd: {
          candidates: groups.map((/** @type {any} */ g) => ({
            message: config.title,
            targets: [{ deliveryGroup: { id: g.id } }],
            value: { percentage: { value: 100 } },
          })),
          selectionStrategy: "ALL",
        },
      },
    ],
  };
}
