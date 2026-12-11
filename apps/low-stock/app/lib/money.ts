/**
 * Exact money arithmetic in minor units (cents for USD, whole units for CLP, ...).
 * All prices coming from Shopify are decimal strings; we never use floats for them.
 */

const DECIMAL_RE = /^\s*(-)?(\d*)(?:\.(\d*))?\s*$/;

/** Number of minor-unit digits for an ISO currency (USD → 2, CLP → 0, ...). */
export function currencyDigits(currencyCode: string): number {
  try {
    return (
      new Intl.NumberFormat("en", {
        style: "currency",
        currency: currencyCode,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

export function isDecimal(value: string | null | undefined): boolean {
  if (value == null) return false;
  const m = DECIMAL_RE.exec(value);
  return !!m && (m[2] !== "" || (m[3] ?? "") !== "");
}

/**
 * Parse a decimal string into minor units, rounding half-up when the input
 * has more fraction digits than the currency allows.
 */
export function toMinor(value: string, digits: number): bigint {
  const m = DECIMAL_RE.exec(value);
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) {
    throw new Error(`Invalid decimal: "${value}"`);
  }
  const negative = m[1] === "-";
  const intPart = m[2] || "0";
  const frac = m[3] ?? "";
  const kept = frac.slice(0, digits).padEnd(digits, "0");
  let minor = BigInt(intPart + kept);
  const rest = frac.slice(digits);
  if (rest.length > 0 && Number(rest[0]) >= 5) minor += 1n;
  return negative ? -minor : minor;
}

/** Minor units → canonical decimal string ("790.00", "1990"). */
export function fromMinor(minor: bigint, digits: number): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const s = abs.toString().padStart(digits + 1, "0");
  const out =
    digits === 0 ? s : `${s.slice(0, s.length - digits)}.${s.slice(-digits)}`;
  return negative ? `-${out}` : out;
}

/** Parse a decimal string into a scaled integer with exactly `scale` fraction digits (truncating). */
export function toScaled(value: string, scale: number): bigint {
  const m = DECIMAL_RE.exec(value);
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) {
    throw new Error(`Invalid decimal: "${value}"`);
  }
  const frac = (m[3] ?? "").slice(0, scale).padEnd(scale, "0");
  const v = BigInt((m[2] || "0") + frac);
  return m[1] === "-" ? -v : v;
}

export function ceilDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error("ceilDiv expects a positive divisor");
  const q = a / b;
  return a % b > 0n ? q + 1n : q;
}

export function roundDiv(a: bigint, b: bigint): bigint {
  // half-up for non-negative values
  return (a * 2n + b) / (2n * b);
}

export function formatMoney(
  value: string | null | undefined,
  currencyCode: string,
  locale = "en",
): string {
  if (value == null || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: currencyCode,
    }).format(n);
  } catch {
    return `${value} ${currencyCode}`;
  }
}
