import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { useAppContext, useT } from "../lib/i18n";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const couponId = new URL(request.url).searchParams.get("coupon");
  const refusals = await db.refusal.findMany({
    where: { shop: session.shop, ...(couponId ? { couponId } : {}) },
    orderBy: { createdAt: "desc" },
    take: 300,
  });
  return { refusals, filtered: !!couponId };
};

export default function RefusalsPage() {
  const { refusals, filtered } = useLoaderData<typeof loader>();
  const t = useT();
  const { locale } = useAppContext();
  return (
    <s-page heading={t("refusals.title")}>
      <s-section>
        <s-stack gap="base">
          <s-paragraph>{t("refusals.intro")}</s-paragraph>
          {filtered && <s-link href="/app/refusals">{t("refusals.showAll")}</s-link>}
          {refusals.length === 0 ? (
            <s-paragraph>
              <s-text color="subdued">{t("refusals.empty")}</s-text>
            </s-paragraph>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">{t("refusals.when")}</s-table-header>
                <s-table-header>{t("refusals.code")}</s-table-header>
                <s-table-header>{t("refusals.who")}</s-table-header>
                <s-table-header>{t("refusals.reason")}</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {refusals.map((r) => (
                  <s-table-row key={r.id}>
                    <s-table-cell>{new Date(r.createdAt).toLocaleString(locale)}</s-table-cell>
                    <s-table-cell>{r.couponId ? <s-link href={`/app/coupons/${r.couponId}`}>{r.code}</s-link> : r.code}</s-table-cell>
                    <s-table-cell>
                      {[r.email, r.phone ? `+${r.phone}` : null, r.customerId ? t("refusals.customer", { id: r.customerId }) : null]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </s-table-cell>
                    <s-table-cell>{t(`refusals.reason_${r.reason}`)}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
