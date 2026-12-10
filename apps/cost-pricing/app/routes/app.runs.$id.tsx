import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect, useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { startApply, startRevert } from "../services/jobs.server";
import { useAppContext, useT } from "../lib/i18n";
import { formatMoney } from "../lib/money";
import { ACTIVE_STATUSES, statusTone } from "../lib/status";

const PAGE = 100;

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const run = await db.pricingRun.findFirst({ where: { id: params.id, shop: session.shop } });
  if (!run) throw redirect("/app/runs");
  const url = new URL(request.url);
  const view = url.searchParams.get("view") === "skipped" ? "skipped" : "changes";
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const where = {
    runId: run.id,
    status: view === "skipped" ? "skipped" : { not: "skipped" },
  };
  const [rows, total, loggedSkips] = await Promise.all([
    db.priceChange.findMany({
      where,
      orderBy: [{ productTitle: "asc" }, { variantTitle: "asc" }],
      skip: (page - 1) * PAGE,
      take: PAGE,
    }),
    db.priceChange.count({ where }),
    db.priceChange.count({ where: { runId: run.id, status: "skipped" } }),
  ]);
  return { run, rows, view, page, hasNext: page * PAGE < total, loggedSkips };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const intent = String((await request.formData()).get("intent"));
  try {
    if (intent === "apply") await startApply(session.shop, params.id!);
    else if (intent === "revert") await startRevert(session.shop, params.id!);
    return { ok: true };
  } catch (err) {
    return { error: (err as Error).message };
  }
};

export default function RunPage() {
  const { run, rows, view, page, hasNext, loggedSkips } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();
  const t = useT();
  const { locale, currencyCode } = useAppContext();
  const money = (v: string | null) => formatMoney(v, currencyCode, locale);
  const active = ACTIVE_STATUSES.includes(run.status);

  // Poll while the job is running.
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      if (revalidator.state === "idle") revalidator.revalidate();
    }, 2000);
    return () => clearInterval(id);
  }, [active, revalidator]);

  const data = fetcher.data as { error?: string } | undefined;
  useEffect(() => {
    if (data?.error) shopify.toast.show(t(data.error === "busy" ? "errors.busy" : "errors.generic"), { isError: true });
  }, [data, shopify]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = fetcher.state !== "idle";
  const submit = (intent: string) => fetcher.submit({ intent }, { method: "POST" });
  const base = `/app/runs/${run.id}`;

  return (
    <s-page heading={`${t(`kind.${run.kind}`)} · ${new Date(run.createdAt).toLocaleString(locale)}`}>
      <s-link slot="breadcrumb-actions" href="/app/runs">
        {t("nav.history")}
      </s-link>
      {run.status === "previewed" && (
        <s-button
          slot="primary-action"
          variant="primary"
          onClick={() => submit("apply")}
          {...(busy ? { loading: true } : {})}
          {...(!run.changeCount ? { disabled: true } : {})}
        >
          {t("run.apply", { count: run.changeCount })}
        </s-button>
      )}
      {run.status === "applied" && (
        <s-button slot="primary-action" tone="critical" onClick={() => submit("revert")} {...(busy ? { loading: true } : {})}>
          {t("run.undo")}
        </s-button>
      )}

      <s-section>
        <s-stack gap="base">
          <s-stack direction="inline" gap="base" alignItems="center">
            <s-badge tone={statusTone(run.status)}>{t(`status.${run.status}`)}</s-badge>
            {active && <s-spinner accessibilityLabel={t("run.working")} size="base" />}
          </s-stack>
          {run.error && <s-banner tone="critical">{run.error}</s-banner>}
          {run.status === "previewed" && <s-banner tone="info">{t("run.previewNote")}</s-banner>}
          {run.status === "applied" && run.failedCount > 0 && (
            <s-banner tone="warning">{t("run.someFailed", { count: run.failedCount })}</s-banner>
          )}
          <s-grid gridTemplateColumns="repeat(4, 1fr)" gap="base">
            <Stat label={t("run.scanned")} value={run.totalScanned} />
            <Stat label={t("run.changes")} value={run.changeCount} />
            <Stat label={t("run.skipped")} value={run.skipCount} />
            <Stat
              label={run.status === "reverting" ? t("run.reverted") : t("run.applied")}
              value={run.status === "reverting" ? run.progress : run.appliedCount}
            />
          </s-grid>
        </s-stack>
      </s-section>

      <s-section>
        <s-stack direction="inline" gap="small-200" padding="none none base none">
          <s-button variant={view === "changes" ? "primary" : "secondary"} href={base}>
            {t("run.tabChanges")}
          </s-button>
          <s-button variant={view === "skipped" ? "primary" : "secondary"} href={`${base}?view=skipped`}>
            {t("run.tabSkipped", { count: loggedSkips })}
          </s-button>
        </s-stack>
        {rows.length === 0 ? (
          <s-paragraph>{active ? t("run.working") : t("run.noRows")}</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">{t("run.colProduct")}</s-table-header>
              <s-table-header>{t("run.colCost")}</s-table-header>
              <s-table-header>{t("run.colOldPrice")}</s-table-header>
              <s-table-header>{t("run.colNewPrice")}</s-table-header>
              <s-table-header>{t("run.colCompareAt")}</s-table-header>
              <s-table-header>{t("run.colStatus")}</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {rows.map((c) => (
                <s-table-row key={c.id}>
                  <s-table-cell>
                    <s-stack gap="none">
                      <s-text type="strong">{c.productTitle}</s-text>
                      <s-text color="subdued">
                        {c.variantTitle !== "Default Title" ? c.variantTitle : ""}
                        {c.sku ? ` · ${c.sku}` : ""}
                      </s-text>
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>{money(c.cost)}</s-table-cell>
                  <s-table-cell>{money(c.oldPrice)}</s-table-cell>
                  <s-table-cell>{c.newPrice ? money(c.newPrice) : "—"}</s-table-cell>
                  <s-table-cell>
                    {c.oldCompareAt === c.newCompareAt
                      ? money(c.oldCompareAt)
                      : `${money(c.oldCompareAt)} → ${money(c.newCompareAt)}`}
                  </s-table-cell>
                  <s-table-cell>
                    <s-badge tone={c.status === "failed" ? "critical" : c.status === "applied" ? "success" : "neutral"}>
                      {c.status === "skipped" ? t(`skip.${c.reason}`) : t(`change.${c.status}`)}
                    </s-badge>
                    {c.status === "failed" && c.reason && <s-text tone="critical"> {c.reason}</s-text>}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
        <s-stack direction="inline" gap="base" padding="base none none">
          {page > 1 && <s-button href={`${base}?view=${view}&page=${page - 1}`}>{t("common.prev")}</s-button>}
          {hasNext && <s-button href={`${base}?view=${view}&page=${page + 1}`}>{t("common.next")}</s-button>}
        </s-stack>
      </s-section>
    </s-page>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <s-box padding="base" borderWidth="base" borderRadius="base">
      <s-stack gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-heading>{value.toLocaleString()}</s-heading>
      </s-stack>
    </s-box>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
