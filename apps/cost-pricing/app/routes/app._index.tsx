import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useNavigate } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getSettings, listRules, moveRule } from "../services/store.server";
import { activeRun, startPreview } from "../services/jobs.server";
import { useAppContext, useT } from "../lib/i18n";
import { describeRange, describeRounding, describeScope, example } from "../lib/describe";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const [rules, settings, running, lastRun] = await Promise.all([
    listRules(session.shop),
    getSettings(session.shop),
    activeRun(session.shop),
    db.pricingRun.findFirst({ where: { shop: session.shop }, orderBy: { createdAt: "desc" } }),
  ]);
  return {
    rules,
    autoRecalc: settings.autoRecalc,
    excludeTag: settings.excludeTag,
    activeRunId: running?.id ?? null,
    lastRun,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const id = String(form.get("id") ?? "");

  switch (intent) {
    case "up":
    case "down":
      await moveRule(shop, id, intent);
      return { ok: true };
    case "toggle": {
      const rule = await db.pricingRule.findFirst({ where: { id, shop } });
      if (rule) await db.pricingRule.update({ where: { id }, data: { enabled: !rule.enabled } });
      return { ok: true };
    }
    case "delete":
      await db.pricingRule.deleteMany({ where: { id, shop } });
      return { ok: true };
    case "preview":
      try {
        return { runId: await startPreview(shop) };
      } catch (err) {
        return { error: (err as Error).message };
      }
    default:
      return { error: "unknown_intent" };
  }
};

export default function RulesPage() {
  const { rules, autoRecalc, excludeTag, activeRunId, lastRun } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const navigate = useNavigate();
  const shopify = useAppBridge();
  const t = useT();
  const { locale, currencyCode } = useAppContext();

  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const data = fetcher.data as { runId?: string; error?: string } | undefined;
  useEffect(() => {
    if (data?.runId) navigate(`/app/runs/${data.runId}`);
    if (data?.error) shopify.toast.show(t(data.error === "busy" ? "errors.busy" : "errors.generic"), { isError: true });
  }, [data, navigate, shopify]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = (intent: string, id?: string) =>
    fetcher.submit({ intent, ...(id ? { id } : {}) }, { method: "POST" });

  const enabledCount = rules.filter((r) => r.enabled).length;
  const previewing = fetcher.state !== "idle" && fetcher.formData?.get("intent") === "preview";

  return (
    <s-page heading={t("rules.title")}>
      <s-button
        slot="primary-action"
        variant="primary"
        onClick={() => submit("preview")}
        {...(previewing ? { loading: true } : {})}
        {...(!enabledCount || activeRunId ? { disabled: true } : {})}
      >
        {t("rules.preview")}
      </s-button>
      <s-button slot="secondary-actions" href="/app/rules/new">
        {t("rules.add")}
      </s-button>

      {activeRunId && (
        <s-banner tone="info" heading={t("rules.jobRunning")}>
          <s-link href={`/app/runs/${activeRunId}`}>{t("rules.openJob")}</s-link>
        </s-banner>
      )}

      <s-section heading={t("rules.listHeading")}>
        <s-paragraph>{t("rules.intro")}</s-paragraph>
        {rules.length === 0 ? (
          <s-stack gap="base" alignItems="center" padding="large">
            <s-heading>{t("rules.emptyTitle")}</s-heading>
            <s-paragraph>{t("rules.emptyText")}</s-paragraph>
            <s-button variant="primary" href="/app/rules/new">
              {t("rules.add")}
            </s-button>
          </s-stack>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header>#</s-table-header>
              <s-table-header listSlot="primary">{t("rules.colScope")}</s-table-header>
              <s-table-header>{t("rules.colCost")}</s-table-header>
              <s-table-header>{t("rules.colFormula")}</s-table-header>
              <s-table-header>{t("rules.colRounding")}</s-table-header>
              <s-table-header>{t("rules.colExample")}</s-table-header>
              <s-table-header>{t("rules.colStatus")}</s-table-header>
              <s-table-header>{t("rules.colActions")}</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {rules.map((r, i) => (
                <s-table-row key={r.id}>
                  <s-table-cell>{i + 1}</s-table-cell>
                  <s-table-cell>
                    <s-link href={`/app/rules/${r.id}`}>{r.name || describeScope(r, locale)}</s-link>
                    {r.name && (
                      <s-text color="subdued"> · {describeScope(r, locale)}</s-text>
                    )}
                  </s-table-cell>
                  <s-table-cell>{describeRange(r, locale, currencyCode)}</s-table-cell>
                  <s-table-cell>
                    +{r.markupPercent}%{r.addAmount ? ` + ${r.addAmount}` : ""}
                  </s-table-cell>
                  <s-table-cell>{describeRounding(r.rounding, locale)}</s-table-cell>
                  <s-table-cell>{example(r, locale, currencyCode)}</s-table-cell>
                  <s-table-cell>
                    <s-badge tone={r.enabled ? "success" : "neutral"}>
                      {r.enabled ? t("rules.on") : t("rules.off")}
                    </s-badge>
                  </s-table-cell>
                  <s-table-cell>
                    <s-button-group>
                      <s-button
                        variant="tertiary"
                        icon="arrow-up"
                        accessibilityLabel={t("rules.moveUp")}
                        onClick={() => submit("up", r.id)}
                        {...(i === 0 ? { disabled: true } : {})}
                      />
                      <s-button
                        variant="tertiary"
                        icon="arrow-down"
                        accessibilityLabel={t("rules.moveDown")}
                        onClick={() => submit("down", r.id)}
                        {...(i === rules.length - 1 ? { disabled: true } : {})}
                      />
                      <s-button variant="tertiary" onClick={() => submit("toggle", r.id)}>
                        {r.enabled ? t("rules.disable") : t("rules.enable")}
                      </s-button>
                      {confirmDelete === r.id ? (
                        <s-button
                          variant="primary"
                          tone="critical"
                          onClick={() => {
                            setConfirmDelete(null);
                            submit("delete", r.id);
                          }}
                        >
                          {t("rules.confirmDelete")}
                        </s-button>
                      ) : (
                        <s-button
                          variant="tertiary"
                          tone="critical"
                          icon="delete"
                          accessibilityLabel={t("rules.delete")}
                          onClick={() => setConfirmDelete(r.id)}
                        />
                      )}
                    </s-button-group>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section slot="aside" heading={t("rules.howTitle")}>
        <s-unordered-list>
          <s-list-item>{t("rules.how1")}</s-list-item>
          <s-list-item>{t("rules.how2")}</s-list-item>
          <s-list-item>{t("rules.how3", { tag: excludeTag || "—" })}</s-list-item>
          <s-list-item>{t("rules.how4")}</s-list-item>
        </s-unordered-list>
      </s-section>

      <s-section slot="aside" heading={t("rules.autoTitle")}>
        <s-paragraph>
          <s-badge tone={autoRecalc ? "success" : "neutral"}>
            {autoRecalc ? t("rules.on") : t("rules.off")}
          </s-badge>{" "}
          {autoRecalc ? t("rules.autoOn") : t("rules.autoOff")}
        </s-paragraph>
        <s-link href="/app/settings">{t("nav.settings")}</s-link>
      </s-section>

      {lastRun && (
        <s-section slot="aside" heading={t("rules.lastRun")}>
          <s-paragraph>
            {new Date(lastRun.createdAt).toLocaleString(locale)} · {t(`status.${lastRun.status}`)}
          </s-paragraph>
          <s-link href={`/app/runs/${lastRun.id}`}>{t("rules.openJob")}</s-link>
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
