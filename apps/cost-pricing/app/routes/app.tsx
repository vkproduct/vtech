import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate, BILLING_ENABLED, BILLING_TEST, PRO_PLAN } from "../shopify.server";
import db from "../db.server";
import { getSettings } from "../services/store.server";
import { getShopCurrency } from "../services/catalog.server";
import { maybeScanOnTheWay } from "../services/jobs.server";
import type { AdminGraphql } from "../services/admin-api.server";
import { normalizeLocale, translate } from "../lib/i18n";

const currencyCheckedAt = new Map<string, number>();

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

  // Keep the store currency fresh (cheap query, at most every 10 minutes).
  if (Date.now() - (currencyCheckedAt.get(shop) ?? 0) > 10 * 60 * 1000) {
    currencyCheckedAt.set(shop, Date.now());
    try {
      const currency = await getShopCurrency(admin as unknown as AdminGraphql);
      if (currency !== settings.currencyCode) {
        settings = await db.shopSettings.update({ where: { shop }, data: { currencyCode: currency } });
      }
    } catch (err) {
      console.error("[cost-pricing] could not read shop currency", err);
    }
  }

  if (BILLING_ENABLED && !url.pathname.startsWith("/app/billing")) {
    const { hasActivePayment } = await billing.check({ plans: [PRO_PLAN], isTest: BILLING_TEST });
    if (!hasActivePayment) throw redirect("/app/billing");
  }

  await maybeScanOnTheWay(shop);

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
        <s-link href="/app">{t("nav.rules")}</s-link>
        <s-link href="/app/runs">{t("nav.history")}</s-link>
        <s-link href="/app/settings">{t("nav.settings")}</s-link>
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
