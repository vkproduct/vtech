/**
 * Pure pricing engine: rule matching, markup, rounding endings, compare-at handling.
 * No Shopify or database access here, so everything is unit-testable.
 */
import { ceilDiv, fromMinor, isDecimal, roundDiv, toMinor, toScaled } from "./money";

export type ScopeType = "all" | "collection" | "productType" | "vendor" | "tag";
export type CompareAtMode = "keep" | "keepPercent" | "clear";

export interface PricingRule {
  id: string;
  enabled: boolean;
  scopeType: ScopeType;
  /** collection GID, product type, vendor or tag (ignored for "all") */
  scopeValue: string;
  /** inclusive bounds, decimal strings; empty = open */
  costMin: string;
  costMax: string;
  /** markup in %, decimal string, e.g. "50" or "33.5" */
  markupPercent: string;
  /** fixed amount added after the markup, decimal string */
  addAmount: string;
  /** rounding ending, see ROUNDING_PRESETS; "" = no rounding (cent precision) */
  rounding: string;
}

export interface PricingSettings {
  allowDecrease: boolean;
  compareAtMode: CompareAtMode;
  /** product tag that excludes a product from repricing; "" = none */
  excludeTag: string;
}

export interface VariantInput {
  variantId: string;
  productId: string;
  cost: string | null;
  price: string;
  compareAtPrice: string | null;
  productType: string;
  vendor: string;
  tags: string[];
  /** collection GIDs the product belongs to (only needed for collection rules) */
  collectionIds: string[];
}

export type SkipReason =
  | "no_cost"
  | "excluded_tag"
  | "no_rule"
  | "decrease_blocked"
  | "invalid_rounding";

export type PriceResult =
  | {
      status: "change";
      ruleId: string;
      newPrice: string;
      newCompareAtPrice: string | null;
    }
  | { status: "unchanged"; ruleId: string }
  | {
      status: "skip";
      reason: SkipReason;
      ruleId?: string;
      newPrice?: string;
    };

/**
 * Rounding presets. An ending "X" rounds the price UP to the nearest value
 * whose last digits equal X. The number of integer digits in X sets the step:
 *   ".99"  → x.99      (12.10 → 12.99)
 *   "9"    → …9        (705 → 709)
 *   "9.99" → …9.99     (705 → 709.99)
 *   "90"   → …90       (705 → 790)
 *   "99"   → …99       (705 → 799)
 *   "990"  → …990      (705 → 990)
 */
export const ROUNDING_PRESETS = [
  "",
  ".00",
  ".99",
  ".95",
  ".49",
  "9",
  "9.99",
  "90",
  "99",
  "99.99",
  "990",
  "900",
  "999",
] as const;

const ENDING_RE = /^(\d*)(?:\.(\d+))?$/;

export function isValidRounding(ending: string, digits: number): boolean {
  if (ending === "") return true;
  const m = ENDING_RE.exec(ending);
  if (!m || (m[1] === "" && m[2] === undefined)) return false;
  if (m[1].length > 6) return false;
  return (m[2]?.length ?? 0) <= digits;
}

/** Round minor units up to the given ending. */
export function applyRounding(minor: bigint, ending: string, digits: number): bigint {
  if (ending === "") return minor;
  const m = ENDING_RE.exec(ending);
  if (!m || !isValidRounding(ending, digits)) {
    throw new Error(`Invalid rounding ending "${ending}"`);
  }
  const intDigits = m[1].length;
  const step = 10n ** BigInt(intDigits + digits);
  const end = toMinor(ending.startsWith(".") ? `0${ending}` : ending, digits);
  let candidate = (minor / step) * step + end;
  if (minor < 0n) candidate = end; // prices are never negative, defensive only
  if (candidate < minor) candidate += step;
  return candidate;
}

/** cost × (1 + markup/100) + add, rounded up to the minor unit, then to the ending. */
export function computePrice(
  cost: string,
  rule: Pick<PricingRule, "markupPercent" | "addAmount" | "rounding">,
  digits: number,
): string {
  const costMinor = toMinor(cost, digits);
  const pctScaled = toScaled(rule.markupPercent || "0", 4); // 50 → 500000
  const ONE = 1_000_000n; // 100% scaled by 10^4
  let minor = ceilDiv(costMinor * (ONE + pctScaled), ONE);
  if (rule.addAmount) minor += toMinor(rule.addAmount, digits);
  if (minor < 0n) minor = 0n;
  minor = applyRounding(minor, rule.rounding, digits);
  return fromMinor(minor, digits);
}

function eq(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function ruleMatches(rule: PricingRule, v: VariantInput, costMinor: bigint, digits: number): boolean {
  if (!rule.enabled) return false;
  if (rule.costMin && costMinor < toMinor(rule.costMin, digits)) return false;
  if (rule.costMax && costMinor > toMinor(rule.costMax, digits)) return false;
  switch (rule.scopeType) {
    case "all":
      return true;
    case "collection":
      return v.collectionIds.includes(rule.scopeValue);
    case "productType":
      return eq(v.productType, rule.scopeValue);
    case "vendor":
      return eq(v.vendor, rule.scopeValue);
    case "tag":
      return v.tags.some((t) => eq(t, rule.scopeValue));
    default:
      return false;
  }
}

export function hasTag(tags: string[], tag: string): boolean {
  return !!tag.trim() && tags.some((t) => eq(t, tag));
}

function newCompareAt(
  mode: CompareAtMode,
  oldPrice: string,
  oldCompareAt: string | null,
  newPrice: string,
  digits: number,
): string | null {
  if (mode === "clear") return null;
  if (mode === "keep" || !oldCompareAt || !isDecimal(oldCompareAt)) return oldCompareAt;
  const op = toMinor(oldPrice, digits);
  const oc = toMinor(oldCompareAt, digits);
  if (op <= 0n || oc <= op) return oldCompareAt; // no real discount to preserve
  const np = toMinor(newPrice, digits);
  return fromMinor(roundDiv(np * oc, op), digits);
}

function sameMoney(a: string | null, b: string | null, digits: number): boolean {
  if (a == null || a === "" || b == null || b === "") return (a || null) === (b || null);
  return toMinor(a, digits) === toMinor(b, digits);
}

/** Decide what happens to one variant. Rules are evaluated in order; the first match wins. */
export function priceVariant(
  v: VariantInput,
  rules: PricingRule[],
  settings: PricingSettings,
  digits: number,
): PriceResult {
  if (hasTag(v.tags, settings.excludeTag)) return { status: "skip", reason: "excluded_tag" };
  if (!v.cost || !isDecimal(v.cost)) return { status: "skip", reason: "no_cost" };
  const costMinor = toMinor(v.cost, digits);
  if (costMinor <= 0n) return { status: "skip", reason: "no_cost" };

  const rule = rules.find((r) => ruleMatches(r, v, costMinor, digits));
  if (!rule) return { status: "skip", reason: "no_rule" };
  if (!isValidRounding(rule.rounding, digits)) {
    return { status: "skip", reason: "invalid_rounding", ruleId: rule.id };
  }

  const newPrice = computePrice(v.cost, rule, digits);
  const oldMinor = isDecimal(v.price) ? toMinor(v.price, digits) : 0n;
  if (!settings.allowDecrease && toMinor(newPrice, digits) < oldMinor) {
    return { status: "skip", reason: "decrease_blocked", ruleId: rule.id, newPrice };
  }
  const compareAt = newCompareAt(settings.compareAtMode, v.price, v.compareAtPrice, newPrice, digits);
  if (sameMoney(newPrice, v.price, digits) && sameMoney(compareAt, v.compareAtPrice, digits)) {
    return { status: "unchanged", ruleId: rule.id };
  }
  return { status: "change", ruleId: rule.id, newPrice, newCompareAtPrice: compareAt };
}

/** Validation for the rule editor. Returns i18n keys of errors by field. */
export function validateRule(r: PricingRule, digits: number): Record<string, string> {
  const errors: Record<string, string> = {};
  const nonNeg = (s: string) => isDecimal(s) && !s.trim().startsWith("-");
  if (r.scopeType !== "all" && !r.scopeValue.trim()) errors.scopeValue = "errors.required";
  if (r.costMin && !nonNeg(r.costMin)) errors.costMin = "errors.number";
  if (r.costMax && !nonNeg(r.costMax)) errors.costMax = "errors.number";
  if (
    !errors.costMin &&
    !errors.costMax &&
    r.costMin &&
    r.costMax &&
    toMinor(r.costMin, digits) > toMinor(r.costMax, digits)
  ) {
    errors.costMax = "errors.range";
  }
  if (!nonNeg(r.markupPercent || "0")) errors.markupPercent = "errors.number";
  if (r.addAmount && !isDecimal(r.addAmount)) errors.addAmount = "errors.number";
  if (!isValidRounding(r.rounding, digits)) errors.rounding = "errors.rounding";
  return errors;
}
