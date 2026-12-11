import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "./csv";
import { reportCsv, buildReport, parseFilters, type StateRow } from "./report";

describe("csv", () => {
  it("starts with a UTF-8 BOM and uses CRLF", () => {
    const csv = toCsv([["Proveedor", "Descripción"], ["Ñandú SA", "Café"]]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toBe("﻿Proveedor,Descripción\r\nÑandú SA,Café\r\n");
    expect(Buffer.from(csv, "utf8").subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  });

  it("neutralises formulas in text but keeps numbers", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-cmd")).toBe("'-cmd");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tx")).toBe("'\tx");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(2.5)).toBe("2.5");
  });

  it("quotes delimiters and line breaks; semicolon mode uses decimal commas", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell("a,b", { delimiter: ";" })).toBe("a,b");
    expect(csvCell("a;b", { delimiter: ";" })).toBe('"a;b"');
    expect(csvCell(2.5, { delimiter: ";" })).toBe("2,5");
  });
});

const row = (over: Partial<StateRow>): StateRow => ({
  inventoryItemId: "I1",
  locationKey: "all",
  locationName: "",
  variantId: "V1",
  productId: "P1",
  title: "Coffee 250g",
  sku: "CF-250",
  supplier: "Acme",
  level: "low",
  reason: "qty",
  qty: 3,
  threshold: "5",
  unitCost: "4.70",
  soldInPeriod: 30,
  perDay: 1,
  daysLeft: 3,
  reorderQty: 27,
  packSize: 1,
  avgStock: 10,
  since: new Date(),
  ...over,
});

describe("report", () => {
  const rows = [
    row({}),
    row({ inventoryItemId: "I2", title: "Tea", sku: "=cmd", supplier: "", level: "out", qty: 0, reorderQty: 6, unitCost: "2.00" }),
    row({ inventoryItemId: "I3", title: "Mugs", supplier: "Acme", reason: "days", qty: 40, reorderQty: 10, unitCost: null }),
  ];

  it("groups by supplier with reorder totals, no supplier last", () => {
    const r = buildReport(rows, parseFilters(new URLSearchParams()), 30, "USD");
    expect(r.groups.map((g) => g.supplier)).toEqual(["Acme", ""]);
    expect(r.groups[0].reorderTotal).toBe("126.90"); // 27 × 4.70, Mugs has no cost
    expect(r.reorderTotal).toBe("138.90");
    expect(r.groups[0].rows[0].turnoverDays).toBe(10);
  });

  it("filters by status, supplier and search", () => {
    const f = (q: string) => buildReport(rows, parseFilters(new URLSearchParams(q)), 30, "USD").total;
    expect(f("status=out")).toBe(1);
    expect(f("status=days")).toBe(1);
    expect(f("status=low")).toBe(1);
    expect(f("supplier=__none")).toBe(1);
    expect(f("supplier=Acme")).toBe(2);
    expect(f("q=cf-250")).toBe(2);
    expect(f("q=MUGS")).toBe(1);
  });

  it("exports an Excel-safe CSV", () => {
    const r = buildReport(rows, parseFilters(new URLSearchParams("supplier=__none")), 30, "USD");
    const csv = reportCsv(r.groups[0].rows, { headers: ["a", "b"], level: (x) => x.level }, ",");
    expect(csv).toContain(",Tea,'=cmd,,out,0,5,30,1,3,6,2,12\r\n");
  });
});
