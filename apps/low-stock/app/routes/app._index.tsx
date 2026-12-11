import { useEffect, useRef } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useNavigate, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getSettings } from "../services/store.server";
import { isChecking, requestItemCheck, startCheck } from "../services/check.server";
import { dispatchPending, sendDigest, sendTest } from "../services/notify.server";
import { buildReport, parseFilters, supplierValue, type ReportRow } from "../lib/report";
import { collectFields } from "../lib/forms";
import { normalizeThreshold, formatQty } from "../lib/stock";
import { formatMoney } from "../lib/money";
import { isQuietNow } from "../lib/schedule";
import { normalizeLocale, translate, useAppContext, useT } from "../lib/i18n";

/** The page renders at most this many rows (the CSV export has all of them). */
const MAX_ROWS = 500;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const filters = parseFilters(url.searchParams);
  const [settings, states, variantRules, queued] = await Promise.all([
    getSettings(shop),
    db.stockState.findMany({ where: { shop } }),
    db.thresholdRule.findMany({ where: { shop, scope: "variant" } }),
    db.alertEvent.count({ where: { shop, sentAt: null } }),
  ]);
  const report = buildReport(states, filters, settings.periodDays, settings.currencyCode);
  let shown = 0;
  const groups = report.groups.map((g) => {
    const rows = g.rows.slice(0, Math.max(0, MAX_ROWS - shown));
    shown += rows.length;
    return { ...g, rows, hidden: g.rows.length - rows.length };
  });
  return {
    filters,
    groups,
    suppliers: report.suppliers,
    total: report.total,
    reorderTotal: report.reorderTotal,
    overrides: Object.fromEntries(variantRules.map((r) => [r.targetId, r.threshold])),
    queued,
    checking: isChecking(shop),
    quiet: isQuietNow(settings, new Date()),
    settings: {
      lastCheckAt: settings.lastCheckAt,
      lastError: settings.lastError,
      lastErrorAt: settings.lastErrorAt,
      retryAt: settings.retryAt,
      lastSentAt: settings.lastSentAt,
      periodDays: settings.periodDays,
      coverDays: settings.coverDays,
      lowCount: settings.lowCount,
      outCount: settings.outCount,
    },
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const f = Object.fromEntries(await request.formData()) as Record<string, string>;

  if (f.intent === "check") {
    startCheck(shop);
    return { toast: "report.checkStarted" };
  }
  if (f.intent === "digest") {
    const r = await sendDigest(shop, { force: true });
    return { results: r.results ?? [] };
  }
  if (f.intent === "test") {
    const settings = await getSettings(shop);
    const locale = normalizeLocale(settings.locale);
    return { results: await sendTest(settings, translate(locale, "notifications.testText", { shop: settings.shopName || shop })) };
  }
  if (f.intent === "retry") {
    return { results: (await dispatchPending(shop, { force: true })).results ?? [] };
  }
  if (f.intent === "thresholds") {
    // Fields th_<variantId> → own threshold of the variant ("" removes it, -1 excludes).
    const existing = new Map(
      (await db.thresholdRule.findMany({ where: { shop, scope: "variant" } })).map((r) => [r.targetId, r]),
    );
    const titles = JSON.parse(f.titles || "{}") as Record<string, string>;
    const changed: string[] = [];
    for (const [name, raw] of Object.entries(f)) {
      if (!name.startsWith("th_")) continue;
      const variantId = name.slice(3);
      const value = normalizeThreshold(raw);
      const old = existing.get(variantId);
      if ((old?.threshold ?? "") === value) continue;
      changed.push(variantId);
      if (value === "" && !old?.packSize) {
        if (old) await db.thresholdRule.delete({ where: { id: old.id } });
      } else {
        await db.thresholdRule.upsert({
          where: { shop_scope_targetId: { shop, scope: "variant", targetId: variantId } },
          create: { shop, scope: "variant", targetId: variantId, label: titles[variantId] ?? "", threshold: value },
          update: { threshold: value },
        });
      }
    }
    if (changed.length) requestItemCheck(shop, changed, 100);
    return { toast: changed.length ? "report.thresholdsSaved" : "report.nothingChanged" };
  }
  return null;
};

type ActionData = { toast?: string; results?: { label: string; ok: boolean; error?: string }[] } | null;

export default function ReportPage() {
  const data = useLoaderData<typeof loader>();
  const { filters, groups, suppliers, settings } = data;
  const fetcher = useFetcher<ActionData>();
  const shopify = useAppBridge();
  const navigate = useNavigate();
  const revalidator = useRevalidator();
  const t = useT();
  const { locale, currencyCode } = useAppContext();
  const filterRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const money = (v: string | null) => formatMoney(v, currencyCode, locale);
  const busy = fetcher.state !== "idle";

  const result = fetcher.data as ActionData;
  useEffect(() => {
    if (result?.toast) shopify.toast.show(t(result.toast));
    if (result?.results) {
      const failed = result.results.filter((r) => !r.ok).length;
      if (!result.results.length) shopify.toast.show(t("report.noRecipients"), { isError: true });
      else shopify.toast.show(failed ? t("report.sentWithErrors", { failed }) : t("report.sent"), { isError: !!failed });
    }
  }, [result, shopify]); // eslint-disable-line react-hooks/exhaustive-deps

  // While a check runs in the background, refresh every few seconds.
  useEffect(() => {
    if (!data.checking) return;
    const id = setTimeout(() => revalidator.revalidate(), 3000);
    return () => clearTimeout(id);
  }, [data.checking, data, revalidator]);

  const applyFilters = () => {
    const v = collectFields(filterRef.current);
    const p = new URLSearchParams();
    if (v.q) p.set("q", v.q);
    if (v.status && v.status !== "all") p.set("status", v.status);
    if (v.supplier && v.supplier !== "__all") p.set("supplier", v.supplier);
    navigate(`/app?${p.toString()}`);
  };

  const saveThresholds = () => {
    const titles: Record<string, string> = {};
    groups.forEach((g) => g.rows.forEach((r) => (titles[r.variantId] = r.title)));
    fetcher.submit(
      { intent: "thresholds", titles: JSON.stringify(titles), ...collectFields(tableRef.current) },
      { method: "POST" },
    );
  };

  const exportCsv = async () => {
    const v = collectFields(exportRef.current);
    const p = new URLSearchParams({ delimiter: v.delimiter || (locale === "en" ? "comma" : "semicolon") });
    if (v.exportSupplier && v.exportSupplier !== "__all") p.set("supplier", v.exportSupplier);
    // App Bridge adds the session token to same-origin fetch requests.
    const res = await fetch(`/app/export?${p.toString()}`);
    if (!res.ok) {
      shopify.toast.show(t("report.exportFailed"), { isError: true });
      return;
    }
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "low-stock.csv";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const statusBadge = (r: ReportRow) =>
    r.level === "out" ? (
      <s-badge tone="critical">{t("level.out")}</s-badge>
    ) : r.reason === "days" ? (
      <s-badge tone="caution">{t("level.days")}</s-badge>
    ) : (
      <s-badge tone="warning">{t("level.low")}</s-badge>
    );

  const supplierLabel = (s: string) => s || t("report.noSupplier");

  return (
    <s-page heading={t("report.title")}>
      <s-button
        slot="primary-action"
        variant="primary"
        onClick={() => fetcher.submit({ intent: "check" }, { method: "POST" })}
        {...(busy || data.checking ? { loading: true } : {})}
      >
        {t("report.checkNow")}
      </s-button>
      <s-button slot="secondary-actions" onClick={() => fetcher.submit({ intent: "digest" }, { method: "POST" })}>
        {t("report.sendDigest")}
      </s-button>
      <s-button slot="secondary-actions" onClick={() => fetcher.submit({ intent: "test" }, { method: "POST" })}>
        {t("report.sendTest")}
      </s-button>

      {settings.lastError && (
        <s-banner tone="critical" heading={t("report.errorHeading")}>
          <s-stack gap="small-200">
            <s-text>{settings.lastError}</s-text>
            {settings.lastErrorAt && (
              <s-text color="subdued">
                {new Date(settings.lastErrorAt).toLocaleString(locale)}
                {settings.retryAt && new Date(settings.retryAt) > new Date()
                  ? ` · ${t("report.retryAt", { time: new Date(settings.retryAt).toLocaleTimeString(locale) })}`
                  : ""}
              </s-text>
            )}
            <s-button onClick={() => fetcher.submit({ intent: "retry" }, { method: "POST" })}>{t("report.retryNow")}</s-button>
          </s-stack>
        </s-banner>
      )}
      {data.queued > 0 && (
        <s-banner tone="info">
          {data.quiet ? t("report.queuedQuiet", { count: data.queued }) : t("report.queued", { count: data.queued })}
        </s-banner>
      )}

      <s-section>
        <s-stack gap="base">
          <s-stack direction="inline" gap="large">
            <s-text>{t("report.outCount", { count: settings.outCount })}</s-text>
            <s-text>{t("report.lowCount", { count: settings.lowCount })}</s-text>
            <s-text>{t("report.reorderTotal", { total: money(data.reorderTotal) })}</s-text>
          </s-stack>
          <s-text color="subdued">
            {data.checking
              ? t("report.checking")
              : settings.lastCheckAt
                ? t("report.lastCheck", { date: new Date(settings.lastCheckAt).toLocaleString(locale) })
                : t("report.neverChecked")}
            {" · "}
            {t("report.forecastNote", { period: settings.periodDays, cover: settings.coverDays })}
          </s-text>
          <div ref={filterRef}>
            <s-stack direction="inline" gap="base" alignItems="end">
              <s-search-field name="q" label={t("report.search")} labelAccessibilityVisibility="exclusive" placeholder={t("report.search")} value={filters.q} />
              <s-select name="status" label={t("report.status")} value={filters.status}>
                {(["all", "out", "low", "days"] as const).map((s) => (
                  <s-option key={s} value={s}>
                    {t(`filter.${s}`)}
                  </s-option>
                ))}
              </s-select>
              <s-select name="supplier" label={t("report.supplier")} value={filters.supplier == null ? "__all" : supplierValue(filters.supplier)}>
                <s-option value="__all">{t("filter.allSuppliers")}</s-option>
                {suppliers.map((s) => (
                  <s-option key={s} value={supplierValue(s)}>
                    {supplierLabel(s)}
                  </s-option>
                ))}
              </s-select>
              <s-button onClick={applyFilters}>{t("report.apply")}</s-button>
            </s-stack>
          </div>
        </s-stack>
      </s-section>

      {data.total === 0 ? (
        <s-section>
          <s-paragraph>{settings.lastCheckAt ? t("report.empty") : t("report.firstCheck")}</s-paragraph>
        </s-section>
      ) : (
        <div ref={tableRef}>
          {groups.map((g) => (
            <s-section
              key={g.supplier}
              heading={`${supplierLabel(g.supplier)} · ${t("report.groupSummary", { count: g.rows.length + g.hidden, total: money(g.reorderTotal) })}`}
            >
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">{t("col.product")}</s-table-header>
                  <s-table-header>{t("col.status")}</s-table-header>
                  <s-table-header format="numeric">{t("col.stock")}</s-table-header>
                  <s-table-header>{t("col.ownThreshold")}</s-table-header>
                  <s-table-header format="numeric">{t("col.sold", { days: settings.periodDays })}</s-table-header>
                  <s-table-header format="numeric">{t("col.perDay")}</s-table-header>
                  <s-table-header format="numeric">{t("col.daysLeft")}</s-table-header>
                  <s-table-header format="numeric">{t("col.turnover")}</s-table-header>
                  <s-table-header format="numeric">{t("col.reorder")}</s-table-header>
                  <s-table-header format="currency">{t("col.reorderCost")}</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {g.rows.map((r) => (
                    <s-table-row key={`${r.inventoryItemId}|${r.locationKey}`}>
                      <s-table-cell>
                        <s-stack gap="small-500">
                          <s-link href={`shopify://admin/products/${r.productId.split("/").pop()}/variants/${r.variantId.split("/").pop()}`} target="_top">
                            {r.title}
                          </s-link>
                          <s-text color="subdued">
                            {[r.sku, r.locationName].filter(Boolean).join(" · ")}
                          </s-text>
                        </s-stack>
                      </s-table-cell>
                      <s-table-cell>{statusBadge(r)}</s-table-cell>
                      <s-table-cell>
                        {formatQty(r.qty, locale)}
                        {r.threshold !== "" && <s-text color="subdued"> / {formatQty(Number(r.threshold), locale)}</s-text>}
                      </s-table-cell>
                      <s-table-cell>
                        <s-text-field
                          name={`th_${r.variantId}`}
                          label={t("col.ownThreshold")}
                          labelAccessibilityVisibility="exclusive"
                          value={data.overrides[r.variantId] ?? ""}
                          placeholder={t("report.inherit")}
                        />
                      </s-table-cell>
                      <s-table-cell>{formatQty(r.soldInPeriod, locale)}</s-table-cell>
                      <s-table-cell>{formatQty(r.perDay, locale)}</s-table-cell>
                      <s-table-cell>{r.daysLeft == null ? "∞" : formatQty(r.daysLeft, locale)}</s-table-cell>
                      <s-table-cell>
                        {r.turnoverDays == null
                          ? "—"
                          : t("report.turnoverValue", {
                              days: formatQty(Math.round(r.turnoverDays), locale),
                              turns: formatQty(r.turns ?? 0, locale),
                            })}
                      </s-table-cell>
                      <s-table-cell>
                        {formatQty(r.reorderQty, locale)}
                        {r.packSize > 1 && <s-text color="subdued"> ×{r.packSize}</s-text>}
                      </s-table-cell>
                      <s-table-cell>{money(r.reorderCost)}</s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
              {g.hidden > 0 && <s-text color="subdued">{t("report.hiddenRows", { count: g.hidden })}</s-text>}
            </s-section>
          ))}
          <s-section>
            <s-stack direction="inline" gap="base">
              <s-button variant="primary" onClick={saveThresholds} {...(busy ? { loading: true } : {})}>
                {t("report.saveThresholds")}
              </s-button>
              <s-text color="subdued">{t("report.thresholdHelp")}</s-text>
            </s-stack>
          </s-section>
        </div>
      )}

      <s-section slot="aside" heading={t("report.exportHeading")}>
        <div ref={exportRef}>
          <s-stack gap="base">
            <s-select name="exportSupplier" label={t("report.exportWhat")} value="__all">
              <s-option value="__all">{t("report.exportAll")}</s-option>
              {suppliers.map((s) => (
                <s-option key={s} value={supplierValue(s)}>
                  {t("report.exportPo", { supplier: supplierLabel(s) })}
                </s-option>
              ))}
            </s-select>
            <s-select name="delimiter" label={t("report.delimiter")} value={locale === "en" ? "comma" : "semicolon"}>
              <s-option value="comma">{t("report.delimiterComma")}</s-option>
              <s-option value="semicolon">{t("report.delimiterSemicolon")}</s-option>
            </s-select>
            <s-button onClick={exportCsv}>{t("report.exportCsv")}</s-button>
          </s-stack>
        </div>
      </s-section>
      <s-section slot="aside" heading={t("report.howTitle")}>
        <s-unordered-list>
          <s-list-item>{t("report.how1")}</s-list-item>
          <s-list-item>{t("report.how2")}</s-list-item>
          <s-list-item>{t("report.how3")}</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
