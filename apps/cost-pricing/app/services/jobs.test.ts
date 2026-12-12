/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * End-to-end test of the job pipeline (preview → apply → undo, auto mode)
 * against a fake Admin GraphQL API and the local SQLite database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const SHOP = "jobs-test.myshopify.com";

interface FakeVariant {
  id: string;
  productId: string;
  price: string;
  compareAtPrice: string | null;
  cost: string | null;
  tags: string[];
}

const store: { variants: FakeVariant[]; writes: number } = { variants: [], writes: 0 };

function node(v: FakeVariant) {
  return {
    id: v.id,
    title: "Default Title",
    sku: v.id.split("/").pop(),
    price: v.price,
    compareAtPrice: v.compareAtPrice,
    inventoryItem: { id: v.id.replace("ProductVariant", "InventoryItem"), unitCost: v.cost ? { amount: v.cost } : null },
    product: { id: v.productId, title: `Product ${v.productId.split("/").pop()}`, productType: "", vendor: "Acme", tags: v.tags, collections: { nodes: [] } },
  };
}

const fakeAdmin = {
  graphql: async (query: string, opts?: { variables?: any }) => {
    const vars = opts?.variables ?? {};
    let data: any;
    if (query.includes("CostPricingShop")) data = { shop: { currencyCode: "USD" } };
    else if (query.includes("CostPricingVariants")) {
      const start = vars.after ? Number(vars.after) : 0;
      const slice = store.variants.slice(start, start + vars.first);
      const end = start + slice.length;
      data = {
        productVariants: {
          nodes: slice.map(node),
          pageInfo: { hasNextPage: end < store.variants.length, endCursor: String(end) },
        },
      };
    } else if (query.includes("CostPricingInventoryItem")) {
      const v = store.variants.find((x) => node(x).inventoryItem.id === vars.id);
      data = { inventoryItem: v ? { id: vars.id, variant: node(v) } : null };
    } else if (query.includes("CostPricingUpdate")) {
      store.writes++;
      for (const input of vars.variants) {
        const v = store.variants.find((x) => x.id === input.id)!;
        v.price = input.price;
        v.compareAtPrice = input.compareAtPrice;
      }
      data = { productVariantsBulkUpdate: { productVariants: [], userErrors: [] } };
    } else throw new Error(`Unexpected query ${query.slice(0, 80)}`);
    return new Response(JSON.stringify({ data }));
  },
};

vi.mock("../shopify.server", () => ({
  unauthenticated: { admin: async () => ({ admin: fakeAdmin }) },
}));

const { default: db } = await import("../db.server");
const jobs = await import("./jobs.server");
const { purgeShop } = await import("./store.server");

async function waitFor(runId: string, statuses: string[]) {
  for (let i = 0; i < 200; i++) {
    const run = await db.pricingRun.findUnique({ where: { id: runId } });
    if (run && statuses.includes(run.status)) return run;
    if (run?.status === "failed") throw new Error(run.error ?? "failed");
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timeout");
}

beforeEach(async () => {
  await purgeShop(SHOP);
  store.writes = 0;
  store.variants = Array.from({ length: 1203 }, (_, i) => ({
    id: `gid://shopify/ProductVariant/${i + 1}`,
    productId: `gid://shopify/Product/${Math.floor(i / 3) + 1}`,
    price: i % 2 ? "1.00" : "10.5",
    compareAtPrice: i % 5 === 0 ? "20.00" : null,
    cost: i % 10 === 9 ? null : "4.70",
    tags: i === 0 ? ["manual-price"] : [],
  }));
  await db.shopSettings.create({ data: { shop: SHOP, allowDecrease: true } });
  await db.pricingRule.create({
    data: { shop: SHOP, position: 0, scopeType: "all", markupPercent: "50", rounding: ".90" },
  });
});

describe("jobs", () => {
  it("previews, applies in batches and undoes byte-for-byte", async () => {
    const before = JSON.parse(JSON.stringify(store.variants));
    const runId = await jobs.startPreview(SHOP);
    const preview = await waitFor(runId, ["previewed"]);
    expect(preview.totalScanned).toBe(1203);
    expect(store.writes).toBe(0); // preview changes nothing

    await jobs.startApply(SHOP, runId);
    const applied = await waitFor(runId, ["applied"]);
    // 1203 variants, 120 without cost, 1 excluded by tag
    expect(applied.appliedCount).toBe(1203 - 120 - 1);
    expect(store.variants[1].price).toBe("7.90"); // 4.70 × 1.5 = 7.05 → 7.90
    expect(store.variants[0].price).toBe(before[0].price); // tag-excluded

    await jobs.startRevert(SHOP, runId);
    await waitFor(runId, ["reverted"]);
    expect(store.variants).toEqual(before);
  });

  it("auto mode: first scan only stores the snapshot, then reprices changed costs only", async () => {
    await db.shopSettings.update({ where: { shop: SHOP }, data: { autoRecalc: true } });
    const first = await jobs.autoScan(SHOP);
    expect(first).toMatchObject({ initialized: true, runId: null });
    expect(store.writes).toBe(0);

    // nothing changed → nothing happens
    const second = await jobs.autoScan(SHOP);
    expect(second).toMatchObject({ changed: 0, runId: null });

    store.variants[3].cost = "10.00";
    const third = await jobs.autoScan(SHOP);
    expect(third.changed).toBe(1);
    expect(store.variants[3].price).toBe("15.90");

    // webhook path
    store.variants[5].cost = "20.00";
    await jobs.handleCostWebhook(SHOP, "gid://shopify/InventoryItem/6", "20.00");
    expect(store.variants[5].price).toBe("30.90");

    // re-sending the same webhook is a no-op
    const writes = store.writes;
    await jobs.handleCostWebhook(SHOP, "gid://shopify/InventoryItem/6", "20.00");
    expect(store.writes).toBe(writes);
  });
});
