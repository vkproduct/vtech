import db from "../db.server";
import { normalizeConfig, type Config } from "../lib/config";
import { normalizeLocale } from "../lib/i18n";

export async function getShopConfig(shop: string) {
  return db.shopConfig.upsert({ where: { shop }, create: { shop }, update: {} });
}

/** The shop's config, or defaults in the admin's language on first open. */
export function parseConfig(row: { configJson: string; locale: string }): Config {
  let raw: unknown = null;
  try {
    raw = row.configJson ? JSON.parse(row.configJson) : null;
  } catch {
    raw = null;
  }
  return normalizeConfig(raw ?? undefined, normalizeLocale(row.locale));
}

/** Removes everything we store for a shop (shop/redact compliance webhook). */
export async function purgeShop(shop: string) {
  await db.$transaction([
    db.shopConfig.deleteMany({ where: { shop } }),
    db.session.deleteMany({ where: { shop } }),
  ]);
}
