/* eslint-disable @typescript-eslint/no-explicit-any -- untyped Admin API JSON and web-component elements */
import { useEffect, useRef, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect, useFetcher, useLoaderData, useNavigate } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getSettings, nextPosition } from "../services/store.server";
import { collectFields } from "../lib/forms";
import { useAppContext, useT } from "../lib/i18n";
import { currencyDigits } from "../lib/money";
import { ROUNDING_PRESETS, validateRule, type PricingRule, type ScopeType } from "../lib/pricing";
import { describeRounding } from "../lib/describe";

const SCOPES: ScopeType[] = ["all", "collection", "productType", "vendor", "tag"];

const EMPTY = {
  id: "new",
  name: "",
  enabled: true,
  scopeType: "all",
  scopeValue: "",
  scopeLabel: "",
  costMin: "",
  costMax: "",
  markupPercent: "50",
  addAmount: "",
  rounding: ".99",
};

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  if (params.id === "new") return { rule: EMPTY };
  const rule = await db.pricingRule.findFirst({ where: { id: params.id, shop: session.shop } });
  if (!rule) throw redirect("/app");
  return { rule };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const f = Object.fromEntries(await request.formData()) as Record<string, string>;
  const scopeType = (SCOPES.includes(f.scopeType as ScopeType) ? f.scopeType : "all") as ScopeType;
  const data = {
    name: (f.name ?? "").trim(),
    enabled: f.enabled === "on",
    scopeType,
    scopeValue: scopeType === "all" ? "" : (f.scopeValue ?? "").trim(),
    scopeLabel: scopeType === "collection" ? (f.scopeLabel ?? "").trim() : "",
    costMin: (f.costMin ?? "").trim().replace(",", "."),
    costMax: (f.costMax ?? "").trim().replace(",", "."),
    markupPercent: ((f.markupPercent ?? "").trim() || "0").replace(",", "."),
    addAmount: (f.addAmount ?? "").trim().replace(",", "."),
    rounding: ((f.roundingCustom ?? "").trim().replace(/^…/, "") || (f.roundingPreset ?? "")).replace(",", "."),
  };
  const settings = await getSettings(shop);
  const errors = validateRule({ id: "", ...data } as PricingRule, currencyDigits(settings.currencyCode));
  if (Object.keys(errors).length) return { errors };

  if (params.id === "new") {
    await db.pricingRule.create({ data: { ...data, shop, position: await nextPosition(shop) } });
  } else {
    await db.pricingRule.updateMany({ where: { id: params.id, shop }, data });
  }
  return { saved: true };
};

/** React 18 does not forward custom-element events, so listen on the element directly. */
function useElementValue(initial: string) {
  const ref = useRef<HTMLElement>(null);
  const [value, setValue] = useState(initial);
  useEffect(() => {
    const el = ref.current as any;
    if (!el) return;
    const handler = () => setValue(String(el.value ?? ""));
    el.addEventListener("change", handler);
    el.addEventListener("input", handler);
    return () => {
      el.removeEventListener("change", handler);
      el.removeEventListener("input", handler);
    };
  }, []);
  return [ref, value] as const;
}

export default function RuleEditor() {
  const { rule } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const navigate = useNavigate();
  const shopify = useAppBridge();
  const t = useT();
  const { currencyCode, locale } = useAppContext();
  const formRef = useRef<HTMLDivElement>(null);
  const [scopeRef, scopeType] = useElementValue(rule.scopeType);
  const [collection, setCollection] = useState(
    rule.scopeType === "collection" ? { id: rule.scopeValue, title: rule.scopeLabel } : null,
  );

  const digits = currencyDigits(currencyCode);
  const presets = ROUNDING_PRESETS.filter((p) => !p.includes(".") || p.split(".")[1].length <= digits);
  const isPreset = (presets as readonly string[]).includes(rule.rounding);

  const result = fetcher.data as { saved?: boolean; errors?: Record<string, string> } | undefined;
  const errors = result?.errors ?? {};
  const err = (field: string) => (errors[field] ? { error: t(errors[field]) } : {});

  useEffect(() => {
    if (result?.saved) {
      shopify.toast.show(t("editor.saved"));
      navigate("/app");
    }
  }, [result, navigate, shopify]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickCollection = async () => {
    const selected = await shopify.resourcePicker({ type: "collection", multiple: false });
    const c = selected?.[0] as { id: string; title: string } | undefined;
    if (c) setCollection({ id: c.id, title: c.title });
  };

  const save = () => fetcher.submit(collectFields(formRef.current), { method: "POST" });
  const saving = fetcher.state !== "idle";

  return (
    <s-page heading={rule.id === "new" ? t("editor.newTitle") : t("editor.editTitle")}>
      <s-link slot="breadcrumb-actions" href="/app">
        {t("nav.rules")}
      </s-link>
      <s-button slot="primary-action" variant="primary" onClick={save} {...(saving ? { loading: true } : {})}>
        {t("editor.save")}
      </s-button>

      <div ref={formRef}>
        <s-section heading={t("editor.scopeHeading")}>
          <s-stack gap="base">
            <s-text-field name="name" label={t("editor.name")} details={t("editor.nameHelp")} value={rule.name} />
            <s-select ref={scopeRef as any} name="scopeType" label={t("editor.scopeType")} value={rule.scopeType}>
              {SCOPES.map((s) => (
                <s-option key={s} value={s}>
                  {t(`scope.${s}`)}
                </s-option>
              ))}
            </s-select>

            {scopeType === "collection" && (
              <s-stack gap="small-200">
                <input type="hidden" name="scopeValue" value={collection?.id ?? ""} />
                <input type="hidden" name="scopeLabel" value={collection?.title ?? ""} />
                <s-text>
                  {collection?.id ? collection.title || collection.id : t("editor.noCollection")}
                </s-text>
                <s-button onClick={pickCollection}>{t("editor.pickCollection")}</s-button>
                {errors.scopeValue && <s-text tone="critical">{t(errors.scopeValue)}</s-text>}
              </s-stack>
            )}
            {(scopeType === "productType" || scopeType === "vendor" || scopeType === "tag") && (
              <s-text-field
                key={scopeType}
                name="scopeValue"
                label={t(`scope.${scopeType}`)}
                details={t("editor.scopeValueHelp")}
                value={rule.scopeType === scopeType ? rule.scopeValue : ""}
                {...err("scopeValue")}
              />
            )}

            <s-stack direction="inline" gap="base">
              <s-text-field
                name="costMin"
                label={t("editor.costMin")}
                prefix={currencyCode}
                value={rule.costMin}
               
                details={t("editor.costRangeHelp")}
                {...err("costMin")}
              />
              <s-text-field
                name="costMax"
                label={t("editor.costMax")}
                prefix={currencyCode}
                value={rule.costMax}
               
                {...err("costMax")}
              />
            </s-stack>
          </s-stack>
        </s-section>

        <s-section heading={t("editor.priceHeading")}>
          <s-stack gap="base">
            <s-paragraph>{t("editor.formula")}</s-paragraph>
            <s-stack direction="inline" gap="base">
              <s-text-field
                name="markupPercent"
                label={t("editor.markup")}
                suffix="%"
                value={rule.markupPercent}
               
                {...err("markupPercent")}
              />
              <s-text-field
                name="addAmount"
                label={t("editor.add")}
                prefix={currencyCode}
                value={rule.addAmount}
               
                details={t("editor.addHelp")}
                {...err("addAmount")}
              />
            </s-stack>
            <s-stack direction="inline" gap="base">
              <s-select name="roundingPreset" label={t("editor.rounding")} value={isPreset ? rule.rounding : ""}>
                {presets.map((p) => (
                  <s-option key={p || "none"} value={p}>
                    {describeRounding(p, locale)}
                    {p ? ` (${t(`roundingExample.${p}`)})` : ""}
                  </s-option>
                ))}
              </s-select>
              <s-text-field
                name="roundingCustom"
                label={t("editor.roundingCustom")}
                placeholder="49.99"
                value={isPreset ? "" : rule.rounding}
                details={t("editor.roundingCustomHelp")}
                {...err("rounding")}
              />
            </s-stack>
            <s-checkbox name="enabled" label={t("editor.enabled")} checked={rule.enabled} />
          </s-stack>
        </s-section>
      </div>

      <s-section slot="aside" heading={t("editor.roundingHelpTitle")}>
        <s-paragraph>{t("editor.roundingHelp")}</s-paragraph>
        <s-unordered-list>
          <s-list-item>…90: 705 → 790</s-list-item>
          <s-list-item>…99: 705 → 799</s-list-item>
          <s-list-item>…9.99: 705 → 709.99</s-list-item>
          <s-list-item>….99: 12.10 → 12.99</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
