/**
 * Coupon rules shared by the checkout functions and the app server.
 * No dependencies: bundled into extensions/* as well.
 */
import {
  identityHash,
  identityKeys,
  normalizeCustomerId,
  normalizeEmail,
  normalizePhone,
  packedHas,
} from "./identity";

export type AudienceMode = "all" | "only" | "except";

/** Stored on each managed discount as the metafield `$app:promo-limits.config`. */
export interface LimitConfig {
  v: 1;
  /** The code, for messages. */
  code: string;
  /** Orders allowed per buyer; 0 = unlimited. */
  limit: number;
  audience: AudienceMode;
  /** Customer tags for the audience ("customer categories"). */
  tags: string[];
  /** Packed fixed-width hashes of identities that reached the limit. */
  blocked: string;
  /** Store country calling code for phones typed without one. */
  cc: string;
}

/** Stored on app-owned discounts as `$app:promo-limits.discount` ("own discount" mode). */
export interface DiscountConfig {
  v: 1;
  code: string;
  /** Percent for every product not in a listed collection. */
  orderPercent: number;
  /** First matching collection wins; 0% = no discount for that collection. */
  categories: { id: string; percent: number }[];
  /** Skip items that have a compare-at price above the current price. */
  excludeOnSale: boolean;
}

export interface Buyer {
  customerId?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Customer tags among the configured audience tags (only for logged-in customers). */
  tags?: string[];
  loggedIn?: boolean;
}

export type Verdict = { ok: true } | { ok: false; reason: "limit" | "audience"; matched?: "email" | "phone" | "customer" };

/** Normalized identity keys of a buyer as seen at checkout or on an order. */
export function buyerKeys(b: Buyer, cc: string): string[] {
  return identityKeys({
    customerId: normalizeCustomerId(b.customerId),
    email: normalizeEmail(b.email),
    phone: normalizePhone(b.phone, cc),
  });
}

export function audienceAllows(cfg: Pick<LimitConfig, "audience" | "tags">, buyer: Buyer): boolean {
  if (cfg.audience === "all" || !cfg.tags.length) return true;
  const wanted = cfg.tags.map((t) => t.trim().toLowerCase());
  const has = (buyer.tags ?? []).some((t) => wanted.indexOf(t.trim().toLowerCase()) >= 0);
  return cfg.audience === "only" ? has : !has;
}

export function evaluate(cfg: LimitConfig, buyer: Buyer): Verdict {
  if (!audienceAllows(cfg, buyer)) return { ok: false, reason: "audience" };
  if (cfg.limit > 0 && cfg.blocked) {
    for (const key of buyerKeys(buyer, cfg.cc || "1")) {
      if (packedHas(cfg.blocked, identityHash(key))) {
        const kind = key.charAt(0);
        return { ok: false, reason: "limit", matched: kind === "e" ? "email" : kind === "p" ? "phone" : "customer" };
      }
    }
  }
  return { ok: true };
}

/** Accepts anything from a metafield and returns a usable config or null. */
export function parseLimitConfig(raw: unknown): LimitConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.code !== "string") return null;
  const audience = r.audience === "only" || r.audience === "except" ? r.audience : "all";
  return {
    v: 1,
    code: r.code,
    limit: Math.max(0, Math.floor(Number(r.limit) || 0)),
    audience,
    tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === "string") : [],
    blocked: typeof r.blocked === "string" ? r.blocked : "",
    cc: typeof r.cc === "string" && r.cc ? r.cc : "1",
  };
}

export function parseDiscountConfig(raw: unknown): DiscountConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const pct = (x: unknown) => Math.min(100, Math.max(0, Number(x) || 0));
  return {
    v: 1,
    code: typeof r.code === "string" ? r.code : "",
    orderPercent: pct(r.orderPercent),
    categories: Array.isArray(r.categories)
      ? r.categories
          .filter((c): c is { id: string; percent: unknown } => !!c && typeof (c as { id?: unknown }).id === "string")
          .map((c) => ({ id: c.id, percent: pct(c.percent) }))
      : [],
    excludeOnSale: r.excludeOnSale !== false,
  };
}

type Lang = "en" | "es" | "pt";

const MESSAGES: Record<Lang, Record<"limit" | "limitN" | "audience", string>> = {
  en: {
    limit: "Promo code {code} has already been used with this email or phone. Remove the code to place your order.",
    limitN: "Promo code {code} can be used {n} times per customer, and that limit has been reached. Remove the code to place your order.",
    audience: "Promo code {code} isn't available for your account. Remove the code to place your order.",
  },
  es: {
    limit: "El código {code} ya se usó con este correo o teléfono. Quita el código para completar tu pedido.",
    limitN: "El código {code} se puede usar {n} veces por cliente y ya alcanzaste ese límite. Quita el código para completar tu pedido.",
    audience: "El código {code} no está disponible para tu cuenta. Quita el código para completar tu pedido.",
  },
  pt: {
    limit: "O cupom {code} já foi usado com este e-mail ou telefone. Remova o cupom para finalizar o pedido.",
    limitN: "O cupom {code} pode ser usado {n} vezes por cliente e esse limite foi atingido. Remova o cupom para finalizar o pedido.",
    audience: "O cupom {code} não está disponível para a sua conta. Remova o cupom para finalizar o pedido.",
  },
};

export function langOf(isoCode: string | null | undefined): Lang {
  const l = (isoCode ?? "").toLowerCase();
  if (l.indexOf("es") === 0) return "es";
  if (l.indexOf("pt") === 0) return "pt";
  return "en";
}

export function refusalMessage(lang: Lang, reason: "limit" | "audience", code: string, limit: number): string {
  const tpl = reason === "audience" ? MESSAGES[lang].audience : limit > 1 ? MESSAGES[lang].limitN : MESSAGES[lang].limit;
  return tpl.replace("{code}", code).replace("{n}", String(limit));
}
