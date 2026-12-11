import { useEffect, useRef, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useNavigate } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import type { AdminGraphql } from "../services/admin-api.server";
import { getCoupon } from "../services/store.server";
import {
  backfill,
  deleteCoupon,
  disableCoupon,
  ensureValidation,
  restoreNative,
  switchToOwn,
  syncCoupon,
} from "../services/coupons.server";
import { collectFields } from "../lib/forms";
import { clampPercent, parseCategories, parseTags, type Category } from "../lib/usage";
import { useAppContext, useT } from "../lib/i18n";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const coupon = await getCoupon(session.shop, params.id ?? "");
  if (!coupon) throw new Response("Not found", { status: 404 });
  const [usages, activeCount, refusals] = await Promise.all([
    db.couponUsage.findMany({ where: { couponId: coupon.id }, orderBy: { orderedAt: "desc" }, take: 100 }),
    db.couponUsage.count({ where: { couponId: coupon.id, active: true } }),
    db.refusal.count({ where: { couponId: coupon.id } }),
  ]);
  return {
    coupon: { ...coupon, tags: parseTags(coupon.audienceTags), categoryList: parseCategories(coupon.categories) },
    usages,
    activeCount,
    refusals,
  };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const gql = admin as unknown as AdminGraphql;
  const coupon = await getCoupon(shop, params.id ?? "");
  if (!coupon) return { error: "not_found" };
  const f = Object.fromEntries(await request.formData()) as Record<string, string>;

  try {
    switch (f.intent) {
      case "backfill":
        await backfill(gql, coupon);
        await syncCoupon(gql, coupon.id);
        return { backfilled: true };
      case "restore":
        await restoreNative(gql, coupon);
        return { restored: true };
      case "disable":
        await disableCoupon(gql, coupon);
        return { disabled: true };
      case "delete":
        await deleteCoupon(gql, coupon);
        return { deleted: true };
      case "save": {
        const limit = Math.max(0, Math.floor(Number(f.usageLimit)));
        const tags = (f.audienceTags ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const categories: Category[] = (() => {
          try {
            return parseCategories(f.categories ?? "[]");
          } catch {
            return [];
          }
        })();
        const mode = f.mode === "own" ? "own" : "limit";
        const updated = await db.managedCoupon.update({
          where: { id: coupon.id },
          data: {
            usageLimit: Number.isFinite(limit) ? limit : 1,
            audienceMode: ["all", "only", "except"].includes(f.audienceMode) ? f.audienceMode : "all",
            audienceTags: JSON.stringify([...new Set(tags)]),
            orderPercent: String(clampPercent(f.orderPercent)),
            categories: JSON.stringify(categories),
            excludeOnSale: f.excludeOnSale === "on",
          },
        });
        if (mode === "own" && updated.mode !== "own") await switchToOwn(gql, updated);
        if (mode === "limit" && (updated.mode === "own" || updated.original)) await restoreNative(gql, updated);
        await syncCoupon(gql, coupon.id);
        await ensureValidation(gql, shop);
        return { saved: true };
      }
    }
  } catch (err) {
    console.error("[promo-limits] coupon action failed", err);
    return { error: (err as Error).message };
  }
  return { error: "unknown_intent" };
};

export default function CouponPage() {
  const { coupon, usages, activeCount, refusals } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const navigate = useNavigate();
  const shopify = useAppBridge();
  const t = useT();
  const { locale } = useAppContext();
  const formRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState(coupon.mode);
  const [audienceMode, setAudienceMode] = useState(coupon.audienceMode);
  const [categories, setCategories] = useState<Category[]>(coupon.categoryList);
  const [confirm, setConfirm] = useState<"disable" | "delete" | null>(null);

  const data = fetcher.data as Record<string, unknown> | undefined;
  useEffect(() => {
    if (!data) return;
    if (data.saved) shopify.toast.show(t("coupon.saved"));
    if (data.backfilled) shopify.toast.show(t("coupon.backfilled"));
    if (data.restored) shopify.toast.show(t("coupon.restored"));
    if (data.disabled || data.deleted) navigate("/app");
    if (data.error) shopify.toast.show(t("errors.withMessage", { error: String(data.error) }), { isError: true });
  }, [data, shopify, navigate]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = fetcher.state !== "idle";
  const busyIntent = busy ? String(fetcher.formData?.get("intent") ?? "") : "";
  const submit = (intent: string, extra: Record<string, string> = {}) =>
    fetcher.submit({ intent, ...extra }, { method: "POST" });
  const save = () =>
    submit("save", { ...collectFields(formRef.current), mode, audienceMode, categories: JSON.stringify(categories) });

  const pickCollections = async () => {
    const picked = await shopify.resourcePicker({
      type: "collection",
      multiple: true,
      selectionIds: categories.map((c) => ({ id: c.id })),
    });
    if (!picked) return;
    const prev = new Map(categories.map((c) => [c.id, c]));
    setCategories(
      (picked as unknown as { id: string; title: string }[]).map((p) => prev.get(p.id) ?? { id: p.id, title: p.title, percent: 0 }),
    );
  };

  const setPercent = (id: string, value: string) =>
    setCategories((list) => list.map((c) => (c.id === id ? { ...c, percent: clampPercent(value) } : c)));
  const move = (i: number, d: -1 | 1) =>
    setCategories((list) => {
      const j = i + d;
      if (j < 0 || j >= list.length) return list;
      const next = [...list];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  if (!coupon.enabled) {
    return (
      <s-page heading={coupon.code}>
        <s-section>
          <s-stack gap="base">
            <s-paragraph>{coupon.original ? t("coupon.pausedLeft") : t("coupon.disabledText")}</s-paragraph>
            {coupon.original && (
              <s-button variant="primary" onClick={() => submit("restore")} {...(busyIntent === "restore" ? { loading: true } : {})}>
                {t("coupon.restore")}
              </s-button>
            )}
          </s-stack>
        </s-section>
      </s-page>
    );
  }

  return (
    <s-page heading={coupon.code}>
      <s-button slot="primary-action" variant="primary" onClick={save} {...(busyIntent === "save" ? { loading: true } : {})}>
        {t("coupon.save")}
      </s-button>
      <s-button slot="secondary-actions" onClick={() => submit("backfill")} {...(busyIntent === "backfill" ? { loading: true } : {})}>
        {t("coupon.backfill")}
      </s-button>

      {coupon.syncError === "truncated" && <s-banner tone="warning">{t("coupon.truncated")}</s-banner>}
      {coupon.syncError && coupon.syncError !== "truncated" && (
        <s-banner tone="critical" heading={t("coupon.syncFailed")}>
          {coupon.syncError}
        </s-banner>
      )}

      <div ref={formRef}>
        <s-section heading={t("coupon.limitHeading")}>
          <s-stack gap="base">
            <s-number-field
              name="usageLimit"
              label={t("coupon.usageLimit")}
              details={t("coupon.usageLimitHelp")}
              min={0}
              step={1}
              value={String(coupon.usageLimit)}
            />
            <s-paragraph>
              <s-text color="subdued">{t("coupon.identityHelp")}</s-text>
            </s-paragraph>
          </s-stack>
        </s-section>

        <s-section heading={t("coupon.audienceHeading")}>
          <s-stack gap="base">
            <s-select
              label={t("coupon.audience")}
              value={audienceMode}
              onChange={(e) => setAudienceMode(e.currentTarget.value)}
            >
              {(["all", "only", "except"] as const).map((m) => (
                <s-option key={m} value={m}>
                  {t(`audience.${m}`)}
                </s-option>
              ))}
            </s-select>
            {audienceMode !== "all" && (
              <s-text-field
                name="audienceTags"
                label={t("coupon.tags")}
                details={t("coupon.tagsHelp")}
                value={coupon.tags.join(", ")}
              />
            )}
          </s-stack>
        </s-section>

        <s-section heading={t("coupon.discountHeading")}>
          <s-stack gap="base">
            <s-select
              label={t("coupon.mode")}
              value={mode}
              onChange={(e) => setMode(e.currentTarget.value)}
            >
              <s-option value="limit">{t("mode.limit")}</s-option>
              <s-option value="own">{t("mode.own")}</s-option>
            </s-select>
            <s-paragraph>
              <s-text color="subdued">{mode === "own" ? t("coupon.ownHelp") : t("coupon.limitHelp")}</s-text>
            </s-paragraph>
            {mode === "own" && (
              <s-stack gap="base">
                <s-number-field
                  name="orderPercent"
                  label={t("coupon.orderPercent")}
                  details={t("coupon.orderPercentHelp")}
                  min={0}
                  max={100}
                  step={0.01}
                  suffix="%"
                  value={coupon.orderPercent}
                />
                <s-checkbox
                  name="excludeOnSale"
                  label={t("coupon.excludeOnSale")}
                  details={t("coupon.excludeOnSaleHelp")}
                  checked={coupon.excludeOnSale}
                />
                <s-heading>{t("coupon.categories")}</s-heading>
                <s-paragraph>
                  <s-text color="subdued">{t("coupon.categoriesHelp")}</s-text>
                </s-paragraph>
                {categories.length > 0 && (
                  <s-table>
                    <s-table-header-row>
                      <s-table-header listSlot="primary">{t("coupon.collection")}</s-table-header>
                      <s-table-header>{t("coupon.percent")}</s-table-header>
                      <s-table-header>{t("coupons.colActions")}</s-table-header>
                    </s-table-header-row>
                    <s-table-body>
                      {categories.map((c, i) => (
                        <s-table-row key={c.id}>
                          <s-table-cell>{c.title}</s-table-cell>
                          <s-table-cell>
                            <s-number-field
                              label={t("coupon.percent")}
                              labelAccessibilityVisibility="exclusive"
                              min={0}
                              max={100}
                              step={0.01}
                              suffix="%"
                              value={String(c.percent)}
                              onChange={(e) => setPercent(c.id, e.currentTarget.value)}
                            />
                          </s-table-cell>
                          <s-table-cell>
                            <s-button-group>
                              <s-button variant="tertiary" icon="arrow-up" accessibilityLabel={t("coupon.up")} onClick={() => move(i, -1)} />
                              <s-button variant="tertiary" icon="arrow-down" accessibilityLabel={t("coupon.down")} onClick={() => move(i, 1)} />
                              <s-button
                                variant="tertiary"
                                tone="critical"
                                icon="delete"
                                accessibilityLabel={t("coupon.remove")}
                                onClick={() => setCategories((l) => l.filter((x) => x.id !== c.id))}
                              />
                            </s-button-group>
                          </s-table-cell>
                        </s-table-row>
                      ))}
                    </s-table-body>
                  </s-table>
                )}
                <s-button onClick={pickCollections}>{t("coupon.pickCollections")}</s-button>
              </s-stack>
            )}
          </s-stack>
        </s-section>
      </div>

      <s-section heading={t("coupon.usageHeading", { n: activeCount })}>
        {usages.length === 0 ? (
          <s-paragraph>
            <s-text color="subdued">{t("coupon.noUsage")}</s-text>
          </s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">{t("coupon.order")}</s-table-header>
              <s-table-header>{t("coupon.date")}</s-table-header>
              <s-table-header>{t("coupon.email")}</s-table-header>
              <s-table-header>{t("coupon.phone")}</s-table-header>
              <s-table-header>{t("coupons.colStatus")}</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {usages.map((u) => (
                <s-table-row key={u.id}>
                  <s-table-cell>
                    <s-link href={`shopify://admin/orders/${u.orderId.split("/").pop()}`} target="_top">
                      {u.orderName || u.orderId.split("/").pop()}
                    </s-link>
                  </s-table-cell>
                  <s-table-cell>{new Date(u.orderedAt).toLocaleString(locale)}</s-table-cell>
                  <s-table-cell>{u.email ?? "—"}</s-table-cell>
                  <s-table-cell>{u.phone ? `+${u.phone}` : "—"}</s-table-cell>
                  <s-table-cell>
                    <s-badge tone={u.active ? "success" : "neutral"}>
                      {u.active ? t("coupon.counts") : t("coupon.notCounted")}
                    </s-badge>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section slot="aside" heading={t("coupon.statusHeading")}>
        <s-stack gap="small-200">
          <s-text>{coupon.title}</s-text>
          <s-text color="subdued">{t("coupon.blocked", { n: coupon.blockedCount })}</s-text>
          {coupon.backfilledAt && (
            <s-text color="subdued">
              {t("coupon.backfilledAt", {
                date: new Date(coupon.backfilledAt).toLocaleString(locale),
                n: coupon.backfillCount,
              })}
            </s-text>
          )}
          <s-link href={`/app/refusals?coupon=${coupon.id}`}>{t("coupon.refusals", { n: refusals })}</s-link>
          <s-link href={`shopify://admin/discounts/${(coupon.appDiscountId ?? coupon.nativeId).split("/").pop()}`} target="_top">
            {t("coupon.openDiscount")}
          </s-link>
        </s-stack>
      </s-section>

      <s-section slot="aside" heading={t("coupon.turnOffHeading")}>
        <s-stack gap="base">
          <s-paragraph>{t("coupon.turnOffText")}</s-paragraph>
          {confirm === "disable" ? (
            <s-button tone="critical" variant="primary" onClick={() => submit("disable")} {...(busyIntent === "disable" ? { loading: true } : {})}>
              {t("coupon.confirm")}
            </s-button>
          ) : (
            <s-button tone="critical" onClick={() => setConfirm("disable")}>
              {t("coupon.disable")}
            </s-button>
          )}
          {confirm === "delete" ? (
            <s-button tone="critical" variant="primary" onClick={() => submit("delete")} {...(busyIntent === "delete" ? { loading: true } : {})}>
              {t("coupon.confirm")}
            </s-button>
          ) : (
            <s-button tone="critical" variant="tertiary" onClick={() => setConfirm("delete")}>
              {t("coupon.delete")}
            </s-button>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
