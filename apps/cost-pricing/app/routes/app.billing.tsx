import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate, BILLING_ENABLED, BILLING_TEST, PRO_PLAN } from "../shopify.server";
import { useT } from "../lib/i18n";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { billing, redirect } = await authenticate.admin(request);
  if (!BILLING_ENABLED) throw redirect("/app");
  const { hasActivePayment } = await billing.check({ plans: [PRO_PLAN], isTest: BILLING_TEST });
  if (hasActivePayment) throw redirect("/app");
  return { price: process.env.PRO_PLAN_PRICE || "9.99", test: BILLING_TEST };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { billing } = await authenticate.admin(request);
  // Redirects to Shopify's approval screen; Shopify sends the merchant back to the app afterwards.
  await billing.request({ plan: PRO_PLAN, isTest: BILLING_TEST });
  return null;
};

export default function BillingPage() {
  const { price, test } = useLoaderData<typeof loader>();
  const fetcher = useFetcher();
  const t = useT();
  return (
    <s-page heading={t("billing.title")}>
      <s-section heading={t("billing.plan", { price })}>
        <s-stack gap="base">
          <s-paragraph>{t("billing.trial")}</s-paragraph>
          <s-unordered-list>
            <s-list-item>{t("billing.f1")}</s-list-item>
            <s-list-item>{t("billing.f2")}</s-list-item>
            <s-list-item>{t("billing.f3")}</s-list-item>
            <s-list-item>{t("billing.f4")}</s-list-item>
          </s-unordered-list>
          {test && <s-banner tone="info">{t("billing.testNote")}</s-banner>}
          <s-button
            variant="primary"
            onClick={() => fetcher.submit({}, { method: "POST" })}
            {...(fetcher.state !== "idle" ? { loading: true } : {})}
          >
            {t("billing.subscribe")}
          </s-button>
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
