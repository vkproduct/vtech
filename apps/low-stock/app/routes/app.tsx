import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate, BILLING_ENABLED, BILLING_TEST, PRO_PLAN } from "../shopify.server";
import db from "../db.server";
import { getSettings } from "../services/store.server";
import { maybeCheckOnTheWay } from "../services/check.server";
import { normalizeLocale, translate } from "../lib/i18n";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, billing, redirect } = await authenticate.admin(request);
  const url = new URL(request.url);
  const shop = session.shop;
  let settings = await getSettings(shop);

  // Remember the admin user's language (Shopify passes it on the initial load); alerts use it too.
  const rawLocale = url.searchParams.get("locale");
  if (rawLocale && normalizeLocale(rawLocale) !== settings.locale) {
    settings = await db.shopSettings.update({ where: { shop }, data: { locale: normalizeLocale(rawLocale) } });
  }

  if (BILLING_ENABLED && !url.pathname.startsWith("/app/billing")) {
    const { hasActivePayment } = await billing.check({ plans: [PRO_PLAN], isTest: BILLING_TEST });
    if (!hasActivePayment) throw redirect("/app/billing");
  }

  await maybeCheckOnTheWay(shop, settings);

  // eslint-disable-next-line no-undef
  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    locale: normalizeLocale(settings.locale),
    currencyCode: settings.currencyCode,
    flagged: settings.lowCount + settings.outCount,
  };
};

export default function App() {
  const { apiKey, locale, flagged } = useLoaderData<typeof loader>();
  const t = (k: string) => translate(locale, k);

  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app">{flagged > 0 ? `${t("nav.report")} (${flagged})` : t("nav.report")}</s-link>
        <s-link href="/app/settings">{t("nav.settings")}</s-link>
        <s-link href="/app/notifications">{t("nav.notifications")}</s-link>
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
