import { useEffect, useRef, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getSettings } from "../services/store.server";
import { sendTest, type ChannelConfig, type DeliveryResult } from "../services/notify.server";
import { emailConfigured, findTelegramChats, type TelegramChat } from "../services/channels.server";
import { collectFields } from "../lib/forms";
import { isEmail, isSlackWebhook, isTelegramToken, parseList, parseTelegramChat } from "../lib/recipients";
import { normalizeLocale, translate, useAppContext, useT } from "../lib/i18n";

const HOURS = Array.from({ length: 24 }, (_, h) => h);

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const settings = await getSettings(session.shop);
  return { settings, emailReady: emailConfigured() };
};

function channelConfig(f: Record<string, string>): ChannelConfig {
  return {
    emailEnabled: f.emailEnabled === "on",
    emails: parseList(f.emails).join("\n"),
    slackEnabled: f.slackEnabled === "on",
    slackWebhooks: parseList(f.slackWebhooks).join("\n"),
    telegramEnabled: f.telegramEnabled === "on",
    telegramToken: (f.telegramToken ?? "").trim(),
    telegramChats: parseList(f.telegramChats).join("\n"),
  };
}

/** Invalid entries, as translation keys with the offending value. */
function validate(cfg: ChannelConfig): { key: string; value: string }[] {
  const bad: { key: string; value: string }[] = [];
  if (cfg.emailEnabled) parseList(cfg.emails).filter((e) => !isEmail(e)).forEach((value) => bad.push({ key: "notifications.errEmail", value }));
  if (cfg.slackEnabled)
    parseList(cfg.slackWebhooks).filter((u) => !isSlackWebhook(u)).forEach((value) => bad.push({ key: "notifications.errSlack", value }));
  if (cfg.telegramEnabled) {
    if (!isTelegramToken(cfg.telegramToken)) bad.push({ key: "notifications.errToken", value: "" });
    parseList(cfg.telegramChats).filter((c) => !parseTelegramChat(c)).forEach((value) => bad.push({ key: "notifications.errChat", value }));
  }
  return bad;
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const f = Object.fromEntries(await request.formData()) as Record<string, string>;
  const cfg = channelConfig(f);
  const settings = await getSettings(shop);
  const locale = normalizeLocale(settings.locale);

  if (f.intent === "findChats") {
    if (!isTelegramToken(cfg.telegramToken)) return { errors: [{ key: "notifications.errToken", value: "" }] };
    try {
      return { chats: await findTelegramChats(cfg.telegramToken) };
    } catch (err) {
      return { errors: [{ key: "notifications.errFind", value: String((err as Error)?.message ?? err) }] };
    }
  }

  const errors = validate(cfg);
  if (errors.length) return { errors };

  if (f.intent === "test") {
    // Uses the values on screen, before saving.
    const text = translate(locale, "notifications.testText", { shop: settings.shopName || shop });
    return { results: await sendTest(cfg, text) };
  }

  const hour = (raw: string | undefined, fallback: number) => {
    const n = Math.floor(Number(raw));
    return Number.isFinite(n) && n >= 0 && n < 24 ? n : fallback;
  };
  await db.shopSettings.update({
    where: { shop },
    data: {
      ...cfg,
      notifyLow: f.notifyLow === "on",
      notifyOut: f.notifyOut === "on",
      notifyBack: f.notifyBack === "on",
      digestEnabled: f.digestEnabled === "on",
      digestHour: hour(f.digestHour, settings.digestHour),
      quietEnabled: f.quietEnabled === "on",
      quietStart: hour(f.quietStart, settings.quietStart),
      quietEnd: hour(f.quietEnd, settings.quietEnd),
      // New settings deserve a fresh attempt.
      retryAt: null,
    },
  });
  return { saved: true };
};

type ActionData = {
  saved?: boolean;
  results?: DeliveryResult[];
  chats?: TelegramChat[];
  errors?: { key: string; value: string }[];
} | null;

export default function NotificationsPage() {
  const { settings, emailReady } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<ActionData>();
  const shopify = useAppBridge();
  const t = useT();
  const { locale } = useAppContext();
  const formRef = useRef<HTMLDivElement>(null);
  const [chatsText, setChatsText] = useState(settings.telegramChats);
  const data = fetcher.data as ActionData;
  const chats: TelegramChat[] | null = data?.chats ?? null;
  const results: DeliveryResult[] | null = data?.results ?? null;
  useEffect(() => {
    if (!data) return;
    if (data.saved) shopify.toast.show(t("notifications.saved"));
    if (data.errors?.length)
      shopify.toast.show(data.errors.map((e) => t(e.key, { value: e.value })).join(" "), { isError: true });
  }, [data, shopify]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = (intent: string) => {
    const fields = collectFields(formRef.current);
    if (intent === "save" || intent === "test") setChatsText(fields.telegramChats ?? chatsText);
    fetcher.submit({ ...fields, intent }, { method: "POST" });
  };

  const addChat = (id: string) => {
    const current = parseList(collectFields(formRef.current).telegramChats ?? chatsText);
    if (!current.includes(id)) setChatsText([...current, id].join("\n"));
  };

  const hourOptions = HOURS.map((h) => (
    <s-option key={h} value={String(h)}>
      {new Date(Date.UTC(2020, 0, 1, h)).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" })}
    </s-option>
  ));

  return (
    <s-page heading={t("notifications.title")}>
      <s-button
        slot="primary-action"
        variant="primary"
        onClick={() => submit("save")}
        {...(fetcher.state !== "idle" ? { loading: true } : {})}
      >
        {t("notifications.save")}
      </s-button>
      <s-button slot="secondary-actions" onClick={() => submit("test")}>
        {t("notifications.sendTest")}
      </s-button>

      {settings.lastError && (
        <s-banner tone="critical" heading={t("report.errorHeading")}>
          {settings.lastError}
          {settings.lastErrorAt ? ` (${new Date(settings.lastErrorAt).toLocaleString(locale)})` : ""}
        </s-banner>
      )}
      {results && (
        <s-banner tone={results.length && results.every((r) => r.ok) ? "success" : "warning"} heading={t("notifications.testResults")}>
          {results.length === 0 ? (
            t("report.noRecipients")
          ) : (
            <s-unordered-list>
              {results.map((r) => (
                <s-list-item key={r.id}>
                  {r.ok ? "✅" : "❌"} {r.label}
                  {r.error ? `: ${r.error}` : ""}
                </s-list-item>
              ))}
            </s-unordered-list>
          )}
        </s-banner>
      )}

      <div ref={formRef}>
        <s-section heading={t("notifications.whenHeading")}>
          <s-stack gap="base">
            <s-checkbox name="notifyLow" label={t("notifications.notifyLow")} checked={settings.notifyLow} />
            <s-checkbox name="notifyOut" label={t("notifications.notifyOut")} checked={settings.notifyOut} />
            <s-checkbox name="notifyBack" label={t("notifications.notifyBack")} checked={settings.notifyBack} />
            <s-checkbox
              name="digestEnabled"
              label={t("notifications.digest")}
              details={t("notifications.digestHelp", { tz: settings.timezone })}
              checked={settings.digestEnabled}
            />
            <s-select name="digestHour" label={t("notifications.digestHour")} value={String(settings.digestHour)}>
              {hourOptions}
            </s-select>
            <s-checkbox
              name="quietEnabled"
              label={t("notifications.quiet")}
              details={t("notifications.quietHelp")}
              checked={settings.quietEnabled}
            />
            <s-stack direction="inline" gap="base">
              <s-select name="quietStart" label={t("notifications.quietStart")} value={String(settings.quietStart)}>
                {hourOptions}
              </s-select>
              <s-select name="quietEnd" label={t("notifications.quietEnd")} value={String(settings.quietEnd)}>
                {hourOptions}
              </s-select>
            </s-stack>
          </s-stack>
        </s-section>

        <s-section heading={t("notifications.emailHeading")}>
          <s-stack gap="base">
            {!emailReady && <s-banner tone="warning">{t("notifications.emailNotConfigured")}</s-banner>}
            <s-checkbox name="emailEnabled" label={t("notifications.emailEnabled")} checked={settings.emailEnabled} />
            <s-text-area
              name="emails"
              label={t("notifications.emails")}
              details={t("notifications.emailsHelp")}
              rows={3}
              value={settings.emails}
            />
          </s-stack>
        </s-section>

        <s-section heading={t("notifications.slackHeading")}>
          <s-stack gap="base">
            <s-checkbox name="slackEnabled" label={t("notifications.slackEnabled")} checked={settings.slackEnabled} />
            <s-text-area
              name="slackWebhooks"
              label={t("notifications.slackWebhooks")}
              details={t("notifications.slackHelp")}
              rows={2}
              value={settings.slackWebhooks}
            />
          </s-stack>
        </s-section>

        <s-section heading={t("notifications.telegramHeading")}>
          <s-stack gap="base">
            <s-checkbox name="telegramEnabled" label={t("notifications.telegramEnabled")} checked={settings.telegramEnabled} />
            <s-ordered-list>
              <s-list-item>{t("notifications.tgStep1")}</s-list-item>
              <s-list-item>{t("notifications.tgStep2")}</s-list-item>
              <s-list-item>{t("notifications.tgStep3")}</s-list-item>
              <s-list-item>{t("notifications.tgStep4")}</s-list-item>
            </s-ordered-list>
            <s-password-field name="telegramToken" label={t("notifications.telegramToken")} value={settings.telegramToken} />
            <s-text-area
              key={chatsText}
              name="telegramChats"
              label={t("notifications.telegramChats")}
              details={t("notifications.telegramChatsHelp")}
              rows={3}
              value={chatsText}
            />
            <s-stack direction="inline" gap="base">
              <s-button onClick={() => submit("findChats")}>{t("notifications.findChats")}</s-button>
            </s-stack>
            {chats &&
              (chats.length === 0 ? (
                <s-text color="subdued">{t("notifications.noChats")}</s-text>
              ) : (
                <s-table>
                  <s-table-header-row>
                    <s-table-header listSlot="primary">{t("notifications.chat")}</s-table-header>
                    <s-table-header>{t("notifications.chatType")}</s-table-header>
                    <s-table-header>ID</s-table-header>
                    <s-table-header />
                  </s-table-header-row>
                  <s-table-body>
                    {chats.flatMap((c) => [
                      <s-table-row key={c.id}>
                        <s-table-cell>{c.title}</s-table-cell>
                        <s-table-cell>{c.type}</s-table-cell>
                        <s-table-cell>{c.id}</s-table-cell>
                        <s-table-cell>
                          <s-button variant="tertiary" onClick={() => addChat(c.id)}>
                            {t("notifications.useChat")}
                          </s-button>
                        </s-table-cell>
                      </s-table-row>,
                      ...c.topics.map((topic) => (
                        <s-table-row key={`${c.id}:${topic.id}`}>
                          <s-table-cell>
                            {c.title} → {topic.name}
                          </s-table-cell>
                          <s-table-cell>{t("notifications.topic")}</s-table-cell>
                          <s-table-cell>{`${c.id}:${topic.id}`}</s-table-cell>
                          <s-table-cell>
                            <s-button variant="tertiary" onClick={() => addChat(`${c.id}:${topic.id}`)}>
                              {t("notifications.useChat")}
                            </s-button>
                          </s-table-cell>
                        </s-table-row>
                      )),
                    ])}
                  </s-table-body>
                </s-table>
              ))}
          </s-stack>
        </s-section>
      </div>

      <s-section slot="aside" heading={t("notifications.howTitle")}>
        <s-unordered-list>
          <s-list-item>{t("notifications.how1")}</s-list-item>
          <s-list-item>{t("notifications.how2")}</s-list-item>
          <s-list-item>{t("notifications.how3")}</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
