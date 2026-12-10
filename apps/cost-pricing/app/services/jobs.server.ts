/* eslint-disable @typescript-eslint/no-explicit-any -- untyped Admin API JSON and web-component elements */
/**
 * Background pricing jobs: preview, apply, revert, auto-recalculation.
 *
 * Jobs run in-process with the shop's offline token (so they also work from
 * cron and webhooks) and record progress in PricingRun rows that the UI polls.
 */
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import type { AdminGraphql } from "./admin-api.server";
import {
  getShopCurrency,
  getVariantByInventoryItem,
  iterateVariants,
  loadCollectionMembership,
  writePrices,
  type CatalogVariant,
} from "./catalog.server";
import { currencyDigits, isDecimal, toMinor } from "../lib/money";
import { priceVariant, type PricingRule, type PricingSettings } from "../lib/pricing";
import { getSettings, listRules } from "./store.server";

/** Variants are written and logged in chunks of this size. */
export const BATCH_SIZE = 500;
const STALE_MS = 2 * 60 * 60 * 1000;
const ACTIVE = ["queued", "previewing", "applying", "reverting"];
/** Skip reasons worth showing in the preview (the rest are only counted). */
const LOGGED_SKIPS = new Set(["decrease_blocked", "excluded_tag", "invalid_rounding"]);

const running = new Set<string>();

export async function getAdmin(shop: string): Promise<AdminGraphql> {
  const { admin } = await unauthenticated.admin(shop);
  return admin as unknown as AdminGraphql;
}

export async function activeRun(shop: string) {
  const run = await db.pricingRun.findFirst({
    where: { shop, status: { in: ACTIVE } },
    orderBy: { createdAt: "desc" },
  });
  if (run && Date.now() - run.createdAt.getTime() > STALE_MS && !running.has(shop)) {
    await db.pricingRun.update({
      where: { id: run.id },
      data: { status: "failed", error: "Interrupted (server restart?)", finishedAt: new Date() },
    });
    return null;
  }
  return run;
}

/** Runs `fn` in the background, one job per shop at a time. */
function launch(shop: string, runId: string | null, fn: () => Promise<void>) {
  running.add(shop);
  fn()
    .catch(async (err) => {
      console.error(`[cost-pricing] job failed for ${shop}`, err);
      if (runId) {
        await db.pricingRun
          .update({
            where: { id: runId },
            data: { status: "failed", error: String(err?.message ?? err), finishedAt: new Date() },
          })
          .catch(() => {});
      }
    })
    .finally(() => running.delete(shop));
}

interface Context {
  admin: AdminGraphql;
  rules: PricingRule[];
  settings: PricingSettings;
  digits: number;
  membership: Map<string, string[]>;
}

async function loadContext(shop: string, admin: AdminGraphql): Promise<Context> {
  const [settingsRow, ruleRows] = await Promise.all([getSettings(shop), listRules(shop)]);
  const currency = await getShopCurrency(admin);
  if (currency !== settingsRow.currencyCode) {
    await db.shopSettings.update({ where: { shop }, data: { currencyCode: currency } });
  }
  const rules = ruleRows as unknown as PricingRule[];
  const collectionIds = rules
    .filter((r) => r.enabled && r.scopeType === "collection" && r.scopeValue)
    .map((r) => r.scopeValue);
  return {
    admin,
    rules,
    settings: {
      allowDecrease: settingsRow.allowDecrease,
      compareAtMode: settingsRow.compareAtMode as PricingSettings["compareAtMode"],
      excludeTag: settingsRow.excludeTag,
    },
    digits: currencyDigits(currency),
    membership: await loadCollectionMembership(admin, collectionIds),
  };
}

function changeRow(runId: string, v: CatalogVariant) {
  return {
    runId,
    variantId: v.variantId,
    productId: v.productId,
    productTitle: v.productTitle,
    variantTitle: v.variantTitle,
    sku: v.sku,
    cost: v.cost ?? "",
    oldPrice: v.price,
    oldCompareAt: v.compareAtPrice,
  };
}

/** Evaluates variants and records change/skip rows. Returns counts. */
async function recordBatch(runId: string, ctx: Context, variants: CatalogVariant[]) {
  const rows: any[] = [];
  let changes = 0;
  let skips = 0;
  for (const v of variants) {
    const res = priceVariant(v, ctx.rules, ctx.settings, ctx.digits);
    if (res.status === "change") {
      changes++;
      rows.push({
        ...changeRow(runId, v),
        newPrice: res.newPrice,
        newCompareAt: res.newCompareAtPrice,
        ruleId: res.ruleId,
        status: "pending",
      });
    } else if (res.status === "skip") {
      skips++;
      if (LOGGED_SKIPS.has(res.reason)) {
        rows.push({
          ...changeRow(runId, v),
          newPrice: res.newPrice ?? "",
          newCompareAt: v.compareAtPrice,
          ruleId: res.ruleId ?? null,
          status: "skipped",
          reason: res.reason,
        });
      }
    }
  }
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    await db.priceChange.createMany({ data: rows.slice(i, i + BATCH_SIZE) });
  }
  return { changes, skips };
}

async function scanInto(runId: string, ctx: Context, status: string) {
  let scanned = 0;
  let changes = 0;
  let skips = 0;
  let buffer: CatalogVariant[] = [];
  const flush = async () => {
    const r = await recordBatch(runId, ctx, buffer);
    changes += r.changes;
    skips += r.skips;
    buffer = [];
    await db.pricingRun.update({
      where: { id: runId },
      data: { status, totalScanned: scanned, changeCount: changes, skipCount: skips },
    });
  };
  for await (const page of iterateVariants(ctx.admin, ctx.membership)) {
    buffer.push(...page);
    scanned += page.length;
    if (buffer.length >= BATCH_SIZE) await flush();
  }
  await flush();
  return { scanned, changes, skips };
}

/** Writes all pending rows of a run, BATCH_SIZE at a time. */
async function writePending(runId: string, admin: AdminGraphql) {
  let applied = 0;
  let failed = 0;
  for (;;) {
    const batch = await db.priceChange.findMany({
      where: { runId, status: "pending" },
      take: BATCH_SIZE,
    });
    if (!batch.length) break;
    const failures = await writePrices(
      admin,
      batch.map((c) => ({
        variantId: c.variantId,
        productId: c.productId,
        price: c.newPrice,
        compareAtPrice: c.newCompareAt,
      })),
    );
    const ok = batch.filter((c) => !failures.has(c.variantId)).map((c) => c.id);
    await db.priceChange.updateMany({ where: { id: { in: ok } }, data: { status: "applied" } });
    for (const c of batch) {
      const msg = failures.get(c.variantId);
      if (msg) await db.priceChange.update({ where: { id: c.id }, data: { status: "failed", reason: msg } });
    }
    applied += ok.length;
    failed += batch.length - ok.length;
    await db.pricingRun.update({
      where: { id: runId },
      data: { appliedCount: applied, failedCount: failed, progress: applied + failed },
    });
  }
  return { applied, failed };
}

async function ensureIdle(shop: string) {
  if (running.has(shop) || (await activeRun(shop))) {
    throw new Error("busy");
  }
}

// ---------------------------------------------------------------------------
// Public job starters
// ---------------------------------------------------------------------------

export async function startPreview(shop: string): Promise<string> {
  await ensureIdle(shop);
  const run = await db.pricingRun.create({ data: { shop, kind: "manual", status: "queued" } });
  launch(shop, run.id, async () => {
    const admin = await getAdmin(shop);
    const ctx = await loadContext(shop, admin);
    await scanInto(run.id, ctx, "previewing");
    await db.pricingRun.update({ where: { id: run.id }, data: { status: "previewed", finishedAt: new Date() } });
  });
  return run.id;
}

/**
 * Applies a previewed run. The catalog is re-read right before writing so the
 * log always holds the real prices that were replaced, even if the preview is old.
 */
export async function startApply(shop: string, runId: string): Promise<void> {
  await ensureIdle(shop);
  const run = await db.pricingRun.findFirst({ where: { id: runId, shop, status: "previewed" } });
  if (!run) throw new Error("not_found");
  await db.pricingRun.update({ where: { id: runId }, data: { status: "applying", progress: 0 } });
  launch(shop, runId, async () => {
    const admin = await getAdmin(shop);
    const ctx = await loadContext(shop, admin);
    await db.priceChange.deleteMany({ where: { runId } });
    await scanInto(runId, ctx, "applying");
    const { applied, failed } = await writePending(runId, admin);
    await db.pricingRun.update({
      where: { id: runId },
      data: {
        status: "applied",
        appliedAt: new Date(),
        finishedAt: new Date(),
        appliedCount: applied,
        failedCount: failed,
      },
    });
  });
}

/** Undo: writes back the exact old price and compare-at strings. */
export async function startRevert(shop: string, runId: string): Promise<void> {
  await ensureIdle(shop);
  const run = await db.pricingRun.findFirst({ where: { id: runId, shop, status: "applied" } });
  if (!run) throw new Error("not_found");
  await db.pricingRun.update({ where: { id: runId }, data: { status: "reverting", progress: 0 } });
  launch(shop, runId, async () => {
    const admin = await getAdmin(shop);
    let done = 0;
    let lastId: string | undefined;
    for (;;) {
      const batch = await db.priceChange.findMany({
        where: { runId, status: "applied", ...(lastId ? { id: { gt: lastId } } : {}) },
        orderBy: { id: "asc" },
        take: BATCH_SIZE,
      });
      if (!batch.length) break;
      lastId = batch[batch.length - 1].id;
      const failures = await writePrices(
        admin,
        batch.map((c) => ({
          variantId: c.variantId,
          productId: c.productId,
          price: c.oldPrice,
          compareAtPrice: c.oldCompareAt,
        })),
      );
      const ok = batch.filter((c) => !failures.has(c.variantId)).map((c) => c.id);
      await db.priceChange.updateMany({ where: { id: { in: ok } }, data: { status: "reverted" } });
      for (const c of batch) {
        const msg = failures.get(c.variantId);
        if (msg) await db.priceChange.update({ where: { id: c.id }, data: { reason: `Undo failed: ${msg}` } });
      }
      done += batch.length;
      await db.pricingRun.update({ where: { id: runId }, data: { progress: done } });
    }
    const left = await db.priceChange.count({ where: { runId, status: "applied" } });
    await db.pricingRun.update({
      where: { id: runId },
      data: left
        ? { status: "applied", error: `Undo incomplete: ${left} variant(s) could not be restored` }
        : { status: "reverted", revertedAt: new Date(), finishedAt: new Date() },
    });
  });
}

// ---------------------------------------------------------------------------
// Auto-recalculation (cost snapshot)
// ---------------------------------------------------------------------------

async function saveSnapshot(shop: string, variants: CatalogVariant[]) {
  const rows = variants.filter((v) => v.cost != null && v.inventoryItemId);
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    await db.$transaction(
      rows.slice(i, i + BATCH_SIZE).map((v) =>
        db.costSnapshot.upsert({
          where: { shop_variantId: { shop, variantId: v.variantId } },
          create: { shop, variantId: v.variantId, inventoryItemId: v.inventoryItemId, cost: v.cost! },
          update: { inventoryItemId: v.inventoryItemId, cost: v.cost! },
        }),
      ),
    );
  }
}

function costChanged(prev: string | undefined, next: string | null, digits: number) {
  if (next == null || !isDecimal(next)) return false;
  if (prev == null || !isDecimal(prev)) return true;
  return toMinor(prev, digits) !== toMinor(next, digits);
}

/** Applies a set of variants whose cost changed as one "auto" run (only if something changes). */
async function applyAuto(shop: string, ctx: Context, variants: CatalogVariant[]) {
  if (!variants.length) return null;
  const run = await db.pricingRun.create({ data: { shop, kind: "auto", status: "applying" } });
  try {
    const { changes, skips } = await recordBatch(run.id, ctx, variants);
    if (!changes) {
      await db.pricingRun.delete({ where: { id: run.id } });
      return null;
    }
    const { applied, failed } = await writePending(run.id, ctx.admin);
    await db.pricingRun.update({
      where: { id: run.id },
      data: {
        status: "applied",
        totalScanned: variants.length,
        changeCount: changes,
        skipCount: skips,
        appliedCount: applied,
        failedCount: failed,
        appliedAt: new Date(),
        finishedAt: new Date(),
      },
    });
    return run.id;
  } catch (err) {
    await db.pricingRun.update({
      where: { id: run.id },
      data: { status: "failed", error: String((err as Error)?.message ?? err), finishedAt: new Date() },
    });
    throw err;
  }
}

/**
 * Full scan used by cron, the console command and the "on the way" trigger.
 * The first scan only stores the cost snapshot; later scans reprice variants
 * whose cost changed since the snapshot.
 */
export async function autoScan(shop: string): Promise<{ changed: number; runId: string | null; initialized: boolean }> {
  const settings = await getSettings(shop);
  if (!settings.autoRecalc) return { changed: 0, runId: null, initialized: false };
  if (running.has(shop) || (await activeRun(shop))) return { changed: 0, runId: null, initialized: false };
  running.add(shop);
  try {
    const admin = await getAdmin(shop);
    const ctx = await loadContext(shop, admin);
    const snapshot = new Map(
      (await db.costSnapshot.findMany({ where: { shop }, select: { variantId: true, cost: true } })).map(
        (s) => [s.variantId, s.cost],
      ),
    );
    const changed: CatalogVariant[] = [];
    const all: CatalogVariant[] = [];
    for await (const page of iterateVariants(admin, ctx.membership)) {
      for (const v of page) {
        all.push(v);
        if (settings.snapshotInitialized && costChanged(snapshot.get(v.variantId), v.cost, ctx.digits)) {
          changed.push(v);
        }
      }
    }
    // One run per scan; rows are logged and written BATCH_SIZE at a time.
    const runId = await applyAuto(shop, ctx, changed);
    await saveSnapshot(shop, settings.snapshotInitialized ? changed : all);
    await db.shopSettings.update({
      where: { shop },
      data: { snapshotInitialized: true, lastScanAt: new Date() },
    });
    return { changed: changed.length, runId, initialized: !settings.snapshotInitialized };
  } finally {
    running.delete(shop);
  }
}

export function startAutoScan(shop: string) {
  if (running.has(shop)) return;
  autoScan(shop).catch((err) => console.error(`[cost-pricing] auto scan failed for ${shop}`, err));
}

/** "On the way": when the merchant opens the app, rescan if the last scan is older than an hour. */
export async function maybeScanOnTheWay(shop: string) {
  const s = await getSettings(shop);
  if (!s.autoRecalc) return;
  if (s.lastScanAt && Date.now() - s.lastScanAt.getTime() < 60 * 60 * 1000) return;
  startAutoScan(shop);
}

/** inventory_items/create|update webhook: reprice one variant if its cost changed. */
export async function handleCostWebhook(shop: string, inventoryItemGid: string, cost: string | null) {
  const settings = await getSettings(shop);
  if (!settings.autoRecalc || !settings.snapshotInitialized) return;
  const snap = await db.costSnapshot.findFirst({ where: { shop, inventoryItemId: inventoryItemGid } });
  const digits = currencyDigits(settings.currencyCode);
  if (snap && cost != null && !costChanged(snap.cost, cost, digits)) return; // no cost change
  const admin = await getAdmin(shop);
  const v = await getVariantByInventoryItem(admin, inventoryItemGid);
  if (!v || !costChanged(snap?.cost, v.cost, digits)) return;
  const ctx = await loadContext(shop, admin);
  await applyAuto(shop, ctx, [v]);
  await saveSnapshot(shop, [v]);
}
