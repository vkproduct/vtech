import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { useAppContext, useT } from "../lib/i18n";
import { statusTone } from "../lib/status";

const PAGE = 50;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const page = Math.max(1, Number(new URL(request.url).searchParams.get("page")) || 1);
  const [runs, total] = await Promise.all([
    db.pricingRun.findMany({
      where: { shop: session.shop },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE,
      take: PAGE,
    }),
    db.pricingRun.count({ where: { shop: session.shop } }),
  ]);
  return { runs, page, hasNext: page * PAGE < total };
};

export default function RunsPage() {
  const { runs, page, hasNext } = useLoaderData<typeof loader>();
  const t = useT();
  const { locale } = useAppContext();

  return (
    <s-page heading={t("runs.title")}>
      <s-section>
        {runs.length === 0 ? (
          <s-paragraph>{t("runs.empty")}</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">{t("runs.colDate")}</s-table-header>
              <s-table-header>{t("runs.colKind")}</s-table-header>
              <s-table-header>{t("runs.colStatus")}</s-table-header>
              <s-table-header>{t("runs.colScanned")}</s-table-header>
              <s-table-header>{t("runs.colChanges")}</s-table-header>
              <s-table-header>{t("runs.colApplied")}</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {runs.map((r) => (
                <s-table-row key={r.id}>
                  <s-table-cell>
                    <s-link href={`/app/runs/${r.id}`}>{new Date(r.createdAt).toLocaleString(locale)}</s-link>
                  </s-table-cell>
                  <s-table-cell>{t(`kind.${r.kind}`)}</s-table-cell>
                  <s-table-cell>
                    <s-badge tone={statusTone(r.status)}>{t(`status.${r.status}`)}</s-badge>
                  </s-table-cell>
                  <s-table-cell>{r.totalScanned}</s-table-cell>
                  <s-table-cell>{r.changeCount}</s-table-cell>
                  <s-table-cell>{r.appliedCount}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
        <s-stack direction="inline" gap="base" padding="base none none">
          {page > 1 && <s-button href={`/app/runs?page=${page - 1}`}>{t("common.prev")}</s-button>}
          {hasNext && <s-button href={`/app/runs?page=${page + 1}`}>{t("common.next")}</s-button>}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
