import { describe, expect, it } from "vitest";
import { identityHash, normalizeEmail, normalizePhone, packedHas } from "./identity";

describe("normalizeEmail", () => {
  it("ignores case, spaces and +tags", () => {
    expect(normalizeEmail("  Ivan+Sale@Example.COM ")).toBe("ivan@example.com");
    expect(normalizeEmail("ivan@example.com")).toBe("ivan@example.com");
    expect(normalizeEmail("ivan+1@example.com")).toBe(normalizeEmail("IVAN@example.com"));
  });
  it("ignores dots for Gmail only", () => {
    expect(normalizeEmail("J.Doe+promo@googlemail.com")).toBe("jdoe@gmail.com");
    expect(normalizeEmail("j.doe@outlook.com")).toBe("j.doe@outlook.com");
  });
  it("rejects junk", () => {
    expect(normalizeEmail("")).toBeNull();
    expect(normalizeEmail("nobody")).toBeNull();
    expect(normalizeEmail("+x@example.com")).toBeNull();
    expect(normalizeEmail("a@localhost")).toBeNull();
  });
});

describe("normalizePhone", () => {
  it("US formats match", () => {
    const want = "12125550100";
    for (const raw of ["+1 (212) 555-0100", "212-555-0100", "(212) 5550100", "1 212 555 0100", "001 212 555 0100"]) {
      expect(normalizePhone(raw, "1")).toBe(want);
    }
  });
  it("Mexico: national, international and legacy +52 1 mobile prefix match", () => {
    const want = "525512345678";
    for (const raw of ["55 1234 5678", "+52 55 1234 5678", "+52 1 55 1234 5678", "52 55 1234 5678"]) {
      expect(normalizePhone(raw, "52")).toBe(want);
    }
  });
  it("Argentina: +54 9 mobile prefix and trunk 0", () => {
    expect(normalizePhone("+54 9 11 2345-6789", "54")).toBe("541123456789");
    expect(normalizePhone("011 2345-6789", "54")).toBe("541123456789");
  });
  it("Brazil: area code 55 isn't mistaken for the country code", () => {
    expect(normalizePhone("(55) 99123-4567", "55")).toBe("5555991234567");
    expect(normalizePhone("+55 55 99123-4567", "55")).toBe("5555991234567");
    expect(normalizePhone("(11) 98765-4321", "55")).toBe("5511987654321");
  });
  it("Chile: 9-digit national numbers", () => {
    expect(normalizePhone("9 1234 5678", "56")).toBe("56912345678");
    expect(normalizePhone("56912345678", "56")).toBe("56912345678");
  });
  it("uses the number's own country code when it has one", () => {
    expect(normalizePhone("+52 55 1234 5678", "1")).toBe("525512345678");
  });
  it("rejects junk", () => {
    expect(normalizePhone("", "1")).toBeNull();
    expect(normalizePhone("12", "1")).toBeNull();
  });
});

describe("hashes", () => {
  it("are stable 8-hex strings and can be found in a packed list", () => {
    const h = identityHash("e:ivan@example.com");
    expect(h).toMatch(/^[0-9a-f]{8}$/);
    expect(identityHash("e:ivan@example.com")).toBe(h);
    expect(identityHash("e:ivan@example.org")).not.toBe(h);
    const packed = [identityHash("a"), h, identityHash("b")].join("");
    expect(packedHas(packed, h)).toBe(true);
    expect(packedHas(packed, identityHash("c"))).toBe(false);
    // no false match across entry boundaries
    expect(packedHas(packed, packed.slice(4, 12))).toBe(false);
  });
});
