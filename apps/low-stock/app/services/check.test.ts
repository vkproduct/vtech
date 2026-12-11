/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * End-to-end test of the stock check and the alert outbox against a fake Admin GraphQL API,
 * fake delivery channels and the local SQLite database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const SHOP = "check-test.myshopify.com";
const LOC1 = "gid://shopify/Location/1";
const LOC2 = "gid://shopify/Location/2";

interface FakeItem {
  n: number;
  title: string;
  vendor: string;
  status: string;
  cost: string | null;
  levels: Record<string, number>;
}

const store: { items: FakeItem[]; orders: any[] } = { items: [], orders: [] };

function variantNode(i: FakeItem) {
  return {
    id: `gid://shopify/ProductVariant/${i.n}`,
    title: "Default Title",
    sku: `SKU-${i.n}`,
    product: { id: `gid://shopify/Product/${i.n}`, title: i.title, status: i.status, vendor: i.vendor },
    inventoryItem: {
      id: `gid://shopify/InventoryItem/${i.n}`,
      tracked: true,
      unitCost: i.cost ? { amount: i.cost } : null,
      inventoryLevels: {
        nodes: Object.entries(i.levels).map(([loc, q]) => ({
          location: { id: loc },
          quantities: [{ name: "available", quantity: q }],
        })),
      },
    },
  };
}

const fakeAdmin = {
  graphql: async (query: string, opts?: { variables?: any }) => {
    const vars = opts?.variables ?? {};
    let data: any;
    if (query.includes("LowStockShop")) data = { shop: { currencyCode: "USD", ianaTimezone: "UTC", name: "Test Store" } };
    else if (query.includes("LowStockLocations"))
      data = {
        locations: {
          nodes: [
            { id: LOC1, name: "Warehouse" },
            { id: LOC2, name: "Store" },
          ],
          pageInfo: { hasNextPage: false },
        },
      };
    else if (query.includes("LowStockVariants")) {
      const start = vars.after ? Number(vars.after) : 0;
      const slice = store.items.slice(start, start + vars.first);
      const end = start + slice.length;
      data = {
        productVariants: {
          nodes: slice.map(variantNode),
          pageInfo: { hasNextPage: end < store.items.length, endCursor: String(end) },
        },
      };
    } else if (query.includes("LowStockNodes")) {
      data = {
        nodes: vars.ids.map((id: string) => {
          const n = Number(id.split("/").pop());
          const item = store.items.find((x) => x.n === n);
          if (!item) return null;
          return id.includes("/InventoryItem/") ? { variant: variantNode(item) } : variantNode(item);
        }),
      };
    } else if (query.includes("LowStockOrders")) {
      data = { orders: { nodes: store.orders, pageInfo: { hasNextPage: false } } };
    } else throw new Error(`Unexpected query ${query.slice(0, 80)}`);
    return new Response(JSON.stringify({ data }));
  },
};

vi.mock("../shopify.server", () => ({
  unauthenticated: { admin: async () => ({ admin: fakeAdmin }) },
}));

const sent: { channel: string; to: string; text: string }[] = [];
const failing = new Set<string>();
let migrateOnce: string | null = null;

vi.mock("./channels.server", async (orig) => {
  const real = await orig<typeof import("./channels.server")>();
  return {
    ...real,
    emailConfigured: () => true,
    sendEmail: async (to: string, msg: any) => {
      if (failing.has(`email:${to}`)) throw new Error("SMTP down");
      sent.push({ channel: "email", to, text: msg.text });
    },
    sendSlack: async (url: string, msg: any) => {
      if (failing.has("slack")) throw new Error("Slack 500");
      sent.push({ channel: "slack", to: url, text: msg.text });
    },
    sendTelegram: async (_token: string, chat: string, msg: any) => {
      if (migrateOnce && chat.startsWith(migrateOnce.split(">")[0])) {
        const [, to] = migrateOnce.split(">");
        migrateOnce = null;
        throw new real.TelegramChatMigrated(to);
      }
      if (failing.has("telegram")) throw new Error("Telegram timeout");
      sent.push({ channel: "telegram", to: chat, text: msg.text });
    },
  };
});

const { default: db } = await import("../db.server");
const check = await import("./check.server");
const notify = await import("./notify.server");
const { purgeShop } = await import("./store.server");

const SLACK = "https://hooks.slack.com/services/T0/B0/abc";
const at = (iso: string) => ({ now: new Date(iso), admin: fakeAdmin as any });
const item = (n: number, title: string, warehouse: number, shop = 0, over: Partial<FakeItem> = {}): FakeItem => ({
  n,
  title,
  vendor: "Acme",
  status: "ACTIVE",
  cost: "2.50",
  levels: { [LOC1]: warehouse, [LOC2]: shop },
  ...over,
});
const events = () => db.alertEvent.findMany({ where: { shop: SHOP }, orderBy: { createdAt: "asc" } });

beforeEach(async () => {
  await purgeShop(SHOP);
  sent.length = 0;
  failing.clear();
  migrateOnce = null;
  store.orders = [];
  store.items = [
    item(1, "Flour", 2, 1), // 3 ≤ 5 → low
    item(2, "Sugar", 0, 0), // out
    item(3, "Salt", 40, 10), // ok
    item(4, "Draft thing", 0, 0, { status: "DRAFT" }), // skipped
  ];
  await db.shopSettings.create({
    data: {
      shop: SHOP,
      defaultThreshold: "5",
      notifyBack: true,
      digestEnabled: false,
      slackEnabled: true,
      slackWebhooks: SLACK,
      telegramEnabled: true,
      telegramToken: "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ",
      telegramChats: "-555",
    },
  });
});

describe("stock check", () => {
  it("alerts once per level change and sends one grouped message", async () => {
    const r = await check.runCheck(SHOP, at("2026-12-10T12:00:00Z"));
    expect(r).toMatchObject({ scanned: 3, flagged: 2, events: 2 });
    expect(sent.filter((s) => s.channel === "slack")).toHaveLength(1);
    expect(sent.filter((s) => s.channel === "telegram")).toHaveLength(1);
    expect(sent[0].text).toContain("Flour (SKU-1): 3 left (threshold 5)");
    expect(sent[0].text).toContain("Sugar (SKU-2): none left");
    const states = await db.stockState.findMany({ where: { shop: SHOP } });
    expect(states.every((s) => s.notified)).toBe(true);
    expect((await db.shopSettings.findUnique({ where: { shop: SHOP } }))!.lowCount).toBe(1);

    // Same stock → nothing new.
    sent.length = 0;
    await check.runCheck(SHOP, at("2026-12-10T12:30:00Z"));
    expect(sent).toHaveLength(0);
    expect(await events()).toHaveLength(2);

    // Webhook path: Flour sells out, then is restocked.
    store.items[0].levels = { [LOC1]: 0, [LOC2]: 0 };
    await check.runCheck(SHOP, { ...at("2026-12-10T13:00:00Z"), ids: ["gid://shopify/InventoryItem/1"] });
    expect(sent.map((s) => s.text).join()).toContain("⛔ Out of stock: Flour");
    sent.length = 0;
    store.items[0].levels = { [LOC1]: 30, [LOC2]: 0 };
    await check.runCheck(SHOP, { ...at("2026-12-10T14:00:00Z"), ids: ["gid://shopify/InventoryItem/1"] });
    expect(sent[0].text).toContain("✅ Back in stock: Flour (SKU-1): 30 in stock");
    expect(await db.stockState.count({ where: { shop: SHOP, inventoryItemId: "gid://shopify/InventoryItem/1" } })).toBe(0);

    // Going low → ok → low again is a new alert; low → ok is silent.
    sent.length = 0;
    store.items[2].levels = { [LOC1]: 4, [LOC2]: 0 };
    await check.runCheck(SHOP, at("2026-12-10T15:00:00Z"));
    expect(sent[0].text).toContain("Low stock: Salt");
  });

  it("holds alerts during quiet hours and sends one message after", async () => {
    await db.shopSettings.update({ where: { shop: SHOP }, data: { quietEnabled: true, quietStart: 21, quietEnd: 8 } });
    await check.runCheck(SHOP, at("2026-12-10T22:00:00Z"));
    store.items[2].levels = { [LOC1]: 1, [LOC2]: 0 };
    await check.runCheck(SHOP, at("2026-12-11T03:00:00Z"));
    expect(sent).toHaveLength(0);
    expect(await db.alertEvent.count({ where: { shop: SHOP, sentAt: null } })).toBe(3);

    await notify.dispatchPending(SHOP, { now: new Date("2026-12-11T08:00:00Z") });
    const slack = sent.filter((s) => s.channel === "slack");
    expect(slack).toHaveLength(1);
    expect(slack[0].text).toContain("Flour");
    expect(slack[0].text).toContain("Salt");
    expect(await db.alertEvent.count({ where: { shop: SHOP, sentAt: null } })).toBe(0);
  });

  it("a failing channel records the error, pauses 15 minutes and retries only the missed recipient", async () => {
    failing.add("telegram");
    await check.runCheck(SHOP, at("2026-12-10T12:00:00Z"));
    let settings = (await db.shopSettings.findUnique({ where: { shop: SHOP } }))!;
    expect(settings.lastError).toContain("Telegram timeout");
    expect(settings.retryAt!.toISOString()).toBe("2026-12-10T12:15:00.000Z");
    expect(sent.map((s) => s.channel)).toEqual(["slack"]);

    // Inside the pause nothing is sent.
    failing.clear();
    await notify.dispatchPending(SHOP, { now: new Date("2026-12-10T12:10:00Z") });
    expect(sent).toHaveLength(1);

    await notify.dispatchPending(SHOP, { now: new Date("2026-12-10T12:16:00Z") });
    expect(sent.map((s) => s.channel)).toEqual(["slack", "telegram"]);
    settings = (await db.shopSettings.findUnique({ where: { shop: SHOP } }))!;
    expect(settings.lastError).toBeNull();
    expect(await db.alertEvent.count({ where: { shop: SHOP, sentAt: null } })).toBe(0);
  });

  it("saves the new chat id when a Telegram group becomes a supergroup", async () => {
    migrateOnce = "-555>-100555";
    await check.runCheck(SHOP, at("2026-12-10T12:00:00Z"));
    const settings = (await db.shopSettings.findUnique({ where: { shop: SHOP } }))!;
    expect(settings.telegramChats).toBe("-100555");
    expect(sent.find((s) => s.channel === "telegram")?.to).toBe("-100555");
    expect(settings.lastError).toBeNull();
  });

  it("forecast from orders: the days rule, reorder by supplier and the daily digest", async () => {
    await db.shopSettings.update({
      where: { shop: SHOP },
      data: { daysThreshold: 7, periodDays: 30, coverDays: 30, digestEnabled: true, digestHour: 9, slackEnabled: false, telegramEnabled: false, emailEnabled: true, emails: "buyer@store.com" },
    });
    // Salt: 50 in stock, 600 sold in 30 days → 20/day → 2.5 days left.
    store.orders = Array.from({ length: 6 }, (_, k) => ({
      id: `gid://shopify/Order/${k + 1}`,
      createdAt: new Date(Date.parse("2026-12-10T08:00:00Z") - k * 86400000).toISOString(),
      cancelledAt: null,
      lineItems: { nodes: [{ currentQuantity: 100, variant: { id: "gid://shopify/ProductVariant/3" } }] },
    }));
    store.orders.push({
      id: "gid://shopify/Order/99",
      createdAt: "2026-12-09T08:00:00Z",
      cancelledAt: "2026-12-09T09:00:00Z",
      lineItems: { nodes: [{ currentQuantity: 1000, variant: { id: "gid://shopify/ProductVariant/3" } }] },
    });
    await check.runCheck(SHOP, at("2026-12-10T08:30:00Z"));
    const salt = await db.stockState.findFirst({ where: { shop: SHOP, inventoryItemId: "gid://shopify/InventoryItem/3" } });
    expect(salt).toMatchObject({ level: "low", reason: "days", soldInPeriod: 600, perDay: 20, daysLeft: 2.5, reorderQty: 550 });
    expect(sent[0].text).toContain("Salt (SKU-3): 50 left, about 2.5 days of sales");
    expect(sent).toHaveLength(1); // 08:30 < digest hour

    sent.length = 0;
    await notify.sendDigest(SHOP, { now: new Date("2026-12-10T09:05:00Z") });
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("Acme: reorder $1,397.50");
    await notify.sendDigest(SHOP, { now: new Date("2026-12-10T15:00:00Z") });
    expect(sent).toHaveLength(1); // once a day

    // A failed digest is retried later the same day.
    failing.add("email:buyer@store.com");
    await notify.sendDigest(SHOP, { now: new Date("2026-12-11T09:00:00Z") });
    failing.clear();
    await notify.sendDigest(SHOP, { now: new Date("2026-12-11T09:20:00Z") });
    expect(sent).toHaveLength(2);
  });

  it("location mode 'each' uses location thresholds; -1 excludes an item", async () => {
    await db.shopSettings.update({ where: { shop: SHOP }, data: { locationMode: "each" } });
    await check.runCheck(SHOP, at("2026-12-10T12:00:00Z"));
    await db.locationSetting.update({
      where: { shop_locationId: { shop: SHOP, locationId: LOC2 } },
      data: { threshold: "12" },
    });
    await db.thresholdRule.create({
      data: { shop: SHOP, scope: "variant", targetId: "gid://shopify/ProductVariant/2", threshold: "-1" },
    });
    await check.runCheck(SHOP, at("2026-12-10T13:00:00Z"));
    const rows = await db.stockState.findMany({ where: { shop: SHOP }, orderBy: [{ inventoryItemId: "asc" }, { locationKey: "asc" }] });
    expect(rows.map((r) => `${r.title}@${r.locationName}:${r.level}`)).toEqual([
      "Flour@Warehouse:low",
      "Flour@Store:low",
      "Salt@Store:low", // 10 ≤ 12 at the store
    ]);
  });
});
