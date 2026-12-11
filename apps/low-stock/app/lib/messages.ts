/** Plain-text alert and digest messages (same text for email, Slack and Telegram). */
import { translate, type Locale } from "./i18n";
import { formatMoney } from "./money";
import { formatQty, lineCost, sumMoney, type EventKind, type Level, type Reason } from "./stock";

export interface AlertLine {
  kind: EventKind;
  title: string;
  sku: string;
  supplier: string;
  qty: number;
  threshold: string;
  reason: string;
  daysLeft: number | null;
  locationName: string;
}

export interface DigestLine {
  title: string;
  sku: string;
  supplier: string;
  level: Level | string;
  reason: Reason | string;
  qty: number;
  daysLeft: number | null;
  reorderQty: number;
  unitCost: string | null;
  locationName: string;
}

export interface Message {
  subject: string;
  text: string;
}

const ICON: Record<EventKind, string> = { low: "⚠️", out: "⛔", back: "✅" };

/** Groups by supplier; "no supplier" goes last. */
export function groupBySupplier<T extends { supplier: string; title: string }>(lines: T[]): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const l of lines) {
    const key = l.supplier.trim();
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(l);
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
    .map(([k, v]) => [k, v.sort((x, y) => x.title.localeCompare(y.title))]);
}

function name(l: { title: string; sku: string; locationName: string }) {
  let s = l.title;
  if (l.sku) s += ` (${l.sku})`;
  if (l.locationName) s += ` @ ${l.locationName}`;
  return s;
}

export function alertLineText(locale: Locale, l: AlertLine): string {
  const t = (k: string, v?: Record<string, string | number>) => translate(locale, k, v);
  const qty = formatQty(l.qty, locale);
  let detail: string;
  if (l.kind === "out") detail = t("msg.outDetail");
  else if (l.kind === "back") detail = t("msg.backDetail", { qty });
  else if (l.reason === "days" && l.daysLeft != null)
    detail = t("msg.lowDaysDetail", { qty, days: formatQty(l.daysLeft, locale) });
  else detail = t("msg.lowDetail", { qty, threshold: formatQty(Number(l.threshold), locale) });
  return `${ICON[l.kind]} ${t(`msg.kind.${l.kind}`)}: ${name(l)}: ${detail}`;
}

export function renderAlerts(locale: Locale, shopName: string, lines: AlertLine[]): Message {
  const t = (k: string, v?: Record<string, string | number>) => translate(locale, k, v);
  const out: string[] = [t("msg.alertsHeader", { shop: shopName })];
  for (const [supplier, group] of groupBySupplier(lines)) {
    out.push("", supplier || t("msg.noSupplier"));
    for (const l of group) out.push(`• ${alertLineText(locale, l)}`);
  }
  const subject =
    lines.length === 1
      ? `${t(`msg.kind.${lines[0].kind}`)}: ${lines[0].title}`
      : t("msg.alertsSubject", { count: lines.length, shop: shopName });
  return { subject, text: out.join("\n") };
}

export function renderDigest(
  locale: Locale,
  shopName: string,
  day: string,
  lines: DigestLine[],
  currencyCode: string,
): Message {
  const t = (k: string, v?: Record<string, string | number>) => translate(locale, k, v);
  const money = (v: string) => formatMoney(v, currencyCode, locale);
  const subject = t("msg.digestSubject", { shop: shopName, date: day });
  if (!lines.length) return { subject, text: `${subject}\n\n${t("msg.digestEmpty")}` };

  const out: string[] = [subject];
  const totals: string[] = [];
  for (const [supplier, group] of groupBySupplier(lines)) {
    const costs = group.map((l) => lineCost(l.unitCost, l.reorderQty, currencyCode));
    const total = sumMoney(costs, currencyCode);
    totals.push(total);
    out.push("", `${supplier || t("msg.noSupplier")}: ${t("msg.supplierTotal", { total: money(total) })}`);
    group.forEach((l, i) => {
      const status = l.level === "out" ? t("msg.kind.out") : t("msg.kind.low");
      const days = l.daysLeft != null ? `, ${t("msg.daysLeft", { days: formatQty(l.daysLeft, locale) })}` : "";
      const reorder =
        l.reorderQty > 0
          ? `, ${t("msg.reorder", { qty: formatQty(l.reorderQty, locale) })}${costs[i] ? ` (${money(costs[i]!)})` : ""}`
          : "";
      out.push(`• ${status}: ${name(l)}: ${t("msg.left", { qty: formatQty(l.qty, locale) })}${days}${reorder}`);
    });
  }
  out.push("", t("msg.digestTotal", { count: lines.length, total: money(sumMoney(totals, currencyCode)) }));
  return { subject, text: out.join("\n") };
}
