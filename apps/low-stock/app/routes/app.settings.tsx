import { useEffect, useRef } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getSettings } from "../services/store.server";
import { startCheck } from "../services/check.server";
import { validMetafieldKey } from "../services/catalog.server";
import { collectFields } from "../lib/forms";
import { normalizeThreshold } from "../lib/stock";
import { useT } from "../lib/i18n";

const clampInt = (raw: string | undefined, min: number, max: number, fallback: number) => {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const [settings, locations, rules] = await Promise.all([
    getSettings(shop),
    db.locationSetting.findMany({ where: { shop }, orderBy: { name: "asc" } }),
    db.thresholdRule.findMany({ where: { shop }, orderBy: [{ scope: "asc" }, { label: "asc" }] }),
  ]);
  return { settings, locations, rules };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const f = Object.fromEntries(await request.formData()) as Record<string, string>;

  if (f.intent === "addRules") {
    const items = JSON.parse(f.items || "[]") as { scope: string; targetId: string; label: string }[];
    for (const it of items) {
      if (!["product", "collection"].includes(it.scope) || !it.targetId) continue;
      await db.thresholdRule.upsert({
        where: { shop_scope_targetId: { shop, scope: it.scope, targetId: it.targetId } },
        create: { shop, scope: it.scope, targetId: it.targetId, label: it.label ?? "", threshold: "" },
        update: { label: it.label ?? "" },
      });
    }
    return { toast: "settings.rulesAdded" };
  }
  if (f.intent === "deleteRule") {
    await db.thresholdRule.deleteMany({ where: { shop, id: f.id } });
    startCheck(shop);
    return { toast: "settings.ruleDeleted" };
  }

  const before = await getSettings(shop);
  const errors: string[] = [];
  const defaultThreshold = normalizeThreshold(f.defaultThreshold);
  if (defaultThreshold === "") errors.push("settings.errThreshold");
  const supplierSource = f.supplierSource === "metafield" ? "metafield" : "vendor";
  const supplierMetafield = (f.supplierMetafield ?? "").trim();
  if (supplierSource === "metafield" && !validMetafieldKey(supplierMetafield)) errors.push("settings.errMetafield");
  if (errors.length) return { errors };

  const locationMode = f.locationMode === "each" ? "each" : "sum";
  const periodDays = clampInt(f.periodDays, 1, 365, before.periodDays);
  await db.shopSettings.update({
    where: { shop },
    data: {
      defaultThreshold,
      daysThreshold: clampInt(f.daysThreshold, 0, 365, 0),
      periodDays,
      coverDays: clampInt(f.coverDays, 1, 365, before.coverDays),
      locationMode,
      skipInactive: f.skipInactive === "on",
      supplierSource,
      supplierMetafield: supplierMetafield || before.supplierMetafield,
      // A longer sales window needs older orders: load them again (up to the 60 days Shopify allows).
      ...(periodDays > before.periodDays ? { salesBackfilledAt: null } : {}),
    },
  });

  for (const loc of await db.locationSetting.findMany({ where: { shop } })) {
    const p = `loc_${loc.locationId}`;
    if (!(`${p}_threshold` in f)) continue;
    await db.locationSetting.update({
      where: { shop_locationId: { shop, locationId: loc.locationId } },
      data: { included: f[`${p}_included`] === "on", threshold: normalizeThreshold(f[`${p}_threshold`]) },
    });
  }
  for (const rule of await db.thresholdRule.findMany({ where: { shop } })) {
    const p = `rule_${rule.id}`;
    if (!(`${p}_threshold` in f)) continue;
    const pack = Math.floor(Number(f[`${p}_pack`]));
    await db.thresholdRule.update({
      where: { id: rule.id },
      data: {
        threshold: normalizeThreshold(f[`${p}_threshold`]),
        packSize: rule.scope !== "collection" && pack > 1 ? pack : null,
      },
    });
  }

  // Switching between "sum" and "each location" re-keys every item: rebuild the list quietly.
  if (locationMode !== before.locationMode) {
    await db.stockState.deleteMany({ where: { shop } });
    startCheck(shop, { silent: true });
  } else startCheck(shop);
  return { toast: "settings.saved" };
};

type ActionData = { toast?: string; errors?: string[] } | null;

export default function SettingsPage() {
  const { settings, locations, rules } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<ActionData>();
  const shopify = useAppBridge();
  const t = useT();
  const formRef = useRef<HTMLDivElement>(null);

  const data = fetcher.data as ActionData;
  useEffect(() => {
    if (data?.toast) shopify.toast.show(t(data.toast));
    if (data?.errors?.length) shopify.toast.show(data.errors.map((e) => t(e)).join(" "), { isError: true });
  }, [data, shopify]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => fetcher.submit(collectFields(formRef.current), { method: "POST" });

  const pick = async (type: "product" | "collection") => {
    const selected = (await shopify.resourcePicker({ type, multiple: true })) as
      | { id: string; title: string }[]
      | undefined;
    if (!selected?.length) return;
    const items = selected.map((s) => ({ scope: type, targetId: s.id, label: s.title }));
    fetcher.submit({ intent: "addRules", items: JSON.stringify(items) }, { method: "POST" });
  };

  const ruleRows = (scope: string) => rules.filter((r) => r.scope === scope);

  const rulesTable = (scope: "variant" | "product" | "collection") => {
    const list = ruleRows(scope);
    if (!list.length) return <s-text color="subdued">{t("settings.noRules")}</s-text>;
    return (
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">{t(`settings.scope.${scope}`)}</s-table-header>
          <s-table-header>{t("settings.threshold")}</s-table-header>
          {scope !== "collection" && <s-table-header>{t("settings.packSize")}</s-table-header>}
          <s-table-header />
        </s-table-header-row>
        <s-table-body>
          {list.map((r) => (
            <s-table-row key={r.id}>
              <s-table-cell>{r.label || r.targetId}</s-table-cell>
              <s-table-cell>
                <s-text-field
                  name={`rule_${r.id}_threshold`}
                  label={t("settings.threshold")}
                  labelAccessibilityVisibility="exclusive"
                  value={r.threshold}
                  placeholder={t("settings.inherit")}
                />
              </s-table-cell>
              {scope !== "collection" && (
                <s-table-cell>
                  <s-number-field
                    name={`rule_${r.id}_pack`}
                    label={t("settings.packSize")}
                    labelAccessibilityVisibility="exclusive"
                    min={1}
                    value={String(r.packSize ?? 1)}
                  />
                </s-table-cell>
              )}
              <s-table-cell>
                <s-button
                  variant="tertiary"
                  tone="critical"
                  onClick={() => fetcher.submit({ intent: "deleteRule", id: r.id }, { method: "POST" })}
                >
                  {t("settings.remove")}
                </s-button>
              </s-table-cell>
            </s-table-row>
          ))}
        </s-table-body>
      </s-table>
    );
  };

  return (
    <s-page heading={t("settings.title")}>
      <s-button
        slot="primary-action"
        variant="primary"
        onClick={save}
        {...(fetcher.state !== "idle" ? { loading: true } : {})}
      >
        {t("settings.save")}
      </s-button>

      <div ref={formRef}>
        <s-section heading={t("settings.thresholdsHeading")}>
          <s-stack gap="base">
            <s-text-field
              name="defaultThreshold"
              label={t("settings.defaultThreshold")}
              details={t("settings.defaultThresholdHelp")}
              value={settings.defaultThreshold}
            />
            <s-number-field
              name="daysThreshold"
              label={t("settings.daysThreshold")}
              details={t("settings.daysThresholdHelp")}
              min={0}
              max={365}
              value={String(settings.daysThreshold)}
            />
            <s-checkbox
              name="skipInactive"
              label={t("settings.skipInactive")}
              details={t("settings.skipInactiveHelp")}
              checked={settings.skipInactive}
            />
            <s-paragraph>
              <s-text color="subdued">{t("settings.priority")}</s-text>
            </s-paragraph>
          </s-stack>
        </s-section>

        <s-section heading={t("settings.forecastHeading")}>
          <s-stack gap="base">
            <s-number-field
              name="periodDays"
              label={t("settings.periodDays")}
              details={t("settings.periodDaysHelp")}
              min={1}
              max={365}
              value={String(settings.periodDays)}
            />
            <s-number-field
              name="coverDays"
              label={t("settings.coverDays")}
              details={t("settings.coverDaysHelp")}
              min={1}
              max={365}
              value={String(settings.coverDays)}
            />
            <s-select name="supplierSource" label={t("settings.supplierSource")} value={settings.supplierSource}>
              <s-option value="vendor">{t("settings.supplierVendor")}</s-option>
              <s-option value="metafield">{t("settings.supplierMetafield")}</s-option>
            </s-select>
            <s-text-field
              name="supplierMetafield"
              label={t("settings.metafieldKey")}
              details={t("settings.metafieldKeyHelp")}
              value={settings.supplierMetafield}
            />
          </s-stack>
        </s-section>

        <s-section heading={t("settings.locationsHeading")}>
          <s-stack gap="base">
            <s-select name="locationMode" label={t("settings.locationMode")} value={settings.locationMode}>
              <s-option value="sum">{t("settings.modeSum")}</s-option>
              <s-option value="each">{t("settings.modeEach")}</s-option>
            </s-select>
            {locations.length === 0 ? (
              <s-text color="subdued">{t("settings.noLocations")}</s-text>
            ) : (
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">{t("settings.location")}</s-table-header>
                  <s-table-header>{t("settings.included")}</s-table-header>
                  <s-table-header>{t("settings.locationThreshold")}</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {locations.map((l) => (
                    <s-table-row key={l.locationId}>
                      <s-table-cell>{l.name}</s-table-cell>
                      <s-table-cell>
                        <s-checkbox
                          name={`loc_${l.locationId}_included`}
                          label={t("settings.included")}
                          checked={l.included}
                        />
                      </s-table-cell>
                      <s-table-cell>
                        <s-text-field
                          name={`loc_${l.locationId}_threshold`}
                          label={t("settings.locationThreshold")}
                          labelAccessibilityVisibility="exclusive"
                          value={l.threshold}
                          placeholder={t("settings.inherit")}
                        />
                      </s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
            )}
            <s-text color="subdued">{t("settings.locationHelp")}</s-text>
          </s-stack>
        </s-section>

        <s-section heading={t("settings.collectionsHeading")}>
          <s-stack gap="base">
            {rulesTable("collection")}
            <s-button onClick={() => pick("collection")}>{t("settings.addCollections")}</s-button>
          </s-stack>
        </s-section>

        <s-section heading={t("settings.productsHeading")}>
          <s-stack gap="base">
            {rulesTable("product")}
            <s-button onClick={() => pick("product")}>{t("settings.addProducts")}</s-button>
          </s-stack>
        </s-section>

        <s-section heading={t("settings.variantsHeading")}>
          <s-stack gap="base">
            {rulesTable("variant")}
            <s-text color="subdued">{t("settings.variantsHelp")}</s-text>
          </s-stack>
        </s-section>
      </div>

      <s-section slot="aside" heading={t("settings.howTitle")}>
        <s-unordered-list>
          <s-list-item>{t("settings.how1")}</s-list-item>
          <s-list-item>{t("settings.how2")}</s-list-item>
          <s-list-item>{t("settings.how3")}</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
