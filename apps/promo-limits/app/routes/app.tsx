import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate, BILLING_ENABLED, BILLING_TEST, PRO_PLAN } from "../shopify.server";
import db from "../db.server";
import { getSettings } from "../services/store.server";
import { getShopInfo } from "../services/shopify-data.server";
import { ensureValidation } from "../services/coupons.server";
import type { AdminGraphql } from "../services/admin-api.server";
import { normalizeLocale, translate } from "../lib/i18n";

const shopCheckedAt = new Map<string, number>();

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session, billing, redirect } = await authenticate.admin(request);
  const url = new URL(request.url);
  const shop = session.shop;
  let settings = await getSettings(shop);

  // Remember the admin user's language (Shopify passes it on the initial load).
  const rawLocale = url.searchParams.get("locale");
  if (rawLocale && normalizeLocale(rawLocale) !== settings.locale) {
    settings = await db.shopSettings.update({ where: { shop }, data: { locale: normalizeLocale(rawLocale) } });
  }

  if (BILLING_ENABLED && !url.pathname.startsWith("/app/billing")) {
    const { hasActivePayment } = await billing.check({ plans: [PRO_PLAN], isTest: BILLING_TEST });
    if (!hasActivePayment) throw redirect("/app/billing");
  }

  // Store currency/country and the checkout validation, at most every 10 minutes.
  if (Date.now() - (shopCheckedAt.get(shop) ?? 0) > 10 * 60 * 1000) {
    shopCheckedAt.set(shop, Date.now());
    const gql = admin as unknown as AdminGraphql;
    try {
      const info = await getShopInfo(gql);
      if (info.currencyCode !== settings.currencyCode || info.countryCode !== settings.countryCode) {
        settings = await db.shopSettings.update({ where: { shop }, data: info });
      }
    } catch (err) {
      console.error("[promo-limits] could not read shop info", err);
    }
    await ensureValidation(gql, shop);
  }

  // eslint-disable-next-line no-undef
  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    locale: normalizeLocale(settings.locale),
    currencyCode: settings.currencyCode,
  };
};

export default function App() {
  const { apiKey, locale } = useLoaderData<typeof loader>();
  const t = (k: string) => translate(locale, k);

  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app">{t("nav.coupons")}</s-link>
        <s-link href="/app/refusals">{t("nav.refusals")}</s-link>
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
