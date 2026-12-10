import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LinksFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getShopConfig, parseConfig } from "../services/store.server";
import { syncToShopify } from "../services/sync.server";
import type { AdminGraphql } from "../services/admin-api.server";
import { collectFields } from "../lib/forms";
import { normalizeLocale, useAppContext, useT } from "../lib/i18n";
import {
  configFromForm,
  configWarnings,
  defaultLabels,
  MAX_TIERS,
  REWARD_TYPES,
  storefrontConfig,
  type RewardType,
  type Tier,
} from "../lib/config";
import { sampleCart, widget } from "../lib/widget";
import widgetCss from "../../extensions/cart-goals-theme/assets/cart-goals.css?url";

export const links: LinksFunction = () => [{ rel: "stylesheet", href: widgetCss }];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const row = await getShopConfig(session.shop);
  return {
    config: parseConfig(row),
    discountId: row.discountId,
    syncedAt: row.syncedAt?.toISOString() ?? null,
    syncError: row.syncError,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const row = await getShopConfig(shop);
  const fields = Object.fromEntries(await request.formData()) as Record<string, string>;
  const config = configFromForm(fields, normalizeLocale(row.locale));

  await db.shopConfig.update({ where: { shop }, data: { configJson: JSON.stringify(config) } });
  try {
    const res = await syncToShopify(admin as unknown as AdminGraphql, config, row.discountId);
    await db.shopConfig.update({
      where: { shop },
      data: { discountId: res.discountId, currencyCode: res.currencyCode, syncedAt: new Date(), syncError: null },
    });
    return { saved: true };
  } catch (err) {
    const message = (err as Error).message || String(err);
    console.error("[cart-goals] sync failed", err);
    await db.shopConfig.update({ where: { shop }, data: { syncError: message } });
    return { saved: true, syncError: message };
  }
};

type Gift = { id: string; title: string };

export default function GoalsPage() {
  const { config, discountId, syncedAt, syncError } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const t = useT();
  const { locale, currencyCode, shop } = useAppContext();
  const formRef = useRef<HTMLDivElement>(null);

  // Which of the 3 goal slots are in use, and the gift chosen in each.
  const [slots, setSlots] = useState<boolean[]>(() =>
    Array.from({ length: MAX_TIERS }, (_, i) => i < Math.max(1, config.tiers.length)),
  );
  const [gifts, setGifts] = useState<Gift[]>(() =>
    Array.from({ length: MAX_TIERS }, (_, i) => ({
      id: config.tiers[i]?.giftVariantId ?? "",
      title: config.tiers[i]?.giftTitle ?? "",
    })),
  );
  // Raw form values: drive conditional fields and the live preview.
  const [fields, setFields] = useState<Record<string, string>>({});
  const [previewAmount, setPreviewAmount] = useState(() => Math.round((config.tiers[0]?.amount ?? 50) * 0.6));
  const [previewProduct, setPreviewProduct] = useState(false);

  const recollect = useCallback(() => setFields(collectFields(formRef.current)), []);

  // Keep the labels in step with the reward type, unless the merchant typed their own.
  const lastReward = useRef<Record<number, RewardType>>(
    Object.fromEntries(config.tiers.map((tier, i) => [i, tier.reward])),
  );
  function updateDefaultLabels(i: number, reward: RewardType) {
    const root = formRef.current;
    if (!root) return;
    const prev = lastReward.current[i] ?? "shipping";
    lastReward.current[i] = reward;
    const pct = Number((root.querySelector(`[name="tier${i}.percent"]`) as unknown as { value?: string })?.value) || 10;
    const before = defaultLabels(locale, prev, pct);
    const after = defaultLabels(locale, reward, pct);
    for (const key of ["goal", "reward"] as const) {
      const input = root.querySelector(`[name="tier${i}.${key}Label"]`) as unknown as { value: string } | null;
      if (input && (input.value === "" || input.value === before[key])) input.value = after[key];
    }
  }

  // Polaris fields fire input/change on the host element; listen in the capture phase.
  useEffect(() => {
    const el = formRef.current;
    if (!el) return;
    const onChange = (e: Event) => {
      const target = e.target as HTMLElement & { name?: string; value?: string };
      const name = target.getAttribute?.("name") ?? "";
      const m = name.match(/^tier(\d)\.reward$/);
      if (m) updateDefaultLabels(Number(m[1]), target.value as RewardType);
      recollect();
    };
    el.addEventListener("input", onChange, true);
    el.addEventListener("change", onChange, true);
    recollect();
    return () => {
      el.removeEventListener("input", onChange, true);
      el.removeEventListener("change", onChange, true);
    };
  }, [recollect]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(recollect, [slots, gifts, recollect]);

  const draft = useMemo(
    () => (Object.keys(fields).length ? configFromForm(fields, locale) : config),
    [fields, config, locale],
  );
  const warnings = configWarnings(draft);

  const data = fetcher.data as { saved?: boolean; syncError?: string } | undefined;
  useEffect(() => {
    if (data?.saved && !data.syncError) shopify.toast.show(t("goals.saved"));
    if (data?.syncError) shopify.toast.show(t("goals.syncFailed", { error: data.syncError }), { isError: true });
  }, [data, shopify]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => fetcher.submit(collectFields(formRef.current), { method: "POST" });

  async function pickGift(i: number) {
    const selected = (await shopify.resourcePicker({ type: "variant", action: "select", multiple: false })) as
      | Array<{ id: string; title?: string; displayName?: string; product?: { title?: string } }>
      | undefined;
    const v = selected?.[0];
    if (!v) return;
    const title = v.displayName || [v.product?.title, v.title].filter(Boolean).join(" — ");
    setGifts((g) => g.map((x, j) => (j === i ? { id: v.id, title } : x)));
  }

  const reward = (i: number): RewardType =>
    (fields[`tier${i}.reward`] as RewardType) || config.tiers[i]?.reward || "shipping";
  const cartPlacement = fields["placement.cart"] || config.placement.cart;

  const previewHtml = widget.render(storefrontConfig(draft), {
    cart: sampleCart(previewProduct ? 0 : previewAmount, currencyCode),
    rate: 1,
    currency: currencyCode,
    locale,
    context: previewProduct ? "product" : "cart",
  });
  const maxAmount = Math.max(10, ...draft.tiers.map((x) => x.amount)) * 1.2;

  const s = config.style;
  const pl = config.placement;

  return (
    <s-page heading={t("goals.title")}>
      <s-button
        slot="primary-action"
        variant="primary"
        onClick={save}
        {...(fetcher.state !== "idle" ? { loading: true } : {})}
      >
        {t("goals.save")}
      </s-button>

      {warnings.map((w) => (
        <s-banner key={w} tone={w === "shippingSetup" ? "info" : "warning"}>
          {t(`warnings.${w}`)}
          {w === "shippingSetup" && (
            <>
              {" "}
              <s-link href={`https://${shop}/admin/settings/shipping`} target="_blank">
                {t("warnings.shippingLink")}
              </s-link>
            </>
          )}
        </s-banner>
      ))}

      <div ref={formRef}>
        <s-section heading={t("goals.statusHeading")}>
          <s-stack gap="base">
            <s-checkbox name="enabled" label={t("goals.enabled")} checked={config.enabled} />
            <s-text color="subdued">
              {syncError
                ? t("goals.statusError", { error: syncError })
                : syncedAt
                  ? t("goals.statusOk", { date: new Date(syncedAt).toLocaleString(locale) })
                  : t("goals.statusNever")}
            </s-text>
            {syncedAt && (
              <s-text color="subdued">
                {discountId
                  ? t("goals.discountActive", { title: config.discount.title })
                  : t("goals.discountNone")}
              </s-text>
            )}
            <s-link href="/app/setup">{t("goals.setupLink")}</s-link>
          </s-stack>
        </s-section>

        <s-section heading={t("goals.tiersHeading")}>
          <s-stack gap="base">
            <s-paragraph>{t("goals.tiersIntro", { currency: currencyCode })}</s-paragraph>
            {slots.map((active, i) =>
              active ? (
                <TierFields
                  key={i}
                  index={i}
                  tier={config.tiers[i]}
                  reward={reward(i)}
                  gift={gifts[i]}
                  canRemove={slots.filter(Boolean).length > 1}
                  onPickGift={() => pickGift(i)}
                  onRemove={() => setSlots((sl) => sl.map((x, j) => (j === i ? false : x)))}
                />
              ) : null,
            )}
            {slots.some((x) => !x) && (
              <s-button
                onClick={() =>
                  setSlots((sl) => {
                    const next = [...sl];
                    next[next.indexOf(false)] = true;
                    return next;
                  })
                }
              >
                {t("goals.addTier")}
              </s-button>
            )}
          </s-stack>
        </s-section>

        <s-section heading={t("goals.discountHeading")}>
          <s-stack gap="base">
            <s-checkbox name="discount.enabled" label={t("goals.discountEnabled")} checked={config.discount.enabled} />
            <s-text-field name="discount.title" label={t("goals.discountTitle")} value={config.discount.title} />
            <s-checkbox name="discount.round" label={t("goals.round")} checked={config.discount.round} />
            <s-checkbox
              name="discount.combineOrder"
              label={t("goals.combineOrder")}
              details={t("goals.combineOrderHelp")}
              checked={config.discount.combineOrder}
            />
            <s-checkbox
              name="gift.autoAdd"
              label={t("goals.giftAuto")}
              details={t("goals.giftAutoHelp")}
              checked={config.gift.autoAdd}
            />
            <s-checkbox
              name="discount.applyShipping"
              label={t("goals.applyShipping")}
              details={t("goals.applyShippingHelp")}
              checked={config.discount.applyShipping}
            />
          </s-stack>
        </s-section>

        <s-section heading={t("goals.baseHeading")}>
          <s-stack gap="base">
            <s-select name="base" label={t("goals.base")} value={config.base} details={t("goals.baseHelp")}>
              <s-option value="original">{t("goals.baseOriginal")}</s-option>
              <s-option value="discounted">{t("goals.baseDiscounted")}</s-option>
            </s-select>
          </s-stack>
        </s-section>

        <s-section heading={t("goals.previewHeading")}>
          <s-stack gap="base">
            <div className="cart-goals">
              {/* eslint-disable-next-line react/no-danger -- rendered by the widget core, all text is escaped */}
              <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
            </div>
            <label style={{ display: "grid", gap: 4 }}>
              <span>
                {t("goals.previewCart")}: {widget.formatMoney(Math.round(previewAmount * 100), currencyCode, locale)}
              </span>
              <input
                type="range"
                min={0}
                max={Math.ceil(maxAmount)}
                step={1}
                value={previewAmount}
                disabled={previewProduct}
                onChange={(e) => setPreviewAmount(Number(e.target.value))}
              />
            </label>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={previewProduct} onChange={(e) => setPreviewProduct(e.target.checked)} />
              <span>{t("goals.previewProduct")}</span>
            </label>
          </s-stack>
        </s-section>

        <s-section heading={t("goals.textsHeading")}>
          <s-stack gap="base">
            <s-paragraph>{t("goals.textsHelp")}</s-paragraph>
            <s-text-area name="texts.none" label={t("goals.textNone")} value={config.texts.none} rows={2} />
            <s-text-area name="texts.partial" label={t("goals.textPartial")} value={config.texts.partial} rows={2} />
            <s-text-area name="texts.all" label={t("goals.textAll")} value={config.texts.all} rows={2} />
            <s-text-area name="texts.empty" label={t("goals.textEmpty")} value={config.texts.empty} rows={2} />
          </s-stack>
        </s-section>

        <s-section heading={t("goals.styleHeading")}>
          <s-stack gap="base">
            <s-text-field
              name="style.fontFamily"
              label={t("goals.fontFamily")}
              details={t("goals.fontFamilyHelp")}
              value={s.fontFamily}
            />
            <s-number-field name="style.fontSize" label={t("goals.fontSize")} value={String(s.fontSize)} min={10} max={32} />
            <s-select name="style.fontWeight" label={t("goals.fontWeight")} value={s.fontWeight}>
              {(["400", "500", "600", "700"] as const).map((w) => (
                <s-option key={w} value={w}>
                  {t(`goals.weight${w}`)}
                </s-option>
              ))}
            </s-select>
            <s-checkbox name="style.italic" label={t("goals.italic")} checked={s.italic} />
            <s-checkbox name="style.boldAmount" label={t("goals.boldAmount")} checked={s.boldAmount} />
            <s-select name="style.align" label={t("goals.align")} value={s.align}>
              <s-option value="left">{t("goals.alignLeft")}</s-option>
              <s-option value="center">{t("goals.alignCenter")}</s-option>
              <s-option value="right">{t("goals.alignRight")}</s-option>
            </s-select>
            <s-color-field name="style.textColor" label={t("goals.textColor")} value={s.textColor} />
            <s-color-field name="style.bgColor" label={t("goals.bgColor")} value={s.bgColor} />
            <s-color-field name="style.barColor" label={t("goals.barColor")} value={s.barColor} />
            <s-color-field name="style.trackColor" label={t("goals.trackColor")} value={s.trackColor} />
            <s-number-field name="style.radius" label={t("goals.radius")} value={String(s.radius)} min={0} max={40} />
            <s-checkbox name="style.showLabels" label={t("goals.showLabels")} checked={s.showLabels} />
          </s-stack>
        </s-section>

        <s-section heading={t("goals.placementHeading")}>
          <s-stack gap="base">
            <s-select name="placement.cart" label={t("goals.cartPlacement")} value={pl.cart}>
              <s-option value="top">{t("goals.cartTop")}</s-option>
              <s-option value="selector">{t("goals.cartSelector")}</s-option>
              <s-option value="block">{t("goals.cartBlock")}</s-option>
            </s-select>
            <div hidden={cartPlacement !== "selector"}>
              <s-text-field
                name="placement.cartSelector"
                label={t("goals.cartSelectorField")}
                details={t("goals.cartSelectorHelp")}
                value={pl.cartSelector}
              />
            </div>
            <s-checkbox name="placement.drawer" label={t("goals.drawer")} checked={pl.drawer} />
            <s-text-field
              name="placement.drawerSelector"
              label={t("goals.drawerSelector")}
              details={t("goals.drawerSelectorHelp")}
              value={pl.drawerSelector}
            />
            <s-select name="placement.product" label={t("goals.productPlacement")} value={pl.product}>
              <s-option value="auto">{t("goals.productAuto")}</s-option>
              <s-option value="block">{t("goals.productBlock")}</s-option>
            </s-select>
            <s-text-field
              name="placement.productSelector"
              label={t("goals.productSelector")}
              value={pl.productSelector}
            />
          </s-stack>
        </s-section>
      </div>
    </s-page>
  );
}

function TierFields(props: {
  index: number;
  tier: Tier | undefined;
  reward: RewardType;
  gift: Gift;
  canRemove: boolean;
  onPickGift: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const { currencyCode } = useAppContext();
  const { index: i, tier, reward, gift } = props;
  const p = `tier${i}`;
  return (
    <s-box padding="base" border="base" borderRadius="base">
      <s-stack gap="base">
        <s-stack direction="inline" gap="base" justifyContent="space-between" alignItems="center">
          <s-heading>{t("goals.tier", { n: i + 1 })}</s-heading>
          {props.canRemove && (
            <s-button variant="tertiary" tone="critical" onClick={props.onRemove}>
              {t("goals.removeTier")}
            </s-button>
          )}
        </s-stack>
        <s-number-field
          name={`${p}.amount`}
          label={t("goals.amount")}
          value={tier ? String(tier.amount) : ""}
          min={0}
          step={0.01}
          suffix={currencyCode}
        />
        <s-select name={`${p}.reward`} label={t("goals.rewardType")} value={tier?.reward ?? "shipping"}>
          {REWARD_TYPES.map((r) => (
            <s-option key={r} value={r}>
              {t(`reward.${r}`)}
            </s-option>
          ))}
        </s-select>
        <div hidden={reward !== "percent"}>
          <s-number-field
            name={`${p}.percent`}
            label={t("goals.percent")}
            value={String(tier?.percent || 10)}
            min={0}
            max={100}
            step={0.5}
            suffix="%"
          />
        </div>
        <div hidden={reward !== "gift"}>
          <input type="hidden" name={`${p}.giftVariantId`} value={gift.id} />
          <input type="hidden" name={`${p}.giftTitle`} value={gift.title} />
          <s-stack direction="inline" gap="base" alignItems="center">
            <s-text>{gift.id ? gift.title || gift.id : t("goals.giftNone")}</s-text>
            <s-button onClick={props.onPickGift}>{gift.id ? t("goals.giftChange") : t("goals.giftPick")}</s-button>
          </s-stack>
        </div>
        <s-text-field
          name={`${p}.goalLabel`}
          label={t("goals.goalLabel")}
          details={t("goals.goalLabelHelp")}
          value={tier?.goalLabel ?? ""}
        />
        <s-text-field
          name={`${p}.rewardLabel`}
          label={t("goals.rewardLabel")}
          details={t("goals.rewardLabelHelp")}
          value={tier?.rewardLabel ?? ""}
        />
      </s-stack>
    </s-box>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
