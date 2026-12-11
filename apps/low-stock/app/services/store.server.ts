import db from "../db.server";
import type { ThresholdRules } from "../lib/stock";
import type { ShopLocation } from "./catalog.server";

export async function getSettings(shop: string) {
  return db.shopSettings.upsert({ where: { shop }, create: { shop }, update: {} });
}

export type Settings = Awaited<ReturnType<typeof getSettings>>;

export async function loadRules(shop: string, defaultThreshold: string): Promise<ThresholdRules> {
  const [rules, locations] = await Promise.all([
    db.thresholdRule.findMany({ where: { shop } }),
    db.locationSetting.findMany({ where: { shop } }),
  ]);
  const out: ThresholdRules = {
    variant: new Map(),
    product: new Map(),
    collection: new Map(),
    location: new Map(locations.filter((l) => l.threshold !== "").map((l) => [l.locationId, l.threshold])),
    defaultThreshold,
  };
  for (const r of rules) {
    if (r.scope === "variant") out.variant.set(r.targetId, { threshold: r.threshold, packSize: r.packSize });
    else if (r.scope === "product") out.product.set(r.targetId, { threshold: r.threshold, packSize: r.packSize });
    else if (r.scope === "collection") out.collection.set(r.targetId, { threshold: r.threshold });
  }
  return out;
}

/** Adds new locations (included by default), refreshes names, drops deleted ones. */
export async function syncLocations(shop: string, locations: ShopLocation[]) {
  const existing = await db.locationSetting.findMany({ where: { shop } });
  const known = new Map(existing.map((l) => [l.locationId, l]));
  const ids = new Set(locations.map((l) => l.id));
  const ops = [];
  for (const l of locations) {
    const row = known.get(l.id);
    if (!row) ops.push(db.locationSetting.create({ data: { shop, locationId: l.id, name: l.name } }));
    else if (row.name !== l.name)
      ops.push(db.locationSetting.update({ where: { shop_locationId: { shop, locationId: l.id } }, data: { name: l.name } }));
  }
  const gone = existing.filter((l) => !ids.has(l.locationId)).map((l) => l.locationId);
  if (gone.length) ops.push(db.locationSetting.deleteMany({ where: { shop, locationId: { in: gone } } }));
  if (ops.length) await db.$transaction(ops);
}

/** Removes everything we store for a shop (shop/redact compliance webhook). */
export async function purgeShop(shop: string) {
  await db.$transaction([
    db.alertEvent.deleteMany({ where: { shop } }),
    db.stockState.deleteMany({ where: { shop } }),
    db.stockDaily.deleteMany({ where: { shop } }),
    db.saleLine.deleteMany({ where: { shop } }),
    db.thresholdRule.deleteMany({ where: { shop } }),
    db.locationSetting.deleteMany({ where: { shop } }),
    db.shopSettings.deleteMany({ where: { shop } }),
    db.session.deleteMany({ where: { shop } }),
  ]);
}
