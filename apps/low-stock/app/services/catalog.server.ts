/* eslint-disable @typescript-eslint/no-explicit-any -- untyped Admin API JSON */
/** Admin GraphQL reads: shop info, locations, variants with stock per location, orders. */
import { gql, type AdminGraphql } from "./admin-api.server";

export interface ShopInfo {
  currencyCode: string;
  timezone: string;
  name: string;
}

export async function getShopInfo(admin: AdminGraphql): Promise<ShopInfo> {
  const data = await gql(admin, `#graphql
    query LowStockShop { shop { currencyCode ianaTimezone name } }`);
  return { currencyCode: data.shop.currencyCode, timezone: data.shop.ianaTimezone || "UTC", name: data.shop.name };
}

export interface ShopLocation {
  id: string;
  name: string;
}

export async function listLocations(admin: AdminGraphql): Promise<ShopLocation[]> {
  const out: ShopLocation[] = [];
  let after: string | null = null;
  for (;;) {
    const data: any = await gql(admin, `#graphql
      query LowStockLocations($after: String) {
        locations(first: 100, after: $after, includeInactive: false) {
          nodes { id name }
          pageInfo { hasNextPage endCursor }
        }
      }`, { after });
    out.push(...data.locations.nodes.map((l: any) => ({ id: l.id, name: l.name })));
    if (!data.locations.pageInfo.hasNextPage) return out;
    after = data.locations.pageInfo.endCursor;
  }
}

export interface StockVariant {
  variantId: string;
  productId: string;
  inventoryItemId: string;
  title: string;
  sku: string;
  productStatus: string;
  supplier: string;
  tracked: boolean;
  unitCost: string | null;
  collectionIds: string[];
  levels: { locationId: string; available: number }[];
}

export interface StockQueryOptions {
  withCollections: boolean;
  /** "namespace.key" when the supplier comes from a metafield; vendor otherwise */
  supplierMetafield: string | null;
}

const METAFIELD_RE = /^[\w-]{2,64}\.[\w-]{2,64}$/;

export function validMetafieldKey(s: string): boolean {
  return METAFIELD_RE.test(s.trim());
}

function variantFragment(opts: StockQueryOptions): string {
  let mfVariant = "";
  let mfProduct = "";
  if (opts.supplierMetafield && validMetafieldKey(opts.supplierMetafield)) {
    const [ns, key] = opts.supplierMetafield.trim().split(".");
    const args = `(namespace: ${JSON.stringify(ns)}, key: ${JSON.stringify(key)})`;
    mfVariant = `supplierMf: metafield${args} { value }`;
    mfProduct = `supplierMf: metafield${args} { value }`;
  }
  const collections = opts.withCollections ? "collections(first: 10) { nodes { id } }" : "";
  return `
    fragment LowStockVariantFields on ProductVariant {
      id title sku ${mfVariant}
      product { id title status vendor ${mfProduct} ${collections} }
      inventoryItem {
        id tracked
        unitCost { amount }
        inventoryLevels(first: 20) {
          nodes { location { id } quantities(names: ["available"]) { name quantity } }
        }
      }
    }`;
}

/** Metafield values may be plain text or a JSON list (list.single_line_text_field). */
function metafieldText(value: string | null | undefined): string {
  if (!value) return "";
  const v = value.trim();
  if (v.startsWith("[")) {
    try {
      const arr = JSON.parse(v);
      if (Array.isArray(arr)) return arr.map(String).join(", ");
    } catch {
      /* plain text */
    }
  }
  return v;
}

export function toStockVariant(n: any, opts: StockQueryOptions): StockVariant {
  const useMf = !!opts.supplierMetafield && validMetafieldKey(opts.supplierMetafield);
  const supplier = useMf
    ? metafieldText(n.supplierMf?.value) || metafieldText(n.product?.supplierMf?.value)
    : (n.product?.vendor ?? "");
  const variantTitle = n.title && n.title !== "Default Title" ? ` / ${n.title}` : "";
  return {
    variantId: n.id,
    productId: n.product?.id ?? "",
    inventoryItemId: n.inventoryItem?.id ?? "",
    title: `${n.product?.title ?? ""}${variantTitle}`,
    sku: n.sku ?? "",
    productStatus: n.product?.status ?? "ACTIVE",
    supplier: supplier.trim(),
    tracked: n.inventoryItem?.tracked !== false,
    unitCost: n.inventoryItem?.unitCost?.amount ?? null,
    collectionIds: (n.product?.collections?.nodes ?? []).map((c: any) => c.id),
    levels: (n.inventoryItem?.inventoryLevels?.nodes ?? []).map((l: any) => ({
      locationId: l.location.id,
      available: Number(l.quantities?.find((q: any) => q.name === "available")?.quantity ?? 0),
    })),
  };
}

/** Pages through every variant. Small pages keep the query cost under the 1000-point limit. */
export async function* iterateStock(admin: AdminGraphql, opts: StockQueryOptions, pageSize = 25) {
  let after: string | null = null;
  const query = `#graphql
    query LowStockVariants($first: Int!, $after: String) {
      productVariants(first: $first, after: $after) {
        nodes { ...LowStockVariantFields }
        pageInfo { hasNextPage endCursor }
      }
    }
    ${variantFragment(opts)}`;
  for (;;) {
    const data: any = await gql(admin, query, { first: pageSize, after });
    yield (data.productVariants.nodes as any[]).map((n) => toStockVariant(n, opts));
    if (!data.productVariants.pageInfo.hasNextPage) return;
    after = data.productVariants.pageInfo.endCursor;
  }
}

/** Loads specific variants by variant or inventory item GIDs (webhook-driven checks). */
export async function fetchStock(admin: AdminGraphql, ids: string[], opts: StockQueryOptions): Promise<StockVariant[]> {
  const out: StockVariant[] = [];
  const query = `#graphql
    query LowStockNodes($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on ProductVariant { ...LowStockVariantFields }
        ... on InventoryItem { variant { ...LowStockVariantFields } }
      }
    }
    ${variantFragment(opts)}`;
  for (let i = 0; i < ids.length; i += 25) {
    const data: any = await gql(admin, query, { ids: ids.slice(i, i + 25) });
    for (const n of data.nodes ?? []) {
      const v = n?.variant ?? (n?.inventoryItem ? n : null);
      if (v?.id) out.push(toStockVariant(v, opts));
    }
  }
  return out;
}

export interface OrderSales {
  orderId: string;
  createdAt: Date;
  cancelled: boolean;
  lines: { variantId: string; qty: number }[];
}

/**
 * Orders created since `since` (Shopify returns the last 60 days without read_all_orders).
 * currentQuantity excludes refunded and removed units.
 */
export async function* iterateOrders(admin: AdminGraphql, since: Date) {
  let after: string | null = null;
  const search = `created_at:>=${since.toISOString()}`;
  for (;;) {
    const data: any = await gql(admin, `#graphql
      query LowStockOrders($after: String, $query: String) {
        orders(first: 10, after: $after, query: $query, sortKey: CREATED_AT) {
          nodes {
            id createdAt cancelledAt
            lineItems(first: 50) { nodes { currentQuantity variant { id } } }
          }
          pageInfo { hasNextPage endCursor }
        }
      }`, { after, query: search });
    yield (data.orders.nodes as any[]).map(
      (o): OrderSales => ({
        orderId: o.id,
        createdAt: new Date(o.createdAt),
        cancelled: !!o.cancelledAt,
        lines: (o.lineItems?.nodes ?? [])
          .filter((l: any) => l.variant?.id && l.currentQuantity > 0)
          .map((l: any) => ({ variantId: l.variant.id, qty: Number(l.currentQuantity) })),
      }),
    );
    if (!data.orders.pageInfo.hasNextPage) return;
    after = data.orders.pageInfo.endCursor;
  }
}
