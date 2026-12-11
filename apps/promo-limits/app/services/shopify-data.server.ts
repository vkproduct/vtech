/* eslint-disable @typescript-eslint/no-explicit-any -- untyped Admin API JSON */
/**
 * Admin GraphQL calls: store discounts, metafields, orders backfill, validation.
 */
import { gql, type AdminGraphql } from "./admin-api.server";
import type { OrderFacts } from "../lib/usage";
import { factsFromGraphql } from "../lib/usage";

export const NS = "$app:promo-limits";
export const VALIDATION_HANDLE = "promo-limits-validation";
export const DISCOUNT_HANDLE = "promo-limits-discount";

export interface StoreDiscount {
  id: string;
  type: string;
  title: string;
  code: string;
  status: string;
  startsAt: string | null;
  endsAt: string | null;
  usageLimit: number | null;
  appliesOncePerCustomer: boolean;
  combinesWith: { orderDiscounts: boolean; productDiscounts: boolean; shippingDiscounts: boolean };
  summary: string;
  isApp: boolean;
}

const DISCOUNT_FIELDS = `
  __typename
  ... on DiscountCodeBasic { title status startsAt endsAt usageLimit appliesOncePerCustomer summary
    combinesWith { orderDiscounts productDiscounts shippingDiscounts } codes(first: 1) { nodes { code } } }
  ... on DiscountCodeBxgy { title status startsAt endsAt usageLimit appliesOncePerCustomer summary
    combinesWith { orderDiscounts productDiscounts shippingDiscounts } codes(first: 1) { nodes { code } } }
  ... on DiscountCodeFreeShipping { title status startsAt endsAt usageLimit appliesOncePerCustomer summary
    combinesWith { orderDiscounts productDiscounts shippingDiscounts } codes(first: 1) { nodes { code } } }
  ... on DiscountCodeApp { title status startsAt endsAt usageLimit appliesOncePerCustomer
    combinesWith { orderDiscounts productDiscounts shippingDiscounts } codes(first: 1) { nodes { code } }
    appDiscountType { functionId } }
`;

function toStoreDiscount(node: any): StoreDiscount | null {
  const d = node?.codeDiscount;
  if (!d) return null;
  return {
    id: node.id,
    type: d.__typename,
    title: d.title ?? "",
    code: d.codes?.nodes?.[0]?.code ?? "",
    status: d.status ?? "",
    startsAt: d.startsAt ?? null,
    endsAt: d.endsAt ?? null,
    usageLimit: d.usageLimit ?? null,
    appliesOncePerCustomer: !!d.appliesOncePerCustomer,
    combinesWith: d.combinesWith ?? { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
    summary: d.summary ?? "",
    isApp: d.__typename === "DiscountCodeApp",
  };
}

export async function getShopInfo(admin: AdminGraphql): Promise<{ currencyCode: string; countryCode: string }> {
  const data = await gql(
    admin,
    `#graphql
    query PromoLimitsShop { shop { currencyCode billingAddress { countryCodeV2 } } }`,
  );
  return { currencyCode: data.shop.currencyCode, countryCode: data.shop.billingAddress?.countryCodeV2 ?? "US" };
}

/** Store code discounts (newest first), optionally filtered by a search string. */
export async function searchCodeDiscounts(admin: AdminGraphql, search: string): Promise<StoreDiscount[]> {
  const data = await gql(
    admin,
    `#graphql
    query PromoLimitsDiscounts($query: String) {
      codeDiscountNodes(first: 50, query: $query, sortKey: CREATED_AT, reverse: true) {
        nodes { id codeDiscount { ${DISCOUNT_FIELDS} } }
      }
    }`,
    { query: search.trim() ? search.trim() : null },
  );
  return (data.codeDiscountNodes.nodes as any[]).map(toStoreDiscount).filter((d): d is StoreDiscount => !!d);
}

export async function getCodeDiscount(admin: AdminGraphql, id: string): Promise<StoreDiscount | null> {
  const data = await gql(
    admin,
    `#graphql
    query PromoLimitsDiscount($id: ID!) { codeDiscountNode(id: $id) { id codeDiscount { ${DISCOUNT_FIELDS} } } }`,
    { id },
  );
  return toStoreDiscount(data.codeDiscountNode);
}

function userErrors(payload: any): string | null {
  const errs = payload?.userErrors ?? [];
  return errs.length ? errs.map((e: any) => e.message).join("; ") : null;
}

export async function setMetafields(
  admin: AdminGraphql,
  ownerId: string,
  values: Record<string, unknown>,
): Promise<void> {
  const metafields = Object.entries(values).map(([key, v]) => ({
    ownerId,
    namespace: NS,
    key,
    type: "json",
    value: JSON.stringify(v),
  }));
  const data = await gql(
    admin,
    `#graphql
    mutation PromoLimitsSetMetafields($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { field message } }
    }`,
    { metafields },
  );
  const err = userErrors(data.metafieldsSet);
  if (err) throw new Error(err);
}

export async function deleteMetafields(admin: AdminGraphql, ownerId: string, keys: string[]): Promise<void> {
  const data = await gql(
    admin,
    `#graphql
    mutation PromoLimitsDeleteMetafields($metafields: [MetafieldIdentifierInput!]!) {
      metafieldsDelete(metafields: $metafields) { userErrors { field message } }
    }`,
    { metafields: keys.map((key) => ({ ownerId, namespace: NS, key })) },
  );
  const err = userErrors(data.metafieldsDelete);
  if (err) throw new Error(err);
}

const UPDATE_MUTATION: Record<string, { field: string; input: string; type: string }> = {
  DiscountCodeBasic: { field: "discountCodeBasicUpdate", input: "basicCodeDiscount", type: "DiscountCodeBasicInput" },
  DiscountCodeBxgy: { field: "discountCodeBxgyUpdate", input: "bxgyCodeDiscount", type: "DiscountCodeBxgyInput" },
  DiscountCodeFreeShipping: {
    field: "discountCodeFreeShippingUpdate",
    input: "freeShippingCodeDiscount",
    type: "DiscountCodeFreeShippingInput",
  },
};

/** Changes the code and title of a store (non-app) code discount. */
export async function renameNativeDiscount(
  admin: AdminGraphql,
  type: string,
  id: string,
  code: string,
  title: string,
): Promise<void> {
  const m = UPDATE_MUTATION[type];
  if (!m) throw new Error(`Unsupported discount type ${type}`);
  const data = await gql(
    admin,
    `#graphql
    mutation PromoLimitsRename($id: ID!, $input: ${m.type}!) {
      ${m.field}(id: $id, ${m.input}: $input) { userErrors { field message } }
    }`,
    { id, input: { code, title } },
  );
  const err = userErrors(data[m.field]);
  if (err) throw new Error(err);
}

export async function setDiscountActive(admin: AdminGraphql, id: string, active: boolean): Promise<void> {
  const field = active ? "discountCodeActivate" : "discountCodeDeactivate";
  const data = await gql(
    admin,
    `#graphql
    mutation PromoLimitsActivate($id: ID!) { ${field}(id: $id) { userErrors { field message } } }`,
    { id },
  );
  const err = userErrors(data[field]);
  if (err) throw new Error(err);
}

export async function createAppDiscount(
  admin: AdminGraphql,
  input: {
    code: string;
    title: string;
    startsAt: string | null;
    endsAt: string | null;
    usageLimit: number | null;
    combinesWith: StoreDiscount["combinesWith"];
    metafields: Record<string, unknown>;
  },
): Promise<string> {
  const data = await gql(
    admin,
    `#graphql
    mutation PromoLimitsCreateAppDiscount($discount: DiscountCodeAppInput!) {
      discountCodeAppCreate(codeAppDiscount: $discount) {
        codeAppDiscount { discountId }
        userErrors { field message }
      }
    }`,
    {
      discount: {
        functionHandle: DISCOUNT_HANDLE,
        code: input.code,
        title: input.title,
        startsAt: input.startsAt ?? new Date().toISOString(),
        endsAt: input.endsAt,
        usageLimit: input.usageLimit,
        appliesOncePerCustomer: false,
        combinesWith: input.combinesWith,
        discountClasses: ["PRODUCT"],
        metafields: Object.entries(input.metafields).map(([key, v]) => ({
          namespace: NS,
          key,
          type: "json",
          value: JSON.stringify(v),
        })),
      },
    },
  );
  const err = userErrors(data.discountCodeAppCreate);
  if (err) throw new Error(err);
  return data.discountCodeAppCreate.codeAppDiscount.discountId;
}

export async function deleteCodeDiscount(admin: AdminGraphql, id: string): Promise<void> {
  const data = await gql(
    admin,
    `#graphql
    mutation PromoLimitsDeleteDiscount($id: ID!) { discountCodeDelete(id: $id) { userErrors { field message } } }`,
    { id },
  );
  const err = userErrors(data.discountCodeDelete);
  // Already gone is fine.
  if (err && !/not exist|not found/i.test(err)) throw new Error(err);
}

/** Orders that used a code (Shopify search), newest first. Without read_all_orders: last 60 days. */
export async function* ordersWithCode(
  admin: AdminGraphql,
  code: string,
  shopCountry: string,
  maxPages = 40,
): AsyncGenerator<OrderFacts[]> {
  let after: string | null = null;
  const query = `discount_code:"${code.replace(/(["\\])/g, "\\$1")}"`;
  for (let page = 0; page < maxPages; page++) {
    const data: any = await gql(
      admin,
      `#graphql
      query PromoLimitsOrders($query: String!, $after: String) {
        orders(first: 100, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
          nodes {
            id name email phone createdAt cancelledAt discountCodes
            customer { id defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber } }
            billingAddress { phone countryCodeV2 }
            shippingAddress { phone countryCodeV2 }
          }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { query, after },
    );
    yield (data.orders.nodes as any[]).map((o) => factsFromGraphql(o, shopCountry));
    if (!data.orders.pageInfo.hasNextPage) return;
    after = data.orders.pageInfo.endCursor;
  }
}

export async function getCustomerTags(admin: AdminGraphql, customerId: string): Promise<string[]> {
  const id = customerId.startsWith("gid://") ? customerId : `gid://shopify/Customer/${customerId}`;
  const data = await gql(
    admin,
    `#graphql
    query PromoLimitsCustomerTags($id: ID!) { customer(id: $id) { tags } }`,
    { id },
  );
  return data.customer?.tags ?? [];
}

export async function getValidation(admin: AdminGraphql, id: string): Promise<{ id: string; enabled: boolean } | null> {
  const data = await gql(
    admin,
    `#graphql
    query PromoLimitsValidation($id: ID!) { validation(id: $id) { id enabled } }`,
    { id },
  );
  return data.validation ?? null;
}

export async function createValidation(admin: AdminGraphql, title: string): Promise<string> {
  const data = await gql(
    admin,
    `#graphql
    mutation PromoLimitsCreateValidation($validation: ValidationCreateInput!) {
      validationCreate(validation: $validation) {
        validation { id }
        userErrors { field message }
      }
    }`,
    { validation: { functionHandle: VALIDATION_HANDLE, title, enable: true, blockOnFailure: false } },
  );
  const err = userErrors(data.validationCreate);
  if (err) throw new Error(err);
  return data.validationCreate.validation.id;
}
