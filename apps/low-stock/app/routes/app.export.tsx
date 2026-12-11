import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getSettings } from "../services/store.server";
import { buildReport, parseFilters, reportCsv, type ReportRow } from "../lib/report";
import { normalizeLocale, translate } from "../lib/i18n";

/**
 * CSV download: the whole list, or a purchase list for one supplier (?supplier=).
 * ?delimiter=semicolon writes ";" with decimal commas for Spanish/Portuguese Excel.
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const settings = await getSettings(shop);
  const locale = normalizeLocale(settings.locale);
  const t = (k: string, v?: Record<string, string | number>) => translate(locale, k, v);
  const filters = parseFilters(url.searchParams);
  const states = await db.stockState.findMany({ where: { shop } });
  const report = buildReport(states, filters, settings.periodDays, settings.currencyCode);
  const rows: ReportRow[] = report.groups.flatMap((g) => g.rows);
  const csv = reportCsv(
    rows,
    {
      headers: [
        t("csv.supplier"),
        t("csv.product"),
        t("csv.sku"),
        t("csv.location"),
        t("csv.status"),
        t("csv.stock"),
        t("csv.threshold"),
        t("csv.sold", { days: settings.periodDays }),
        t("csv.perDay"),
        t("csv.daysLeft"),
        t("csv.reorderQty"),
        t("csv.unitCost", { currency: settings.currencyCode }),
        t("csv.reorderCost", { currency: settings.currencyCode }),
      ],
      level: (r) => (r.level === "out" ? t("level.out") : r.reason === "days" ? t("level.days") : t("level.low")),
    },
    url.searchParams.get("delimiter") === "semicolon" ? ";" : ",",
  );
  const date = new Date().toISOString().slice(0, 10);
  const slug = filters.supplier != null ? `-${filters.supplier.replace(/[^\w-]+/g, "_").slice(0, 40) || "supplier"}` : "";
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="low-stock${slug}-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
};
