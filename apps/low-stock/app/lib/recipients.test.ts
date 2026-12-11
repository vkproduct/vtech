import { describe, expect, it } from "vitest";
import { chunkText, isEmail, isSlackWebhook, parseList, parseTelegramChat, replaceTelegramChat } from "./recipients";
import { renderAlerts, renderDigest } from "./messages";

describe("recipients", () => {
  it("parses lists", () => {
    expect(parseList("a@x.com, b@x.com\n\na@x.com;c@x.com")).toEqual(["a@x.com", "b@x.com", "c@x.com"]);
    expect(isEmail("ops@store.com")).toBe(true);
    expect(isEmail("nope")).toBe(false);
    expect(isSlackWebhook("https://hooks.slack.com/services/T/B/x")).toBe(true);
    expect(isSlackWebhook("http://evil.com")).toBe(false);
  });

  it("telegram chats, topics and supergroup migration", () => {
    expect(parseTelegramChat("-100123:45")).toEqual({ chatId: "-100123", topicId: 45 });
    expect(parseTelegramChat("@mychannel")).toEqual({ chatId: "@mychannel" });
    expect(parseTelegramChat("hello")).toBeNull();
    expect(replaceTelegramChat("-555\n-555:7\n42", "-555", "-100555")).toBe("-100555\n-100555:7\n42");
  });

  it("splits long text on lines", () => {
    const parts = chunkText(Array.from({ length: 10 }, () => "x".repeat(30)).join("\n"), 100);
    expect(parts.every((p) => p.length <= 100)).toBe(true);
    expect(parts.join("\n").split("\n")).toHaveLength(10);
  });
});

describe("messages", () => {
  it("one message with every alert, grouped by supplier", () => {
    const m = renderAlerts("en", "My Store", [
      { kind: "low", title: "Flour", sku: "F1", supplier: "Mill", qty: 0.4, threshold: "0.5", reason: "qty", daysLeft: null, locationName: "" },
      { kind: "out", title: "Sugar", sku: "", supplier: "", qty: 0, threshold: "5", reason: "qty", daysLeft: null, locationName: "Warehouse" },
    ]);
    expect(m.subject).toBe("2 stock alerts: My Store");
    expect(m.text).toContain("Mill\n• ⚠️ Low stock: Flour (F1): 0.4 left (threshold 0.5)");
    expect(m.text).toContain("No supplier\n• ⛔ Out of stock: Sugar @ Warehouse: none left");
  });

  it("digest in Spanish with reorder sums", () => {
    const m = renderDigest("es", "Tienda", "2026-12-10", [
      { title: "Café", sku: "", supplier: "Acme", level: "low", reason: "qty", qty: 3, daysLeft: 3, reorderQty: 27, unitCost: "4.70", locationName: "" },
    ], "USD");
    expect(m.subject).toBe("Resumen de stock bajo, Tienda, 2026-12-10");
    const text = m.text.replace(/\u00a0/g, " ");
    expect(text).toContain("Acme: pedir 126,90 US$");
    expect(text).toContain("• Stock bajo: Café: quedan 3, ~3 días, pedir 27 (126,90 US$)");
  });
});
