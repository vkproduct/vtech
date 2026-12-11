/** Report rows: filtering, supplier groups with reorder totals, turnover, CSV export. */
import { decimalCell, toCsv, type Cell } from "./csv";
import { groupBySupplier } from "./messages";
import { lineCost, sumMoney, turnover } from "./stock";

export interface StateRow {
  inventoryItemId: string;
  locationKey: string;
  locationName: string;
  variantId: string;
  productId: string;
  title: string;
  sku: string;
  supplier: string;
  level: string;
  reason: string;
  qty: number;
  threshold: string;
  unitCost: string | null;
  soldInPeriod: number;
  perDay: number;
  daysLeft: number | null;
  reorderQty: number;
  packSize: number;
  avgStock: number | null;
  since: Date | string;
}

export interface ReportRow extends StateRow {
  reorderCost: string | null;
  turnoverDays: number | null;
  turns: number | null;
}

export type StatusFilter = "all" | "out" | "low" | "days";

export interface Filters {
  q: string;
  status: StatusFilter;
  supplier: string | null;
}

/** Supplier filter values: "__all" (or missing) = no filter, "__none" = items without a supplier. */
export const supplierValue = (supplier: string) => supplier || "__none";

function supplierParam(v: string | null): string | null {
  if (v == null || v === "" || v === "__all") return null;
  return v === "__none" ? "" : v;
}

export function parseFilters(params: URLSearchParams): Filters {
  const status = params.get("status");
  return {
    q: (params.get("q") ?? "").trim(),
    status: status === "out" || status === "low" || status === "days" ? status : "all",
    supplier: supplierParam(params.get("supplier")),
  };
}

export function matches(r: StateRow, f: Filters): boolean {
  if (f.status === "out" && r.level !== "out") return false;
  if (f.status === "low" && !(r.level === "low" && r.reason === "qty")) return false;
  if (f.status === "days" && !(r.level === "low" && r.reason === "days")) return false;
  if (f.supplier != null && r.supplier.trim() !== f.supplier) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    if (![r.title, r.sku, r.supplier].some((s) => s.toLowerCase().includes(q))) return false;
  }
  return true;
}

export function toReportRow(r: StateRow, periodDays: number, currencyCode: string): ReportRow {
  const to = turnover(r.avgStock, r.soldInPeriod, periodDays);
  return {
    ...r,
    reorderCost: lineCost(r.unitCost, r.reorderQty, currencyCode),
    turnoverDays: to.days,
    turns: to.turns,
  };
}

export interface SupplierGroup {
  supplier: string;
  rows: ReportRow[];
  reorderTotal: string;
}

export function buildReport(rows: StateRow[], f: Filters, periodDays: number, currencyCode: string) {
  const filtered = rows.filter((r) => matches(r, f)).map((r) => toReportRow(r, periodDays, currencyCode));
  const groups: SupplierGroup[] = groupBySupplier(filtered).map(([supplier, list]) => ({
    supplier,
    rows: list,
    reorderTotal: sumMoney(list.map((r) => r.reorderCost), currencyCode),
  }));
  const suppliers = [...new Set(rows.map((r) => r.supplier.trim()))].sort((a, b) =>
    a === "" ? 1 : b === "" ? -1 : a.localeCompare(b),
  );
  return {
    groups,
    suppliers,
    total: filtered.length,
    reorderTotal: sumMoney(groups.map((g) => g.reorderTotal), currencyCode),
  };
}

export interface CsvLabels {
  headers: string[];
  level: (row: ReportRow) => string;
}

/**
 * Columns: supplier, product, SKU, location, status, stock, threshold, sold in period,
 * per day, days left, reorder qty, unit cost, reorder cost.
 */
export function reportCsv(rows: ReportRow[], labels: CsvLabels, delimiter: "," | ";"): string {
  const data: Cell[][] = [labels.headers];
  for (const r of rows) {
    data.push([
      r.supplier,
      r.title,
      r.sku,
      r.locationName,
      labels.level(r),
      r.qty,
      decimalCell(r.threshold),
      r.soldInPeriod,
      Math.round(r.perDay * 100) / 100,
      r.daysLeft == null ? null : Math.round(r.daysLeft * 10) / 10,
      r.reorderQty,
      decimalCell(r.unitCost),
      decimalCell(r.reorderCost),
    ]);
  }
  return toCsv(data, { delimiter });
}
