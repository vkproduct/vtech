import db from "../db.server";

export async function getSettings(shop: string) {
  return db.shopSettings.upsert({ where: { shop }, create: { shop }, update: {} });
}

export async function listRules(shop: string) {
  return db.pricingRule.findMany({ where: { shop }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
}

/** Moves a rule up or down by swapping positions with its neighbour. */
export async function moveRule(shop: string, id: string, direction: "up" | "down") {
  const rules = await listRules(shop);
  const i = rules.findIndex((r) => r.id === id);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= rules.length) return;
  [rules[i], rules[j]] = [rules[j], rules[i]];
  await db.$transaction(
    rules.map((r, position) => db.pricingRule.update({ where: { id: r.id }, data: { position } })),
  );
}

export async function nextPosition(shop: string) {
  const last = await db.pricingRule.findFirst({ where: { shop }, orderBy: { position: "desc" } });
  return (last?.position ?? -1) + 1;
}

/** Removes everything we store for a shop (shop/redact compliance webhook). */
export async function purgeShop(shop: string) {
  await db.$transaction([
    db.priceChange.deleteMany({ where: { run: { shop } } }),
    db.pricingRun.deleteMany({ where: { shop } }),
    db.pricingRule.deleteMany({ where: { shop } }),
    db.costSnapshot.deleteMany({ where: { shop } }),
    db.shopSettings.deleteMany({ where: { shop } }),
    db.session.deleteMany({ where: { shop } }),
  ]);
}
