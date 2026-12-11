/**
 * Excel-safe CSV:
 *  - UTF-8 BOM so Excel detects the encoding (accents, ñ, ç, Cyrillic survive);
 *  - text cells that start with = + - @ tab or CR get a leading apostrophe, so they are
 *    never executed as formulas (CSV injection); numbers are written as numbers;
 *  - CRLF line endings, quotes doubled;
 *  - delimiter "," (US Excel) or ";" with a decimal comma (Spanish/Portuguese Excel).
 */
export type Cell = string | number | null | undefined;

export interface CsvOptions {
  delimiter?: "," | ";";
}

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: Cell, opts: CsvOptions = {}): string {
  const delimiter = opts.delimiter ?? ",";
  if (value == null) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    const s = String(Math.round(value * 100) / 100);
    return delimiter === ";" ? s.replace(".", ",") : s;
  }
  let s = String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  if (s.includes('"') || s.includes(delimiter) || /[\r\n]/.test(s) || s !== s.trim()) {
    s = `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Money/decimal strings become numbers in the right locale form. */
export function decimalCell(value: string | null | undefined): Cell {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : value;
}

export function toCsv(rows: Cell[][], opts: CsvOptions = {}): string {
  const delimiter = opts.delimiter ?? ",";
  return "﻿" + rows.map((r) => r.map((c) => csvCell(c, opts)).join(delimiter)).join("\r\n") + "\r\n";
}
