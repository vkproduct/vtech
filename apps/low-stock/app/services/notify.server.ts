/**
 * Alert outbox and daily digest.
 *
 * Each recipient (one email address, one Slack webhook, one Telegram chat) is tracked
 * separately, so a retry after a failure only goes to the recipients that missed it.
 * After any failure delivery pauses for 15 minutes; quiet hours hold events until they end.
 */
import db from "../db.server";
import { normalizeLocale } from "../lib/i18n";
import type { EventKind } from "../lib/stock";
import { renderAlerts, renderDigest, type AlertLine, type DigestLine, type Message } from "../lib/messages";
import { isEmail, isSlackWebhook, parseList, parseTelegramChat, replaceTelegramChat } from "../lib/recipients";
import { canSendNow, digestDue, localParts, RETRY_MS } from "../lib/schedule";
import * as channels from "./channels.server";
import { getSettings } from "./store.server";

/** Events not delivered within this time are dropped (the digest still lists the items). */
const EVENT_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export interface ChannelConfig {
  emailEnabled: boolean;
  emails: string;
  slackEnabled: boolean;
  slackWebhooks: string;
  telegramEnabled: boolean;
  telegramToken: string;
  telegramChats: string;
}

export interface Recipient {
  id: string;
  label: string;
  send: (msg: Message) => Promise<void>;
}

export interface DeliveryResult {
  id: string;
  label: string;
  ok: boolean;
  error?: string;
}

function maskUrl(url: string) {
  return url.length > 40 ? `${url.slice(0, 34)}…${url.slice(-4)}` : url;
}

export function recipients(cfg: ChannelConfig): Recipient[] {
  const out: Recipient[] = [];
  if (cfg.emailEnabled) {
    for (const to of parseList(cfg.emails).filter(isEmail))
      out.push({ id: `email:${to.toLowerCase()}`, label: to, send: (m) => channels.sendEmail(to, m) });
  }
  if (cfg.slackEnabled) {
    for (const url of parseList(cfg.slackWebhooks).filter(isSlackWebhook))
      out.push({ id: `slack:${url}`, label: `Slack ${maskUrl(url)}`, send: (m) => channels.sendSlack(url, m) });
  }
  if (cfg.telegramEnabled && cfg.telegramToken.trim()) {
    for (const chat of parseList(cfg.telegramChats).filter((c) => parseTelegramChat(c)))
      out.push({
        id: `tg:${chat}`,
        label: `Telegram ${chat}`,
        send: (m) => channels.sendTelegram(cfg.telegramToken.trim(), chat, m),
      });
  }
  return out;
}

/**
 * Sends one message to each recipient. A Telegram group upgraded to a supergroup gets its
 * new chat id saved (when `shop` is given) and the send is retried once.
 */
export async function deliver(
  shop: string | null,
  cfg: ChannelConfig,
  build: (r: Recipient) => Message | null,
  list: Recipient[] = recipients(cfg),
): Promise<DeliveryResult[]> {
  const results: DeliveryResult[] = [];
  for (const r of list) {
    const msg = build(r);
    if (!msg) continue;
    try {
      await r.send(msg);
      results.push({ id: r.id, label: r.label, ok: true });
    } catch (caught) {
      let err = caught;
      if (err instanceof channels.TelegramChatMigrated && r.id.startsWith("tg:")) {
        const oldChat = r.id.slice(3);
        const oldId = parseTelegramChat(oldChat)?.chatId ?? oldChat;
        cfg.telegramChats = replaceTelegramChat(cfg.telegramChats, oldId, err.newChatId);
        if (shop) await db.shopSettings.update({ where: { shop }, data: { telegramChats: cfg.telegramChats } });
        const newChat = oldChat.replace(oldId, err.newChatId);
        try {
          await channels.sendTelegram(cfg.telegramToken.trim(), newChat, msg);
          results.push({ id: `tg:${newChat}`, label: `Telegram ${newChat}`, ok: true });
          continue;
        } catch (err2) {
          err = err2;
        }
      }
      results.push({ id: r.id, label: r.label, ok: false, error: String((err as Error)?.message ?? err) });
    }
  }
  return results;
}

async function recordOutcome(shop: string, results: DeliveryResult[], now: Date) {
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    await db.shopSettings.update({
      where: { shop },
      data: {
        lastError: failed.map((f) => `${f.label}: ${f.error}`).join("\n").slice(0, 2000),
        lastErrorAt: now,
        retryAt: new Date(now.getTime() + RETRY_MS),
      },
    });
  } else if (results.length) {
    await db.shopSettings.update({ where: { shop }, data: { lastError: null, retryAt: null, lastSentAt: now } });
  }
}

const delivered = (s: string) => new Set(s.split(",").filter(Boolean));

/** Sends queued alerts, unless quiet hours or the retry pause say otherwise. */
export async function dispatchPending(shop: string, opts: { now?: Date; force?: boolean } = {}) {
  const now = opts.now ?? new Date();
  const settings = await getSettings(shop);
  if (!opts.force && !canSendNow(settings, now)) return { sent: 0, held: true };

  await db.alertEvent.updateMany({
    where: { shop, sentAt: null, createdAt: { lt: new Date(now.getTime() - EVENT_TTL_MS) } },
    data: { sentAt: now },
  });
  const events = await db.alertEvent.findMany({ where: { shop, sentAt: null }, orderBy: { createdAt: "asc" } });
  if (!events.length) return { sent: 0, held: false };

  const list = recipients(settings);
  const locale = normalizeLocale(settings.locale);
  const shopName = settings.shopName || shop;
  const results = await deliver(shop, settings, (r) => {
    const lines: AlertLine[] = events
      .filter((e) => !delivered(e.delivered).has(r.id))
      .map((e) => ({ ...e, kind: e.kind as EventKind }));
    return lines.length ? renderAlerts(locale, shopName, lines) : null;
  }, list);

  const okIds = results.filter((r) => r.ok).map((r) => r.id);
  const allIds = list.map((r) => r.id);
  const doneEvents: typeof events = [];
  for (const e of events) {
    const got = delivered(e.delivered);
    okIds.forEach((id) => got.add(id));
    const done = allIds.every((id) => got.has(id));
    await db.alertEvent.update({
      where: { id: e.id },
      data: { delivered: [...got].join(","), ...(done ? { sentAt: now } : {}) },
    });
    if (done) doneEvents.push(e);
  }
  // Mark the item states as notified once their alert is fully out.
  for (const e of doneEvents) {
    await db.stockState.updateMany({
      where: { shop, inventoryItemId: e.inventoryItemId, locationKey: e.locationKey },
      data: { notified: true },
    });
  }
  await recordOutcome(shop, results, now);
  return { sent: events.length, held: false, results };
}

export async function digestLines(shop: string): Promise<DigestLine[]> {
  const rows = await db.stockState.findMany({ where: { shop } });
  return rows.map((r) => ({
    title: r.title,
    sku: r.sku,
    supplier: r.supplier,
    level: r.level,
    reason: r.reason,
    qty: r.qty,
    daysLeft: r.daysLeft,
    reorderQty: r.reorderQty,
    unitCost: r.unitCost,
    locationName: r.locationName,
  }));
}

/** Daily digest; `force` sends it now (button), regardless of hour and quiet hours. */
export async function sendDigest(shop: string, opts: { now?: Date; force?: boolean } = {}) {
  const now = opts.now ?? new Date();
  const settings = await getSettings(shop);
  if (!opts.force && !digestDue(settings, now)) return { sent: false };
  const { day } = localParts(now, settings.timezone);
  const [doneDay, doneList] = settings.digestDelivered.split(":", 2);
  const already = !opts.force && doneDay === day ? delivered(doneList ?? "") : new Set<string>();

  const msg = renderDigest(
    normalizeLocale(settings.locale),
    settings.shopName || shop,
    day,
    await digestLines(shop),
    settings.currencyCode,
  );
  const list = recipients(settings);
  const results = await deliver(shop, settings, (r) => (already.has(r.id) ? null : msg), list);
  results.filter((r) => r.ok).forEach((r) => already.add(r.id));
  const complete = list.every((r) => already.has(r.id));
  await db.shopSettings.update({
    where: { shop },
    data: {
      digestDelivered: `${day}:${[...already].join(",")}`,
      ...(complete && !opts.force ? { lastDigestDate: day } : {}),
    },
  });
  await recordOutcome(shop, results, now);
  return { sent: true, results };
}

/** Test message to the given (possibly unsaved) channel settings; result per recipient. */
export async function sendTest(cfg: ChannelConfig, text: string): Promise<DeliveryResult[]> {
  const list = recipients(cfg);
  return deliver(null, cfg, () => ({ subject: text.split("\n")[0], text }), list);
}
