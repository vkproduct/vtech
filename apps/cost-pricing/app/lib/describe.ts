import { computePrice, isValidRounding } from "./pricing";
import { currencyDigits, formatMoney } from "./money";
import { translate, type Locale } from "./i18n";

export interface RuleLike {
  scopeType: string;
  scopeValue: string;
  scopeLabel: string;
  costMin: string;
  costMax: string;
  markupPercent: string;
  addAmount: string;
  rounding: string;
}

export function describeScope(r: RuleLike, locale: Locale): string {
  const label = translate(locale, `scope.${r.scopeType}`);
  if (r.scopeType === "all") return label;
  return `${label}: ${r.scopeLabel || r.scopeValue}`;
}

export function describeRange(r: RuleLike, locale: Locale, currency: string): string {
  const f = (v: string) => formatMoney(v, currency, locale);
  if (r.costMin && r.costMax) return `${f(r.costMin)} – ${f(r.costMax)}`;
  if (r.costMin) return translate(locale, "rules.from", { value: f(r.costMin) });
  if (r.costMax) return translate(locale, "rules.upTo", { value: f(r.costMax) });
  return translate(locale, "rules.anyCost");
}

export function describeRounding(ending: string, locale: Locale): string {
  if (!ending) return translate(locale, "rounding.none");
  return `…${ending}`;
}

/** Sample cost used to show what a rule does: the lower bound of its range, or 470. */
export function example(r: RuleLike, locale: Locale, currency: string): string {
  const digits = currencyDigits(currency);
  const sample = r.costMin && Number(r.costMin) > 0 ? r.costMin : r.costMax && Number(r.costMax) < 470 ? r.costMax : "470";
  if (!isValidRounding(r.rounding, digits)) return translate(locale, "errors.rounding");
  try {
    const price = computePrice(sample, r, digits);
    return `${formatMoney(sample, currency, locale)} → ${formatMoney(price, currency, locale)}`;
  } catch {
    return "—";
  }
}
