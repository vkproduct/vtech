/**
 * Pure stock logic: threshold resolution, low/out levels, alert transitions,
 * sales forecast, reorder quantity and turnover. No I/O here, so it is unit-tested directly.
 */
import { currencyDigits, fromMinor, toMinor, isDecimal } from "./money";

export type Level = "ok" | "low" | "out";
export type Reason = "qty" | "days";
export type EventKind = "low" | "out" | "back";

/** Parses a threshold typed by a merchant ("5", "0.5", "0,5", "-1"). Empty / invalid → null. */
export function parseThreshold(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const s = String(raw).trim().replace(",", ".");
  if (s === "") return null;
  if (!/^-?\d+(\.\d+)?$/.test(s) && !/^-?\d*\.\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  if (n < 0 && n !== -1) return null;
  return n;
}

/** Canonical text for storage ("0,5" → "0.5"); empty string for invalid input. */
export function normalizeThreshold(raw: string | null | undefined): string {
  const n = parseThreshold(raw);
  return n == null ? "" : String(n);
}

export const EXCLUDED = -1;

export interface ThresholdRules {
  variant: Map<string, { threshold: string; packSize?: number | null }>;
  product: Map<string, { threshold: string; packSize?: number | null }>;
  collection: Map<string, { threshold: string }>;
  location: Map<string, string>;
  defaultThreshold: string;
}

export interface ItemRef {
  variantId: string;
  productId: string;
  collectionIds: string[];
}

export interface ResolvedThreshold {
  /** null = item excluded from tracking (threshold -1) */
  threshold: number | null;
  source: "variant" | "product" | "collection" | "location" | "default";
  packSize: number;
}

/**
 * Priority: variant → product → collection → location → general.
 * With several matching collections the highest threshold wins (the cautious choice).
 */
export function resolveThreshold(item: ItemRef, rules: ThresholdRules, locationId?: string | null): ResolvedThreshold {
  const v = rules.variant.get(item.variantId);
  const p = rules.product.get(item.productId);
  const packSize = Math.max(1, Math.floor(v?.packSize ?? p?.packSize ?? 1) || 1);
  const pick = (raw: string | undefined, source: ResolvedThreshold["source"]): ResolvedThreshold | null => {
    const n = parseThreshold(raw);
    if (n == null) return null;
    return { threshold: n === EXCLUDED ? null : n, source, packSize };
  };
  const fromVariant = pick(v?.threshold, "variant");
  if (fromVariant) return fromVariant;
  const fromProduct = pick(p?.threshold, "product");
  if (fromProduct) return fromProduct;

  let best: number | null = null;
  let excluded = false;
  for (const id of item.collectionIds) {
    const n = parseThreshold(rules.collection.get(id)?.threshold);
    if (n == null) continue;
    if (n === EXCLUDED) excluded = true;
    else best = best == null ? n : Math.max(best, n);
  }
  if (best != null) return { threshold: best, source: "collection", packSize };
  if (excluded) return { threshold: null, source: "collection", packSize };

  if (locationId) {
    const fromLocation = pick(rules.location.get(locationId), "location");
    if (fromLocation) return fromLocation;
  }
  const n = parseThreshold(rules.defaultThreshold);
  if (n === EXCLUDED) return { threshold: null, source: "default", packSize };
  return { threshold: n ?? 0, source: "default", packSize };
}

export interface LevelInput {
  qty: number;
  threshold: number;
  perDay: number;
  /** 0 = days rule off */
  daysThreshold: number;
}

/** "Falls to the threshold" counts as low: qty ≤ threshold. Zero or below is out of stock. */
export function evaluateLevel({ qty, threshold, perDay, daysThreshold }: LevelInput): { level: Level; reason: Reason } {
  if (qty <= 0) return { level: "out", reason: "qty" };
  if (qty <= threshold + 1e-9) return { level: "low", reason: "qty" };
  if (daysThreshold > 0 && perDay > 0 && qty / perDay < daysThreshold) return { level: "low", reason: "days" };
  return { level: "ok", reason: "qty" };
}

export interface NotifyPrefs {
  notifyLow: boolean;
  notifyOut: boolean;
  notifyBack: boolean;
}

/**
 * Which alert (if any) a level change produces. Same level → nothing, so an item
 * is never re-sent until its level changes. Restocking from out → low/ok is "back in stock";
 * low → ok just clears the item silently.
 */
export function transitionEvent(prev: Level, next: Level, prefs: NotifyPrefs): EventKind | null {
  if (prev === next) return null;
  if (next === "out") return prefs.notifyOut ? "out" : null;
  if (prev === "out") return prefs.notifyBack ? "back" : null;
  if (next === "low") return prefs.notifyLow ? "low" : null;
  return null;
}

export interface Forecast {
  perDay: number;
  /** null = no sales in the period (stock lasts indefinitely) */
  daysLeft: number | null;
  reorderQty: number;
}

/**
 * Reorder enough to cover `coverDays` of sales, and at least enough to get back above
 * the threshold; rounded up to the pack size.
 */
export function forecast(opts: {
  qty: number;
  soldInPeriod: number;
  periodDays: number;
  coverDays: number;
  threshold: number | null;
  packSize: number;
}): Forecast {
  const periodDays = Math.min(365, Math.max(1, Math.floor(opts.periodDays) || 1));
  const perDay = Math.max(0, opts.soldInPeriod) / periodDays;
  const onHand = Math.max(0, opts.qty);
  const daysLeft = perDay > 0 ? onHand / perDay : null;
  let target = perDay * Math.max(0, opts.coverDays);
  if (opts.threshold != null) target = Math.max(target, Math.floor(opts.threshold) + 1);
  const need = target - opts.qty;
  const pack = Math.max(1, Math.floor(opts.packSize) || 1);
  const reorderQty = need > 1e-9 ? Math.ceil(need / pack - 1e-9) * pack : 0;
  return { perDay, daysLeft, reorderQty };
}

/** Average of daily end-of-day stock values (plus the current value when today has no snapshot yet). */
export function averageStock(dailyQty: number[]): number | null {
  if (!dailyQty.length) return null;
  return dailyQty.reduce((a, b) => a + Math.max(0, b), 0) / dailyQty.length;
}

/** Days needed to sell the average stock, and number of turns in the period. */
export function turnover(avgStock: number | null, soldInPeriod: number, periodDays: number) {
  if (avgStock == null) return { days: null, turns: null };
  const perDay = soldInPeriod / Math.max(1, periodDays);
  return {
    days: perDay > 0 ? avgStock / perDay : null,
    turns: avgStock > 0 ? soldInPeriod / avgStock : null,
  };
}

/** unit cost × quantity, exact in minor units. Returns null when the cost is unknown. */
export function lineCost(unitCost: string | null | undefined, qty: number, currencyCode: string): string | null {
  if (!isDecimal(unitCost)) return null;
  const digits = currencyDigits(currencyCode);
  return fromMinor(toMinor(unitCost!, digits) * BigInt(Math.max(0, Math.round(qty))), digits);
}

/** Sums decimal strings exactly (nulls ignored). */
export function sumMoney(values: (string | null | undefined)[], currencyCode: string): string {
  const digits = currencyDigits(currencyCode);
  let total = 0n;
  for (const v of values) if (isDecimal(v)) total += toMinor(v!, digits);
  return fromMinor(total, digits);
}

/** Up to 2 decimals, no trailing zeros, locale-aware. */
export function formatQty(n: number | null | undefined, locale = "en"): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);
}
