/**
 * The stock check: reads stock per location, resolves thresholds, computes the forecast,
 * compares with the saved state of each item and queues alerts for new or worsened items.
 *
 * Triggers: inventory_levels/update and orders webhooks (only the affected items),
 * the cron endpoint, opening the app ("on the way", throttled) and the "Check now" button.
 * Checks run in-process with the shop's offline token, one at a time per shop.
 */
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import type { AdminGraphql } from "./admin-api.server";
import {
  fetchStock,
  getShopInfo,
  iterateStock,
  listLocations,
  validMetafieldKey,
  type StockQueryOptions,
  type StockVariant,
} from "./catalog.server";
import { backfillSales, pruneHistory, soldByVariant } from "./sales.server";
import { dispatchPending, sendDigest } from "./notify.server";
import { getSettings, loadRules, syncLocations, type Settings } from "./store.server";
import {
  averageStock,
  evaluateLevel,
  forecast,
  resolveThreshold,
  transitionEvent,
  type Level,
  type ThresholdRules,
} from "../lib/stock";
import { localParts, shiftDay } from "../lib/schedule";

const DAY = 24 * 60 * 60 * 1000;
/** Full check when the app is opened, at most this often. */
const ON_THE_WAY_MS = 15 * 60 * 1000;
/** Cron runs a full check when the last one is older than this (minutes). */
const CRON_CHECK_MIN = Number(process.env.CHECK_INTERVAL_MINUTES || 60);

export async function getAdmin(shop: string): Promise<AdminGraphql> {
  const { admin } = await unauthenticated.admin(shop);
  return admin as unknown as AdminGraphql;
}

// ----------------------------------------------------------------------------- per-shop lock

const chains = new Map<string, Promise<unknown>>();
const busy = new Set<string>();

export function isChecking(shop: string) {
  return busy.has(shop);
}

function withLock<T>(shop: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(shop) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    busy.add(shop);
    try {
      return await fn();
    } finally {
      busy.delete(shop);
    }
  });
  chains.set(shop, next);
  next.finally(() => {
    if (chains.get(shop) === next) chains.delete(shop);
  }).catch(() => {});
  return next;
}

// ----------------------------------------------------------------------------- the check

export interface CheckOptions {
  /** Only these variant / inventory item GIDs; omit for a full check */
  ids?: string[];
  /** Update state without queuing alerts (used after switching the location mode) */
  silent?: boolean;
  now?: Date;
  admin?: AdminGraphql;
}

export interface CheckResult {
  scanned: number;
  flagged: number;
  events: number;
}

interface Ctx {
  shop: string;
  settings: Settings;
  rules: ThresholdRules;
  included: Map<string, string>;
  since: Date;
  today: string;
  now: Date;
  silent: boolean;
  seen: Set<string>;
  events: number;
}

const key = (inventoryItemId: string, locationKey: string) => `${inventoryItemId}|${locationKey}`;

async function processPage(ctx: Ctx, variants: StockVariant[]) {
  const { shop, settings } = ctx;
  const tracked = variants.filter(
    (v) => v.tracked && v.inventoryItemId && (!settings.skipInactive || v.productStatus === "ACTIVE"),
  );
  if (!tracked.length) return 0;

  const sold = await soldByVariant(shop, tracked.map((v) => v.variantId), ctx.since);
  const itemIds = tracked.map((v) => v.inventoryItemId);
  const prevRows = await db.stockState.findMany({ where: { shop, inventoryItemId: { in: itemIds } } });
  const prev = new Map(prevRows.map((r) => [key(r.inventoryItemId, r.locationKey), r]));

  for (const v of tracked) {
    const levels = v.levels.filter((l) => ctx.included.has(l.locationId));
    const total = levels.reduce((a, l) => a + l.available, 0);
    if (levels.length) {
      await db.stockDaily.upsert({
        where: { shop_inventoryItemId_day: { shop, inventoryItemId: v.inventoryItemId, day: ctx.today } },
        create: { shop, inventoryItemId: v.inventoryItemId, day: ctx.today, qty: total },
        update: { qty: total },
      });
    }
    const soldQty = sold.get(v.variantId) ?? 0;
    const groups =
      settings.locationMode === "each"
        ? levels.map((l) => ({ locationKey: l.locationId, locationId: l.locationId, qty: l.available }))
        : levels.length
          ? [{ locationKey: "all", locationId: null as string | null, qty: total }]
          : [];

    for (const g of groups) {
      const k = key(v.inventoryItemId, g.locationKey);
      ctx.seen.add(k);
      const old = prev.get(k);
      const prevLevel = (old?.level as Level | undefined) ?? "ok";
      const resolved = resolveThreshold(v, ctx.rules, g.locationId);

      let nextLevel: Level = "ok";
      let reason: "qty" | "days" = "qty";
      const fc = forecast({
        qty: g.qty,
        soldInPeriod: soldQty,
        periodDays: settings.periodDays,
        coverDays: settings.coverDays,
        threshold: resolved.threshold,
        packSize: resolved.packSize,
      });
      if (resolved.threshold != null) {
        const ev = evaluateLevel({
          qty: g.qty,
          threshold: resolved.threshold,
          perDay: fc.perDay,
          daysThreshold: settings.daysThreshold,
        });
        nextLevel = ev.level;
        reason = ev.reason;
      }

      const kind = ctx.silent ? null : transitionEvent(prevLevel, nextLevel, settings);
      const locationName = g.locationId ? (ctx.included.get(g.locationId) ?? "") : "";
      if (kind) {
        ctx.events++;
        await db.alertEvent.create({
          data: {
            shop,
            kind,
            inventoryItemId: v.inventoryItemId,
            locationKey: g.locationKey,
            locationName,
            title: v.title,
            sku: v.sku,
            supplier: v.supplier,
            qty: g.qty,
            threshold: resolved.threshold == null ? "" : String(resolved.threshold),
            reason,
            daysLeft: fc.daysLeft,
          },
        });
      }

      if (nextLevel === "ok") {
        if (old) {
          await db.stockState.delete({
            where: { shop_inventoryItemId_locationKey: { shop, inventoryItemId: v.inventoryItemId, locationKey: g.locationKey } },
          });
        }
        continue;
      }

      const daily = await db.stockDaily.findMany({
        where: { shop, inventoryItemId: v.inventoryItemId, day: { gte: shiftDay(ctx.today, -(settings.periodDays - 1)) } },
        select: { qty: true },
      });
      const data = {
        locationName,
        variantId: v.variantId,
        productId: v.productId,
        title: v.title,
        sku: v.sku,
        supplier: v.supplier,
        level: nextLevel,
        reason,
        qty: g.qty,
        threshold: resolved.threshold == null ? "" : String(resolved.threshold),
        unitCost: v.unitCost,
        soldInPeriod: soldQty,
        perDay: fc.perDay,
        daysLeft: fc.daysLeft,
        reorderQty: fc.reorderQty,
        packSize: resolved.packSize,
        avgStock: averageStock(daily.map((d) => d.qty)),
      };
      const levelChanged = !old || old.level !== nextLevel;
      await db.stockState.upsert({
        where: { shop_inventoryItemId_locationKey: { shop, inventoryItemId: v.inventoryItemId, locationKey: g.locationKey } },
        create: { shop, inventoryItemId: v.inventoryItemId, locationKey: g.locationKey, ...data, since: ctx.now, notified: !kind },
        update: { ...data, ...(levelChanged ? { since: ctx.now, notified: !kind } : {}) },
      });
    }
  }
  return tracked.length;
}

export async function runCheck(shop: string, opts: CheckOptions = {}): Promise<CheckResult> {
  return withLock(shop, () => checkNow(shop, opts));
}

async function checkNow(shop: string, opts: CheckOptions): Promise<CheckResult> {
  const now = opts.now ?? new Date();
  const admin = opts.admin ?? (await getAdmin(shop));
  let settings = await getSettings(shop);
  const full = !opts.ids;

  if (full) {
    const info = await getShopInfo(admin);
    if (info.currencyCode !== settings.currencyCode || info.timezone !== settings.timezone || info.name !== settings.shopName) {
      settings = await db.shopSettings.update({
        where: { shop },
        data: { currencyCode: info.currencyCode, timezone: info.timezone, shopName: info.name },
      });
    }
    await syncLocations(shop, await listLocations(admin));
  }
  if (!settings.salesBackfilledAt) {
    await backfillSales(shop, admin, settings.periodDays);
  }

  const locations = await db.locationSetting.findMany({ where: { shop, included: true } });
  const query: StockQueryOptions = {
    withCollections: (await db.thresholdRule.count({ where: { shop, scope: "collection" } })) > 0,
    supplierMetafield:
      settings.supplierSource === "metafield" && validMetafieldKey(settings.supplierMetafield)
        ? settings.supplierMetafield
        : null,
  };
  const ctx: Ctx = {
    shop,
    settings,
    rules: await loadRules(shop, settings.defaultThreshold),
    included: new Map(locations.map((l) => [l.locationId, l.name])),
    since: new Date(now.getTime() - settings.periodDays * DAY),
    today: localParts(now, settings.timezone).day,
    now,
    silent: !!opts.silent,
    seen: new Set(),
    events: 0,
  };

  let scanned = 0;
  if (full) {
    for await (const page of iterateStock(admin, query)) scanned += await processPage(ctx, page);
    // Items that disappeared (deleted, untracked, hidden, location excluded) leave the list silently.
    const states = await db.stockState.findMany({
      where: { shop },
      select: { inventoryItemId: true, locationKey: true },
    });
    for (const s of states) {
      if (!ctx.seen.has(key(s.inventoryItemId, s.locationKey))) {
        await db.stockState.delete({
          where: { shop_inventoryItemId_locationKey: { shop, inventoryItemId: s.inventoryItemId, locationKey: s.locationKey } },
        });
      }
    }
    await pruneHistory(shop, ctx.today);
  } else {
    const variants = await fetchStock(admin, opts.ids!, query);
    scanned = await processPage(ctx, variants);
    // A variant that is no longer tracked / visible: drop its rows.
    const found = new Set(variants.map((v) => v.inventoryItemId));
    const asked = opts.ids!.filter((id) => id.includes("/InventoryItem/") && !found.has(id));
    if (asked.length) await db.stockState.deleteMany({ where: { shop, inventoryItemId: { in: asked } } });
  }

  const [lowCount, outCount] = await Promise.all([
    db.stockState.count({ where: { shop, level: "low" } }),
    db.stockState.count({ where: { shop, level: "out" } }),
  ]);
  await db.shopSettings.update({
    where: { shop },
    data: { lowCount, outCount, ...(full ? { lastCheckAt: now } : {}) },
  });
  await dispatchPending(shop, { now });
  await sendDigest(shop, { now });
  return { scanned, flagged: lowCount + outCount, events: ctx.events };
}

// ----------------------------------------------------------------------------- triggers

/** Starts a full check in the background (button, settings change). */
export function startCheck(shop: string, opts: Omit<CheckOptions, "ids"> = {}) {
  runCheck(shop, opts).catch(async (err) => {
    console.error(`[low-stock] check failed for ${shop}`, err);
    await db.shopSettings
      .update({ where: { shop }, data: { lastError: `Check failed: ${String(err?.message ?? err)}`, lastErrorAt: new Date() } })
      .catch(() => {});
  });
}

const pending = new Map<string, { ids: Set<string>; timer: ReturnType<typeof setTimeout> }>();

/** Webhook-driven check of specific items, debounced so a burst of webhooks becomes one query. */
export function requestItemCheck(shop: string, ids: string[], delayMs = 3000) {
  if (!ids.length) return;
  let p = pending.get(shop);
  if (!p) {
    p = {
      ids: new Set(),
      timer: setTimeout(() => {
        const batch = [...(pending.get(shop)?.ids ?? [])];
        pending.delete(shop);
        runCheck(shop, { ids: batch }).catch((err) => console.error(`[low-stock] item check failed for ${shop}`, err));
      }, delayMs),
    };
    pending.set(shop, p);
  }
  ids.forEach((id) => p!.ids.add(id));
}

const touchedAt = new Map<string, number>();

/** Called when the admin opens the app: queued alerts / digest, and a full check if stale. */
export async function maybeCheckOnTheWay(shop: string, settings: Settings) {
  const last = touchedAt.get(shop) ?? 0;
  if (Date.now() - last < 60 * 1000 || busy.has(shop)) return;
  touchedAt.set(shop, Date.now());
  const stale = !settings.lastCheckAt || Date.now() - new Date(settings.lastCheckAt).getTime() > ON_THE_WAY_MS;
  if (stale) startCheck(shop);
  else {
    Promise.all([dispatchPending(shop), sendDigest(shop)]).catch((err) =>
      console.error(`[low-stock] dispatch failed for ${shop}`, err),
    );
  }
}

/** Cron: full check when stale, otherwise just deliver queued alerts and the digest. */
export async function cronTick(shop: string) {
  const settings = await getSettings(shop);
  const stale =
    !settings.lastCheckAt || Date.now() - new Date(settings.lastCheckAt).getTime() > CRON_CHECK_MIN * 60 * 1000 - 30_000;
  if (stale) return { check: await runCheck(shop) };
  return withLock(shop, async () => ({ alerts: await dispatchPending(shop), digest: await sendDigest(shop) }));
}
