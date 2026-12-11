import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useNavigate, useSearchParams } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import type { AdminGraphql } from "../services/admin-api.server";
import { getSettings, listCoupons } from "../services/store.server";
import { searchCodeDiscounts, type StoreDiscount } from "../services/shopify-data.server";
import { enableOnDiscount, ensureValidation } from "../services/coupons.server";
import { parseTags } from "../lib/usage";
import { useAppContext, useT } from "../lib/i18n";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const [coupons, settings, usageCounts, refusalCount] = await Promise.all([
    listCoupons(shop),
    getSettings(shop),
    db.couponUsage.groupBy({ by: ["couponId"], where: { shop, active: true }, _count: { _all: true } }),
    db.refusal.count({ where: { shop, createdAt: { gte: new Date(Date.now() - 30 * 86400_000) } } }),
  ]);
  let discounts: StoreDiscount[] = [];
  let discountsError: string | null = null;
  try {
    discounts = await searchCodeDiscounts(admin as unknown as AdminGraphql, q);
  } catch (err) {
    discountsError = (err as Error).message;
  }
  const managed = new Set(coupons.filter((c) => c.enabled).flatMap((c) => [c.nativeId, c.appDiscountId]));
  const uses = Object.fromEntries(usageCounts.map((u) => [u.couponId, u._count._all]));
  return {
    q,
    coupons: coupons.map((c) => ({ ...c, uses: uses[c.id] ?? 0, tags: parseTags(c.audienceTags) })),
    available: discounts.filter((d) => !d.isApp && !managed.has(d.id)),
    discountsError,
    validationError: settings.validationError,
    refusalCount,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const gql = admin as unknown as AdminGraphql;
  try {
    if (intent === "enable") {
      const coupon = await enableOnDiscount(gql, session.shop, String(form.get("discountId")));
      return { couponId: coupon.id };
    }
    if (intent === "validation") {
      const error = await ensureValidation(gql, session.shop);
      return error ? { error } : { ok: true };
    }
  } catch (err) {
    return { error: (err as Error).message };
  }
  return { error: "unknown_intent" };
};

export default function CouponsPage() {
  const { q, coupons, available, discountsError, validationError, refusalCount } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const navigate = useNavigate();
  const [, setSearchParams] = useSearchParams();
  const shopify = useAppBridge();
  const t = useT();
  const { locale } = useAppContext();
  const [search, setSearch] = useState(q);

  const data = fetcher.data as { couponId?: string; error?: string; ok?: boolean } | undefined;
  useEffect(() => {
    if (data?.couponId) navigate(`/app/coupons/${data.couponId}`);
    if (data?.error) shopify.toast.show(t(data.error === "app_discount" ? "errors.appDiscount" : "errors.generic"), { isError: true });
  }, [data, navigate, shopify]); // eslint-disable-line react-hooks/exhaustive-deps

  const enabling = fetcher.state !== "idle" ? String(fetcher.formData?.get("discountId") ?? "") : "";
  const active = coupons.filter((c) => c.enabled);
  const paused = coupons.filter((c) => !c.enabled && c.original);

  return (
    <s-page heading={t("coupons.title")}>
      {validationError && (
        <s-banner tone="critical" heading={t("coupons.validationProblem")}>
          <s-paragraph>
            {validationError === "disabled" ? t("coupons.validationDisabled") : t("coupons.validationError", { error: validationError })}
          </s-paragraph>
          <s-button onClick={() => fetcher.submit({ intent: "validation" }, { method: "POST" })}>
            {t("coupons.validationRetry")}
          </s-button>
        </s-banner>
      )}
      {paused.length > 0 && (
        <s-banner tone="warning" heading={t("coupons.pausedTitle")}>
          <s-paragraph>{t("coupons.pausedText")}</s-paragraph>
          {paused.map((c) => (
            <s-link key={c.id} href={`/app/coupons/${c.id}`}>
              {c.code}
            </s-link>
          ))}
        </s-banner>
      )}

      <s-section heading={t("coupons.managedHeading")}>
        <s-paragraph>{t("coupons.intro")}</s-paragraph>
        {active.length === 0 ? (
          <s-stack gap="base" alignItems="center" padding="large">
            <s-heading>{t("coupons.emptyTitle")}</s-heading>
            <s-paragraph>{t("coupons.emptyText")}</s-paragraph>
          </s-stack>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">{t("coupons.colCode")}</s-table-header>
              <s-table-header>{t("coupons.colLimit")}</s-table-header>
              <s-table-header>{t("coupons.colAudience")}</s-table-header>
              <s-table-header>{t("coupons.colMode")}</s-table-header>
              <s-table-header format="numeric">{t("coupons.colUses")}</s-table-header>
              <s-table-header>{t("coupons.colStatus")}</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {active.map((c) => (
                <s-table-row key={c.id}>
                  <s-table-cell>
                    <s-link href={`/app/coupons/${c.id}`}>{c.code}</s-link>
                    <s-text color="subdued"> · {c.title}</s-text>
                  </s-table-cell>
                  <s-table-cell>{c.usageLimit > 0 ? t("coupons.perCustomer", { n: c.usageLimit }) : t("coupons.unlimited")}</s-table-cell>
                  <s-table-cell>
                    {c.audienceMode === "all" || !c.tags.length
                      ? t("audience.all")
                      : `${t(`audience.${c.audienceMode}`)}: ${c.tags.join(", ")}`}
                  </s-table-cell>
                  <s-table-cell>{t(`mode.${c.mode}`)}</s-table-cell>
                  <s-table-cell>{c.uses}</s-table-cell>
                  <s-table-cell>
                    {c.syncError && c.syncError !== "truncated" ? (
                      <s-badge tone="critical">{t("coupons.syncFailed")}</s-badge>
                    ) : (
                      <s-badge tone="success">{t("coupons.on")}</s-badge>
                    )}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section heading={t("coupons.addHeading")}>
        <s-stack gap="base">
          <s-paragraph>{t("coupons.addIntro")}</s-paragraph>
          <s-stack direction="inline" gap="base" alignItems="end">
            <s-search-field
              label={t("coupons.search")}
              labelAccessibilityVisibility="exclusive"
              placeholder={t("coupons.searchPlaceholder")}
              value={search}
              onInput={(e) => setSearch(e.currentTarget.value)}
            />
            <s-button onClick={() => setSearchParams(search ? { q: search } : {})}>{t("coupons.searchButton")}</s-button>
          </s-stack>
          {discountsError && <s-banner tone="critical">{t("errors.generic")}</s-banner>}
          {available.length === 0 ? (
            <s-paragraph>
              <s-text color="subdued">{t("coupons.noneAvailable")}</s-text>
            </s-paragraph>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">{t("coupons.colCode")}</s-table-header>
                <s-table-header>{t("coupons.colSummary")}</s-table-header>
                <s-table-header>{t("coupons.colStatus")}</s-table-header>
                <s-table-header>{t("coupons.colActions")}</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {available.map((d) => (
                  <s-table-row key={d.id}>
                    <s-table-cell>
                      {d.code}
                      <s-text color="subdued"> · {d.title}</s-text>
                    </s-table-cell>
                    <s-table-cell>{d.summary}</s-table-cell>
                    <s-table-cell>
                      <s-badge tone={d.status === "ACTIVE" ? "success" : "neutral"}>{d.status.toLowerCase()}</s-badge>
                    </s-table-cell>
                    <s-table-cell>
                      <s-button
                        variant="primary"
                        onClick={() => fetcher.submit({ intent: "enable", discountId: d.id }, { method: "POST" })}
                        {...(enabling === d.id ? { loading: true } : {})}
                      >
                        {t("coupons.enable")}
                      </s-button>
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
        </s-stack>
      </s-section>

      <s-section slot="aside" heading={t("coupons.howTitle")}>
        <s-unordered-list>
          <s-list-item>{t("coupons.how1")}</s-list-item>
          <s-list-item>{t("coupons.how2")}</s-list-item>
          <s-list-item>{t("coupons.how3")}</s-list-item>
          <s-list-item>{t("coupons.how4")}</s-list-item>
        </s-unordered-list>
      </s-section>

      <s-section slot="aside" heading={t("nav.refusals")}>
        <s-paragraph>{t("coupons.refusals30", { n: refusalCount.toLocaleString(locale) })}</s-paragraph>
        <s-link href="/app/refusals">{t("coupons.openRefusals")}</s-link>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
