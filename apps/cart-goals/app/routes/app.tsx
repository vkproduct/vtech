import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate, BILLING_ENABLED, BILLING_TEST, PRO_PLAN } from "../shopify.server";
import db from "../db.server";
import { getShopConfig } from "../services/store.server";
import { normalizeLocale, translate } from "../lib/i18n";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing, redirect } = await authenticate.admin(request);
  const url = new URL(request.url);
  const shop = session.shop;
  let row = await getShopConfig(shop);

  // Remember the admin user's language (Shopify passes it on the initial load).
  const rawLocale = url.searchParams.get("locale");
  if (rawLocale && normalizeLocale(rawLocale) !== row.locale) {
    row = await db.shopConfig.update({ where: { shop }, data: { locale: normalizeLocale(rawLocale) } });
  }

  if (BILLING_ENABLED && !url.pathname.startsWith("/app/billing")) {
    const { hasActivePayment } = await billing.check({ plans: [PRO_PLAN], isTest: BILLING_TEST });
    if (!hasActivePayment) throw redirect("/app/billing");
  }

  // eslint-disable-next-line no-undef
  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    locale: normalizeLocale(row.locale),
    currencyCode: row.currencyCode,
    shop,
  };
};

export default function App() {
  const { apiKey, locale } = useLoaderData<typeof loader>();
  const t = (k: string) => translate(locale, k);

  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app">{t("nav.goals")}</s-link>
        <s-link href="/app/setup">{t("nav.setup")}</s-link>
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
