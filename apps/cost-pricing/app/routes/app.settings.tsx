import { useEffect, useRef } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getSettings } from "../services/store.server";
import { startAutoScan } from "../services/jobs.server";
import { collectFields } from "../lib/forms";
import { useAppContext, useT } from "../lib/i18n";

const MODES = ["keep", "keepPercent", "clear"] as const;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const [settings, snapshotCount] = await Promise.all([
    getSettings(session.shop),
    db.costSnapshot.count({ where: { shop: session.shop } }),
  ]);
  return { settings, snapshotCount };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const f = Object.fromEntries(await request.formData()) as Record<string, string>;

  if (f.intent === "scan") {
    startAutoScan(shop);
    return { scanStarted: true };
  }

  const before = await getSettings(shop);
  const autoRecalc = f.autoRecalc === "on";
  await db.shopSettings.update({
    where: { shop },
    data: {
      allowDecrease: f.allowDecrease === "on",
      compareAtMode: (MODES as readonly string[]).includes(f.compareAtMode) ? f.compareAtMode : "keep",
      excludeTag: (f.excludeTag ?? "").trim(),
      autoRecalc,
      // Turning auto mode on (again) starts from a fresh snapshot: the first scan only remembers costs.
      ...(autoRecalc && !before.autoRecalc ? { snapshotInitialized: false, lastScanAt: null } : {}),
    },
  });
  if (autoRecalc && !before.autoRecalc) {
    await db.costSnapshot.deleteMany({ where: { shop } });
    startAutoScan(shop);
  }
  return { saved: true };
};

export default function SettingsPage() {
  const { settings, snapshotCount } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const t = useT();
  const { locale } = useAppContext();
  const formRef = useRef<HTMLDivElement>(null);

  const data = fetcher.data as { saved?: boolean; scanStarted?: boolean } | undefined;
  useEffect(() => {
    if (data?.saved) shopify.toast.show(t("settings.saved"));
    if (data?.scanStarted) shopify.toast.show(t("settings.scanStarted"));
  }, [data, shopify]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => fetcher.submit(collectFields(formRef.current), { method: "POST" });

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
        <s-section heading={t("settings.pricesHeading")}>
          <s-stack gap="base">
            <s-checkbox
              name="allowDecrease"
              label={t("settings.allowDecrease")}
              details={t("settings.allowDecreaseHelp")}
              checked={settings.allowDecrease}
            />
            <s-select name="compareAtMode" label={t("settings.compareAt")} value={settings.compareAtMode}>
              {MODES.map((m) => (
                <s-option key={m} value={m}>
                  {t(`compareAt.${m}`)}
                </s-option>
              ))}
            </s-select>
            <s-text-field
              name="excludeTag"
              label={t("settings.excludeTag")}
              details={t("settings.excludeTagHelp")}
              value={settings.excludeTag}
            />
          </s-stack>
        </s-section>

        <s-section heading={t("settings.autoHeading")}>
          <s-stack gap="base">
            <s-checkbox
              name="autoRecalc"
              label={t("settings.autoRecalc")}
              details={t("settings.autoRecalcHelp")}
              checked={settings.autoRecalc}
            />
            {settings.autoRecalc && (
              <s-stack gap="small-200">
                <s-text color="subdued">
                  {settings.snapshotInitialized
                    ? t("settings.snapshotReady", { count: snapshotCount })
                    : t("settings.snapshotPending")}
                </s-text>
                {settings.lastScanAt && (
                  <s-text color="subdued">
                    {t("settings.lastScan", { date: new Date(settings.lastScanAt).toLocaleString(locale) })}
                  </s-text>
                )}
                <s-button onClick={() => fetcher.submit({ intent: "scan" }, { method: "POST" })}>
                  {t("settings.scanNow")}
                </s-button>
              </s-stack>
            )}
          </s-stack>
        </s-section>
      </div>

      <s-section slot="aside" heading={t("settings.howAutoTitle")}>
        <s-unordered-list>
          <s-list-item>{t("settings.howAuto1")}</s-list-item>
          <s-list-item>{t("settings.howAuto2")}</s-list-item>
          <s-list-item>{t("settings.howAuto3")}</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
