/**
 * Cart and Checkout Validation: blocks checkout while a managed promo code is
 * applied and the buyer has used it up (by account, email or phone) or is
 * outside the code's audience. Shopify shows the message under the email
 * field as soon as the buyer enters it; the order can't be placed.
 */
import { evaluate, langOf, parseLimitConfig, refusalMessage } from "../../../app/lib/rules";

export interface ValidationInput {
  buyerJourney?: { step?: string | null } | null;
  localization?: { language?: { isoCode?: string | null } | null } | null;
  cart: {
    buyerIdentity?: {
      email?: string | null;
      phone?: string | null;
      customer?: {
        id: string;
        email?: string | null;
        hasTags?: { tag: string; hasTag: boolean }[] | null;
      } | null;
    } | null;
    billingAddress?: { phone?: string | null } | null;
    discountApplications?: { metafield?: { jsonValue?: unknown } | null }[] | null;
  };
}

export interface ValidationError {
  message: string;
  target: string;
}

export interface ValidationResult {
  operations: { validationAdd: { errors: ValidationError[] } }[];
}

export function cartValidationsGenerateRun(input: ValidationInput): ValidationResult {
  const errors: ValidationError[] = [];
  const identity = input.cart.buyerIdentity ?? null;
  const customer = identity?.customer ?? null;
  const lang = langOf(input.localization?.language?.isoCode);
  const seen: Record<string, boolean> = {};

  for (const app of input.cart.discountApplications ?? []) {
    const cfg = parseLimitConfig(app.metafield?.jsonValue);
    if (!cfg || seen[cfg.code.toLowerCase()]) continue;
    seen[cfg.code.toLowerCase()] = true;

    const buyer = {
      customerId: customer?.id ?? null,
      email: identity?.email || customer?.email || null,
      phone: identity?.phone || input.cart.billingAddress?.phone || null,
      tags: (customer?.hasTags ?? []).filter((t) => t.hasTag).map((t) => t.tag),
      loggedIn: !!customer,
    };
    // Guests can't be checked against "only for customers tagged …" until they log in.
    const verdict = evaluate(cfg, buyer);
    if (verdict.ok) continue;
    errors.push({
      message: refusalMessage(lang, verdict.reason, cfg.code, cfg.limit),
      target: verdict.reason === "limit" && verdict.matched === "phone" && identity?.phone
        ? "$.cart.buyerIdentity.phone"
        : identity?.email
          ? "$.cart.buyerIdentity.email"
          : "$.cart",
    });
  }

  return { operations: errors.length ? [{ validationAdd: { errors } }] : [] };
}
