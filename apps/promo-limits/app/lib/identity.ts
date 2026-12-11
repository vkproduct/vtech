/**
 * Buyer identity normalization and hashing.
 *
 * This module has no dependencies on purpose: it is bundled into the
 * Shopify Functions (extensions/*) as well as used by the app server, so a
 * customer is recognized the same way at checkout and in the usage log.
 */

/** Country calling codes and the shortest national number length (digits, no trunk prefix). */
export const CALLING_CODES: Record<string, { cc: string; minNational: number }> = {
  US: { cc: "1", minNational: 10 },
  CA: { cc: "1", minNational: 10 },
  PR: { cc: "1", minNational: 10 },
  DO: { cc: "1", minNational: 10 },
  MX: { cc: "52", minNational: 10 },
  BR: { cc: "55", minNational: 10 },
  AR: { cc: "54", minNational: 10 },
  CO: { cc: "57", minNational: 10 },
  CL: { cc: "56", minNational: 9 },
  PE: { cc: "51", minNational: 8 },
  EC: { cc: "593", minNational: 8 },
  VE: { cc: "58", minNational: 10 },
  UY: { cc: "598", minNational: 8 },
  PY: { cc: "595", minNational: 9 },
  BO: { cc: "591", minNational: 8 },
  CR: { cc: "506", minNational: 8 },
  PA: { cc: "507", minNational: 7 },
  GT: { cc: "502", minNational: 8 },
  SV: { cc: "503", minNational: 8 },
  HN: { cc: "504", minNational: 8 },
  NI: { cc: "505", minNational: 8 },
  ES: { cc: "34", minNational: 9 },
  PT: { cc: "351", minNational: 9 },
  GB: { cc: "44", minNational: 10 },
};

const MIN_NATIONAL_BY_CC: Record<string, number> = {};
for (const { cc, minNational } of Object.values(CALLING_CODES)) {
  MIN_NATIONAL_BY_CC[cc] = Math.min(MIN_NATIONAL_BY_CC[cc] ?? 99, minNational);
}

export function callingCodeFor(countryCode: string | null | undefined): string {
  return CALLING_CODES[(countryCode ?? "").toUpperCase()]?.cc ?? "1";
}

/**
 * Normalizes an email so that variants of one mailbox match:
 * case and surrounding spaces are ignored, "+tag" is dropped
 * (ivan+sale@x.com = ivan@x.com), and for Gmail dots are ignored too.
 */
export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  const at = s.lastIndexOf("@");
  if (at <= 0 || at === s.length - 1) return null;
  let local = s.slice(0, at);
  let domain = s.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.split(".").join("");
  if (!local || domain.indexOf(".") < 0) return null;
  return `${local}@${domain}`;
}

/**
 * Normalizes a phone number to E.164 digits without "+", so that
 * "+1 (212) 555-0100", "212-555-0100" and "1 212 555 0100" all become
 * "12125550100". `defaultCc` is the store's country calling code, used for
 * numbers typed without one. Legacy mobile prefixes are folded:
 * Mexico "+52 1 …" = "+52 …", Argentina "+54 9 …" = "+54 …".
 */
export function normalizePhone(raw: string | null | undefined, defaultCc = "1"): string | null {
  if (!raw) return null;
  const s = raw.trim();
  let digits = s.replace(/\D/g, "");
  let international = s.charAt(0) === "+";
  if (!international && digits.slice(0, 2) === "00") {
    digits = digits.slice(2);
    international = true;
  }
  if (!international) {
    digits = digits.replace(/^0+/, "");
    const min = MIN_NATIONAL_BY_CC[defaultCc] ?? 8;
    const hasCc = digits.slice(0, defaultCc.length) === defaultCc && digits.length >= defaultCc.length + min;
    if (!hasCc) digits = defaultCc + digits;
  }
  if (digits.slice(0, 3) === "521" && digits.length === 13) digits = "52" + digits.slice(3);
  if (digits.slice(0, 3) === "549" && digits.length === 13) digits = "54" + digits.slice(3);
  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}

/** Numeric part of a customer GID or REST id. */
export function normalizeCustomerId(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const m = String(raw).match(/(\d+)$/);
  return m ? m[1] : null;
}

export interface BuyerKeys {
  customerId?: string | null;
  email?: string | null;
  phone?: string | null;
}

/** Identity keys ("c:…", "e:…", "p:…") for already normalized values. */
export function identityKeys(k: BuyerKeys): string[] {
  const out: string[] = [];
  if (k.customerId) out.push(`c:${k.customerId}`);
  if (k.email) out.push(`e:${k.email}`);
  if (k.phone) out.push(`p:${k.phone}`);
  return out;
}

/** Width of one hash in the packed list stored in the discount metafield. */
export const HASH_WIDTH = 8;

/**
 * 32-bit FNV-1a over the UTF-16 code units, as 8 hex characters.
 * Only identities that reached the limit are stored, as hashes, so the
 * checkout function can check them without any personal data in Shopify.
 */
export function identityHash(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const hex = (h >>> 0).toString(16);
  return "00000000".slice(hex.length) + hex;
}

/** True if `hash` is one of the fixed-width entries in `packed`. */
export function packedHas(packed: string | null | undefined, hash: string): boolean {
  if (!packed) return false;
  for (let i = 0; i + HASH_WIDTH <= packed.length; i += HASH_WIDTH) {
    if (packed.slice(i, i + HASH_WIDTH) === hash) return true;
  }
  return false;
}
