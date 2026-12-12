/* eslint-disable @typescript-eslint/no-explicit-any -- untyped Admin API JSON and web-component elements */
import { gql, type AdminGraphql } from "./admin-api.server";
import type { VariantInput } from "../lib/pricing";

export interface CatalogVariant extends VariantInput {
  inventoryItemId: string;
  productTitle: string;
  variantTitle: string;
  sku: string;
}

const PAGE_SIZE = 200;

const VARIANT_FIELDS = `#graphql
  fragment CostPricingVariant on ProductVariant {
    id
    title
    sku
    price
    compareAtPrice
    inventoryItem { id unitCost { amount } }
    product { id title productType vendor tags }
  }
`;

const VARIANTS_QUERY = `#graphql
  ${VARIANT_FIELDS}
  query CostPricingVariants($first: Int!, $after: String) {
    productVariants(first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ...CostPricingVariant }
    }
  }
`;

const INVENTORY_ITEM_QUERY = `#graphql
  ${VARIANT_FIELDS}
  query CostPricingInventoryItem($id: ID!) {
    inventoryItem(id: $id) {
      id
      variant {
        ...CostPricingVariant
        product { collections(first: 250) { nodes { id } } }
      }
    }
  }
`;

const COLLECTION_PRODUCTS_QUERY = `#graphql
  query CostPricingCollectionProducts($id: ID!, $after: String) {
    collection(id: $id) {
      products(first: 250, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id }
      }
    }
  }
`;

function toVariant(node: any, collectionIds: string[]): CatalogVariant {
  return {
    variantId: node.id,
    productId: node.product.id,
    productTitle: node.product.title,
    variantTitle: node.title,
    sku: node.sku ?? "",
    price: node.price,
    compareAtPrice: node.compareAtPrice ?? null,
    cost: node.inventoryItem?.unitCost?.amount ?? null,
    inventoryItemId: node.inventoryItem?.id ?? "",
    productType: node.product.productType ?? "",
    vendor: node.product.vendor ?? "",
    tags: node.product.tags ?? [],
    collectionIds,
  };
}

/** productId → collection GIDs, only for collections referenced by rules. */
export async function loadCollectionMembership(
  admin: AdminGraphql,
  collectionIds: string[],
): Promise<Map<string, string[]>> {
  const membership = new Map<string, string[]>();
  for (const id of new Set(collectionIds)) {
    let after: string | null = null;
    do {
      const data: any = await gql(admin, COLLECTION_PRODUCTS_QUERY, { id, after });
      const conn = data.collection?.products;
      if (!conn) break;
      for (const p of conn.nodes) {
        const list = membership.get(p.id) ?? [];
        list.push(id);
        membership.set(p.id, list);
      }
      after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
    } while (after);
  }
  return membership;
}

/** Streams every variant of the shop, page by page. */
export async function* iterateVariants(
  admin: AdminGraphql,
  membership: Map<string, string[]>,
): AsyncGenerator<CatalogVariant[]> {
  let after: string | null = null;
  do {
    const data: any = await gql(admin, VARIANTS_QUERY, { first: PAGE_SIZE, after });
    const conn = data.productVariants;
    yield conn.nodes.map((n: any) => toVariant(n, membership.get(n.product.id) ?? []));
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after);
}

export async function getVariantByInventoryItem(
  admin: AdminGraphql,
  inventoryItemId: string,
): Promise<CatalogVariant | null> {
  const data: any = await gql(admin, INVENTORY_ITEM_QUERY, { id: inventoryItemId });
  const v = data.inventoryItem?.variant;
  if (!v) return null;
  return toVariant(v, (v.product.collections?.nodes ?? []).map((c: any) => c.id));
}

export async function getShopCurrency(admin: AdminGraphql): Promise<string> {
  const data: any = await gql(admin, `#graphql
    query CostPricingShop { shop { currencyCode } }`);
  return data.shop.currencyCode;
}

const UPDATE_MUTATION = `#graphql
  mutation CostPricingUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants { id price compareAtPrice }
      userErrors { field message }
    }
  }
`;

export interface PriceWrite {
  variantId: string;
  productId: string;
  price: string;
  compareAtPrice: string | null;
}

/**
 * Writes prices grouped by product. Returns variantId → error message for failures.
 * Shopify recalculates the product's price range itself.
 */
export async function writePrices(
  admin: AdminGraphql,
  writes: PriceWrite[],
  concurrency = 4,
): Promise<Map<string, string>> {
  const failures = new Map<string, string>();
  const byProduct = new Map<string, PriceWrite[]>();
  for (const w of writes) {
    const list = byProduct.get(w.productId) ?? [];
    list.push(w);
    byProduct.set(w.productId, list);
  }
  const groups = [...byProduct.entries()];
  let index = 0;
  async function worker() {
    while (index < groups.length) {
      const [productId, items] = groups[index++];
      try {
        const data: any = await gql(admin, UPDATE_MUTATION, {
          productId,
          variants: items.map((w) => ({
            id: w.variantId,
            price: w.price,
            compareAtPrice: w.compareAtPrice,
          })),
        });
        const errors = data.productVariantsBulkUpdate?.userErrors ?? [];
        if (errors.length) {
          const msg = errors.map((e: any) => e.message).join("; ");
          for (const w of items) failures.set(w.variantId, msg);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const w of items) failures.set(w.variantId, msg);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, groups.length) }, worker));
  return failures;
}
