/**
 * Cart Goals configuration: one JSON document per shop.
 *
 * The same normalized document is
 *  - stored in our database (ShopConfig.configJson),
 *  - published to the storefront as an app-data metafield (theme app extension reads it),
 *  - published (as a smaller subset) to the automatic discount's metafield (Discount Function reads it).
 *
 * Every value coming from a form or an old version goes through `normalizeConfig`.
 */
import type { Locale } from "./i18n";

export const MAX_TIERS = 3;

export type RewardType = "shipping" | "percent" | "gift" | "other";
export const REWARD_TYPES: readonly RewardType[] = ["shipping", "percent", "gift", "other"];

export type Base = "original" | "discounted";
export type Align = "left" | "center" | "right";
export type CartPlacement = "top" | "selector" | "block";
export type ProductPlacement = "auto" | "block";

export interface Tier {
  /** Threshold in the shop's base currency, major units (e.g. 50 = $50.00). */
  amount: number;
  reward: RewardType;
  /** Discount percent for reward = "percent". */
  percent: number;
  /** Gift product variant (reward = "gift"). */
  giftVariantId: string;
  giftTitle: string;
  /** Used in texts: "... away from {goal}" -> "free shipping". */
  goalLabel: string;
  /** Used in texts: "You've unlocked {reward}" -> "free shipping". */
  rewardLabel: string;
}

export interface Texts {
  empty: string;
  none: string;
  partial: string;
  all: string;
}

export interface Style {
  /** Empty = inherit the theme font. */
  fontFamily: string;
  fontSize: number;
  fontWeight: "400" | "500" | "600" | "700";
  italic: boolean;
  boldAmount: boolean;
  align: Align;
  textColor: string;
  bgColor: string;
  barColor: string;
  trackColor: string;
  radius: number;
  showLabels: boolean;
}

export interface Config {
  version: 1;
  enabled: boolean;
  tiers: Tier[];
  base: Base;
  discount: {
    /** Apply the percent discount of the highest reached tier automatically. */
    enabled: boolean;
    /** Round the discount to whole currency units. */
    round: boolean;
    /** Title shown to the customer ("Order value discount"). */
    title: string;
    /** Allow combining with other order discounts (discount codes). */
    combineOrder: boolean;
    /** Apply free shipping through the discount (off = only announced, set it up in Shipping). */
    applyShipping: boolean;
  };
  gift: {
    /** Add the gift to the cart automatically when the tier is reached, remove it when it is not. */
    autoAdd: boolean;
  };
  texts: Texts;
  style: Style;
  placement: {
    cart: CartPlacement;
    cartSelector: string;
    drawer: boolean;
    drawerSelector: string;
    product: ProductPlacement;
    productSelector: string;
  };
}

export const DEFAULT_TEXTS: Record<Locale, Texts> = {
  en: {
    empty: "Spend {threshold} and get {goal}",
    none: "Only {remaining} away from {goal}!",
    partial: "You've unlocked {reward}! Add {remaining} more for {goal}.",
    all: "Congrats! You've unlocked {rewards}.",
  },
  es: {
    empty: "Compra {threshold} y obtén {goal}",
    none: "¡Te faltan solo {remaining} para {goal}!",
    partial: "¡Desbloqueaste {reward}! Agrega {remaining} más para {goal}.",
    all: "¡Felicidades! Desbloqueaste {rewards}.",
  },
  pt: {
    empty: "Compre {threshold} e ganhe {goal}",
    none: "Faltam só {remaining} para {goal}!",
    partial: "Você desbloqueou {reward}! Adicione mais {remaining} para {goal}.",
    all: "Parabéns! Você desbloqueou {rewards}.",
  },
};

const DEFAULT_LABELS: Record<Locale, Record<RewardType, { goal: string; reward: string }>> = {
  en: {
    shipping: { goal: "free shipping", reward: "free shipping" },
    percent: { goal: "{percent}% off", reward: "{percent}% off" },
    gift: { goal: "a free gift", reward: "a free gift" },
    other: { goal: "a bonus", reward: "a bonus" },
  },
  es: {
    shipping: { goal: "envío gratis", reward: "envío gratis" },
    percent: { goal: "{percent}% de descuento", reward: "{percent}% de descuento" },
    gift: { goal: "un regalo", reward: "un regalo" },
    other: { goal: "un bono", reward: "un bono" },
  },
  pt: {
    shipping: { goal: "frete grátis", reward: "frete grátis" },
    percent: { goal: "{percent}% de desconto", reward: "{percent}% de desconto" },
    gift: { goal: "um brinde", reward: "um brinde" },
    other: { goal: "um bônus", reward: "um bônus" },
  },
};

export const DISCOUNT_TITLE: Record<Locale, string> = {
  en: "Order value discount",
  es: "Descuento por monto del pedido",
  pt: "Desconto pelo valor do pedido",
};

export function defaultLabels(locale: Locale, reward: RewardType, percent: number) {
  const l = DEFAULT_LABELS[locale][reward];
  const p = String(percent);
  return { goal: l.goal.replace("{percent}", p), reward: l.reward.replace("{percent}", p) };
}

export function defaultConfig(locale: Locale = "en"): Config {
  const ship = defaultLabels(locale, "shipping", 0);
  const pct = defaultLabels(locale, "percent", 10);
  return {
    version: 1,
    enabled: true,
    tiers: [
      { amount: 50, reward: "shipping", percent: 0, giftVariantId: "", giftTitle: "", goalLabel: ship.goal, rewardLabel: ship.reward },
      { amount: 100, reward: "percent", percent: 10, giftVariantId: "", giftTitle: "", goalLabel: pct.goal, rewardLabel: pct.reward },
    ],
    base: "original",
    discount: { enabled: true, round: false, title: DISCOUNT_TITLE[locale], combineOrder: false, applyShipping: false },
    gift: { autoAdd: true },
    texts: { ...DEFAULT_TEXTS[locale] },
    style: {
      fontFamily: "",
      fontSize: 15,
      fontWeight: "400",
      italic: false,
      boldAmount: true,
      align: "center",
      textColor: "#1a1a1a",
      bgColor: "#f4f6f8",
      barColor: "#008060",
      trackColor: "#dfe3e8",
      radius: 8,
      showLabels: true,
    },
    placement: {
      cart: "top",
      cartSelector: "",
      drawer: true,
      drawerSelector: "",
      product: "auto",
      productSelector: "",
    },
  };
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any -- normalizes untrusted JSON */

const HEX = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i;

function num(v: any, def: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(",", "."));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function str(v: any, def: string, maxLen = 300): string {
  if (typeof v !== "string") return def;
  return v.slice(0, maxLen);
}

function bool(v: any, def: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (v === "on" || v === "true") return true;
  if (v === "" || v === "false" || v === "off") return false;
  return def;
}

function oneOf<T extends string>(v: any, allowed: readonly T[], def: T): T {
  return allowed.includes(v) ? v : def;
}

function color(v: any, def: string): string {
  return typeof v === "string" && HEX.test(v.trim()) ? v.trim() : def;
}

/** Only characters that are safe inside a CSS font-family declaration. */
function fontFamily(v: any): string {
  if (typeof v !== "string") return "";
  return v.replace(/[^\w\s,'"-]/g, "").slice(0, 120).trim();
}

/** A CSS selector stored as text; angle brackets and braces are never needed. */
function selector(v: any): string {
  if (typeof v !== "string") return "";
  return v.replace(/[<>{}]/g, "").slice(0, 300).trim();
}

/** Accepts "gid://shopify/ProductVariant/123" or "123"; returns the gid or "". */
export function variantGid(v: any): string {
  const s = String(v ?? "").trim();
  const m = s.match(/^(?:gid:\/\/shopify\/ProductVariant\/)?(\d+)$/);
  return m ? `gid://shopify/ProductVariant/${m[1]}` : "";
}

export function normalizeConfig(raw: any, locale: Locale = "en"): Config {
  const d = defaultConfig(locale);
  const r = raw && typeof raw === "object" ? raw : {};

  const tiers: Tier[] = (Array.isArray(r.tiers) ? r.tiers : d.tiers)
    .map((t: any): Tier => {
      const reward = oneOf(t?.reward, REWARD_TYPES, "other");
      const percent = reward === "percent" ? Math.round(num(t?.percent, 10, 0, 100) * 100) / 100 : 0;
      const labels = defaultLabels(locale, reward, percent);
      return {
        amount: Math.round(num(t?.amount, 0, 0, 1e9) * 100) / 100,
        reward,
        percent,
        giftVariantId: reward === "gift" ? variantGid(t?.giftVariantId) : "",
        giftTitle: reward === "gift" ? str(t?.giftTitle, "", 200) : "",
        goalLabel: str(t?.goalLabel, "", 120).trim() || labels.goal,
        rewardLabel: str(t?.rewardLabel, "", 120).trim() || labels.reward,
      };
    })
    .filter((t: Tier) => t.amount > 0)
    .sort((a: Tier, b: Tier) => a.amount - b.amount)
    // Two tiers with the same threshold make no sense; keep the first.
    .filter((t: Tier, i: number, all: Tier[]) => i === 0 || all[i - 1].amount !== t.amount)
    .slice(0, MAX_TIERS);

  const disc = r.discount ?? {};
  const texts = r.texts ?? {};
  const style = r.style ?? {};
  const pl = r.placement ?? {};

  return {
    version: 1,
    enabled: bool(r.enabled, d.enabled),
    tiers,
    base: oneOf(r.base, ["original", "discounted"] as const, d.base),
    discount: {
      enabled: bool(disc.enabled, d.discount.enabled),
      round: bool(disc.round, d.discount.round),
      title: str(disc.title, "", 100).trim() || d.discount.title,
      combineOrder: bool(disc.combineOrder, d.discount.combineOrder),
      applyShipping: bool(disc.applyShipping, d.discount.applyShipping),
    },
    gift: { autoAdd: bool(r.gift?.autoAdd, d.gift.autoAdd) },
    texts: {
      empty: str(texts.empty, d.texts.empty, 500),
      none: str(texts.none, d.texts.none, 500),
      partial: str(texts.partial, d.texts.partial, 500),
      all: str(texts.all, d.texts.all, 500),
    },
    style: {
      fontFamily: fontFamily(style.fontFamily),
      fontSize: Math.round(num(style.fontSize, d.style.fontSize, 10, 32)),
      fontWeight: oneOf(String(style.fontWeight ?? ""), ["400", "500", "600", "700"] as const, d.style.fontWeight),
      italic: bool(style.italic, d.style.italic),
      boldAmount: bool(style.boldAmount, d.style.boldAmount),
      align: oneOf(style.align, ["left", "center", "right"] as const, d.style.align),
      textColor: color(style.textColor, d.style.textColor),
      bgColor: color(style.bgColor, d.style.bgColor),
      barColor: color(style.barColor, d.style.barColor),
      trackColor: color(style.trackColor, d.style.trackColor),
      radius: Math.round(num(style.radius, d.style.radius, 0, 40)),
      showLabels: bool(style.showLabels, d.style.showLabels),
    },
    placement: {
      cart: oneOf(pl.cart, ["top", "selector", "block"] as const, d.placement.cart),
      cartSelector: selector(pl.cartSelector),
      drawer: bool(pl.drawer, d.placement.drawer),
      drawerSelector: selector(pl.drawerSelector),
      product: oneOf(pl.product, ["auto", "block"] as const, d.placement.product),
      productSelector: selector(pl.productSelector),
    },
  };
}

/** Problems the merchant should see next to the settings. */
export function configWarnings(c: Config): string[] {
  const w: string[] = [];
  if (c.tiers.length === 0) w.push("noTiers");
  if (c.tiers.some((t) => t.reward === "gift" && !t.giftVariantId)) w.push("giftMissing");
  if (c.tiers.some((t) => t.reward === "shipping") && !c.discount.applyShipping) w.push("shippingSetup");
  if (c.tiers.some((t) => t.reward === "percent") && !c.discount.enabled) w.push("discountOff");
  return w;
}

/** The subset the Discount Function needs (kept small: function input size is limited). */
export interface FunctionConfig {
  tiers: { amount: number; reward: RewardType; percent: number; giftVariantId: string }[];
  discountEnabled: boolean;
  round: boolean;
  title: string;
  applyShipping: boolean;
}

export function functionConfig(c: Config): FunctionConfig {
  return {
    tiers: c.tiers.map((t) => ({
      amount: t.amount,
      reward: t.reward,
      percent: t.percent,
      giftVariantId: t.giftVariantId,
    })),
    discountEnabled: c.enabled && c.discount.enabled,
    round: c.discount.round,
    title: c.discount.title,
    applyShipping: c.enabled && c.discount.applyShipping,
  };
}

/** What the storefront widget needs; gift ids become numeric for the Ajax Cart API. */
export function storefrontConfig(c: Config) {
  return {
    ...c,
    tiers: c.tiers.map((t) => ({
      ...t,
      giftVariantId: t.giftVariantId ? t.giftVariantId.split("/").pop() : "",
    })),
  };
}

/**
 * Builds a config from the flat form fields of the settings page
 * (tier0.amount, discount.enabled, style.barColor ...).
 */
export function configFromForm(f: Record<string, string>, locale: Locale): Config {
  const nested: any = {};
  for (const [key, value] of Object.entries(f)) {
    const parts = key.split(".");
    let o = nested;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] ??= {};
    o[parts[parts.length - 1]] = value;
  }
  const tiers: any[] = [];
  for (let i = 0; i < MAX_TIERS; i++) {
    const t = nested[`tier${i}`];
    if (t && String(t.amount ?? "").trim() !== "") tiers.push(t);
  }
  // Unchecked checkboxes are sent as "", which normalizeConfig reads as false.
  return normalizeConfig({ ...nested, tiers }, locale);
}
