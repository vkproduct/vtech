/** Parsing of recipient lists typed in settings (emails, Slack webhooks, Telegram chats). */

export function parseList(text: string | null | undefined): string[] {
  const seen = new Set<string>();
  for (const raw of String(text ?? "").split(/[\n,;]+/)) {
    const s = raw.trim();
    if (s) seen.add(s);
  }
  return [...seen];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (s: string) => EMAIL_RE.test(s);

export const isSlackWebhook = (s: string) => /^https:\/\/hooks\.slack\.com\/\S+$/.test(s);

/** "-1001234567890" or "-1001234567890:42" (forum topic) or "@channelname". */
export function parseTelegramChat(s: string): { chatId: string; topicId?: number } | null {
  const m = /^(-?\d+|@[A-Za-z]\w{3,})(?::(\d+))?$/.exec(s.trim());
  if (!m) return null;
  return m[2] ? { chatId: m[1], topicId: Number(m[2]) } : { chatId: m[1] };
}

export const isTelegramToken = (s: string) => /^\d+:[\w-]{20,}$/.test(s.trim());

/** Replaces a chat id after a group was upgraded to a supergroup (topic suffix kept). */
export function replaceTelegramChat(list: string, oldId: string, newId: string): string {
  return parseList(list)
    .map((entry) => {
      const parsed = parseTelegramChat(entry);
      if (!parsed || parsed.chatId !== oldId) return entry;
      return parsed.topicId ? `${newId}:${parsed.topicId}` : newId;
    })
    .join("\n");
}

/** Splits long text for channels with a size limit (Telegram: 4096 chars), on line breaks. */
export function chunkText(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    const piece = line.length > max ? line.slice(0, max - 1) + "…" : line;
    if (cur && cur.length + 1 + piece.length > max) {
      out.push(cur);
      cur = piece;
    } else cur = cur ? `${cur}\n${piece}` : piece;
  }
  if (cur) out.push(cur);
  return out;
}
