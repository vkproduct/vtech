/* eslint-disable @typescript-eslint/no-explicit-any -- third-party API JSON */
/**
 * Delivery channels. Every network call has a hard timeout so a slow or blocked
 * service (e.g. Telegram unreachable) never holds up anything else.
 */
import nodemailer, { type Transporter } from "nodemailer";
import type { Message } from "../lib/messages";
import { chunkText, parseTelegramChat } from "../lib/recipients";

const TIMEOUT_MS = 10_000;

export class TelegramChatMigrated extends Error {
  constructor(public newChatId: string) {
    super(`Chat was upgraded to a supergroup, new id ${newChatId}`);
  }
}

// ----------------------------------------------------------------------------- email

let transport: Transporter | null = null;

/** SMTP_URL (e.g. smtps://user:pass@smtp.sendgrid.net:465) and MAIL_FROM are set on the server. */
export function emailConfigured(): boolean {
  return !!process.env.SMTP_URL && !!process.env.MAIL_FROM;
}

export async function sendEmail(to: string, msg: Message): Promise<void> {
  if (!emailConfigured()) throw new Error("Email is not configured on the server (SMTP_URL, MAIL_FROM)");
  transport ??= nodemailer.createTransport(process.env.SMTP_URL!, {
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  } as any);
  await transport.sendMail({ from: process.env.MAIL_FROM, to, subject: msg.subject, text: msg.text });
}

// ----------------------------------------------------------------------------- Slack

export async function sendSlack(webhookUrl: string, msg: Message): Promise<void> {
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: msg.text }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Slack ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

// ----------------------------------------------------------------------------- Telegram

async function telegram(token: string, method: string, body: Record<string, unknown>): Promise<any> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json: any = await res.json().catch(() => ({}));
  if (json?.ok) return json.result;
  const migrated = json?.parameters?.migrate_to_chat_id;
  if (migrated) throw new TelegramChatMigrated(String(migrated));
  throw new Error(`Telegram ${res.status}: ${json?.description ?? res.statusText}`);
}

export async function sendTelegram(token: string, chat: string, msg: Message): Promise<void> {
  const target = parseTelegramChat(chat);
  if (!target) throw new Error(`Invalid Telegram chat id: ${chat}`);
  for (const part of chunkText(msg.text, 4000)) {
    await telegram(token, "sendMessage", {
      chat_id: target.chatId,
      text: part,
      disable_web_page_preview: true,
      ...(target.topicId ? { message_thread_id: target.topicId } : {}),
    });
  }
}

export interface TelegramChat {
  id: string;
  title: string;
  type: string;
  topics: { id: number; name: string }[];
}

/** Chats where the bot has received messages recently (getUpdates keeps them for 24 hours). */
export async function findTelegramChats(token: string): Promise<TelegramChat[]> {
  const updates: any[] = await telegram(token, "getUpdates", { allowed_updates: [] });
  const chats = new Map<string, TelegramChat>();
  for (const u of updates ?? []) {
    const m = u.message ?? u.channel_post ?? u.edited_message ?? u.my_chat_member;
    const chat = m?.chat;
    if (!chat?.id) continue;
    const id = String(chat.id);
    if (!chats.has(id)) {
      const title =
        chat.title ?? ([chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.username || id);
      chats.set(id, { id, title, type: chat.type, topics: [] });
    }
    const threadId = m?.is_topic_message ? m.message_thread_id : undefined;
    if (threadId) {
      const c = chats.get(id)!;
      const name = m.forum_topic_created?.name ?? m.reply_to_message?.forum_topic_created?.name ?? `#${threadId}`;
      const existing = c.topics.find((t) => t.id === threadId);
      if (!existing) c.topics.push({ id: threadId, name });
      else if (existing.name.startsWith("#") && !name.startsWith("#")) existing.name = name;
    }
  }
  return [...chats.values()];
}
