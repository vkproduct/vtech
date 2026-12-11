/* eslint-disable @typescript-eslint/no-explicit-any -- untyped Admin API JSON */
/**
 * Publishes the configuration to Shopify:
 *  1. app-data metafield on the app installation -> read by the theme app extension (Liquid),
 *  2. an automatic app discount running our Discount Function, with its own config metafield.
 *
 * The discount is created on the first save and re-created if the merchant deleted it.
 */
import { gql, type AdminGraphql } from "./admin-api.server";
import { functionConfig, storefrontConfig, type Config } from "../lib/config";

export const FUNCTION_HANDLE = "cart-goals-discount";
export const FUNCTION_NAMESPACE = "$app:cart-goals";
export const FUNCTION_KEY = "function-configuration";
export const STOREFRONT_NAMESPACE = "cart_goals";
export const STOREFRONT_KEY = "config";

const CONTEXT = `#graphql
  query CartGoalsContext {
    currentAppInstallation { id }
    shop { currencyCode }
  }`;

const METAFIELDS_SET = `#graphql
  mutation CartGoalsMetafields($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { field message }
    }
  }`;

const DISCOUNT_NODE = `#graphql
  query CartGoalsDiscount($id: ID!) {
    discountNode(id: $id) {
      id
      discount {
        __typename
        ... on DiscountAutomaticApp { status }
      }
    }
  }`;

const DISCOUNT_CREATE = `#graphql
  mutation CartGoalsDiscountCreate($discount: DiscountAutomaticAppInput!) {
    discountAutomaticAppCreate(automaticAppDiscount: $discount) {
      automaticAppDiscount { discountId }
      userErrors { field message }
    }
  }`;

const DISCOUNT_UPDATE = `#graphql
  mutation CartGoalsDiscountUpdate($id: ID!, $discount: DiscountAutomaticAppInput!) {
    discountAutomaticAppUpdate(id: $id, automaticAppDiscount: $discount) {
      automaticAppDiscount { discountId }
      userErrors { field message }
    }
  }`;

const DISCOUNT_ACTIVATE = `#graphql
  mutation CartGoalsDiscountActivate($id: ID!) {
    discountAutomaticActivate(id: $id) {
      userErrors { field message }
    }
  }`;

const DISCOUNT_DEACTIVATE = `#graphql
  mutation CartGoalsDiscountDeactivate($id: ID!) {
    discountAutomaticDeactivate(id: $id) {
      userErrors { field message }
    }
  }`;

function check(payload: any, what: string) {
  const errors = payload?.userErrors ?? [];
  if (errors.length) throw new Error(`${what}: ${errors.map((e: any) => e.message).join("; ")}`);
}

/** Does the config need the discount to run at all? */
export function discountNeeded(c: Config): boolean {
  if (!c.enabled) return false;
  return c.tiers.some(
    (t) =>
      (t.reward === "percent" && c.discount.enabled && t.percent > 0) ||
      (t.reward === "gift" && !!t.giftVariantId) ||
      (t.reward === "shipping" && c.discount.applyShipping),
  );
}

export interface SyncResult {
  discountId: string | null;
  currencyCode: string;
}

export async function syncToShopify(
  admin: AdminGraphql,
  config: Config,
  discountId: string | null,
): Promise<SyncResult> {
  const ctx = await gql(admin, CONTEXT);
  const installationId: string = ctx.currentAppInstallation.id;
  const currencyCode: string = ctx.shop?.currencyCode ?? "USD";

  // 1. Storefront config (read in Liquid as app.metafields.cart_goals.config).
  const set = await gql(admin, METAFIELDS_SET, {
    metafields: [
      {
        ownerId: installationId,
        namespace: STOREFRONT_NAMESPACE,
        key: STOREFRONT_KEY,
        type: "json",
        value: JSON.stringify({ ...storefrontConfig(config), currency: currencyCode }),
      },
    ],
  });
  check(set.metafieldsSet, "metafieldsSet");

  // 2. Automatic discount.
  const needed = discountNeeded(config);
  let id = discountId;
  let status: string | null = null;
  if (id) {
    const node = await gql(admin, DISCOUNT_NODE, { id });
    if (node.discountNode?.discount?.__typename === "DiscountAutomaticApp") {
      status = node.discountNode.discount.status;
    } else {
      id = null; // deleted in the admin
    }
  }
  if (!id && !needed) return { discountId: null, currencyCode };

  const fnConfig = JSON.stringify(functionConfig(config));
  const discount = {
    title: config.discount.title,
    discountClasses: ["ORDER", "PRODUCT", "SHIPPING"],
    combinesWith: {
      orderDiscounts: config.discount.combineOrder,
      productDiscounts: true,
      shippingDiscounts: true,
    },
  };

  if (!id) {
    const created = await gql(admin, DISCOUNT_CREATE, {
      discount: {
        ...discount,
        functionHandle: FUNCTION_HANDLE,
        startsAt: new Date().toISOString(),
        metafields: [{ namespace: FUNCTION_NAMESPACE, key: FUNCTION_KEY, type: "json", value: fnConfig }],
      },
    });
    check(created.discountAutomaticAppCreate, "discountAutomaticAppCreate");
    return { discountId: created.discountAutomaticAppCreate.automaticAppDiscount.discountId, currencyCode };
  }

  const updated = await gql(admin, DISCOUNT_UPDATE, { id, discount });
  check(updated.discountAutomaticAppUpdate, "discountAutomaticAppUpdate");
  const mf = await gql(admin, METAFIELDS_SET, {
    metafields: [{ ownerId: id, namespace: FUNCTION_NAMESPACE, key: FUNCTION_KEY, type: "json", value: fnConfig }],
  });
  check(mf.metafieldsSet, "metafieldsSet");

  if (needed && status !== "ACTIVE") {
    const r = await gql(admin, DISCOUNT_ACTIVATE, { id });
    check(r.discountAutomaticActivate, "discountAutomaticActivate");
  } else if (!needed && status === "ACTIVE") {
    const r = await gql(admin, DISCOUNT_DEACTIVATE, { id });
    check(r.discountAutomaticDeactivate, "discountAutomaticDeactivate");
  }
  return { discountId: id, currencyCode };
}
