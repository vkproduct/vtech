import { describe, expect, it } from "vitest";
import {
  averageStock,
  evaluateLevel,
  forecast,
  lineCost,
  normalizeThreshold,
  parseThreshold,
  resolveThreshold,
  sumMoney,
  transitionEvent,
  turnover,
  type ThresholdRules,
} from "./stock";

const rules = (over: Partial<ThresholdRules> = {}): ThresholdRules => ({
  variant: new Map(),
  product: new Map(),
  collection: new Map(),
  location: new Map(),
  defaultThreshold: "5",
  ...over,
});
const item = { variantId: "V1", productId: "P1", collectionIds: ["C1", "C2"] };
const prefs = { notifyLow: true, notifyOut: true, notifyBack: true };

describe("thresholds", () => {
  it("parses decimals with comma or dot, -1, rejects garbage", () => {
    expect(parseThreshold("0,5")).toBe(0.5);
    expect(parseThreshold(" 3 ")).toBe(3);
    expect(parseThreshold("-1")).toBe(-1);
    expect(parseThreshold("-2")).toBeNull();
    expect(parseThreshold("abc")).toBeNull();
    expect(parseThreshold("")).toBeNull();
    expect(normalizeThreshold("0,50")).toBe("0.5");
  });

  it("priority: variant → product → collection → location → general", () => {
    const r = rules({
      variant: new Map([["V1", { threshold: "1" }]]),
      product: new Map([["P1", { threshold: "2", packSize: 6 }]]),
      collection: new Map([["C1", { threshold: "3" }], ["C2", { threshold: "4" }]]),
      location: new Map([["L1", "7"]]),
    });
    expect(resolveThreshold(item, r, "L1")).toEqual({ threshold: 1, source: "variant", packSize: 6 });
    r.variant.clear();
    expect(resolveThreshold(item, r, "L1")).toMatchObject({ threshold: 2, source: "product" });
    r.product.clear();
    // several collections: the higher threshold wins
    expect(resolveThreshold(item, r, "L1")).toMatchObject({ threshold: 4, source: "collection", packSize: 1 });
    r.collection.clear();
    expect(resolveThreshold(item, r, "L1")).toMatchObject({ threshold: 7, source: "location" });
    expect(resolveThreshold(item, r, null)).toMatchObject({ threshold: 5, source: "default" });
  });

  it("-1 excludes the item; an empty override inherits", () => {
    expect(resolveThreshold(item, rules({ variant: new Map([["V1", { threshold: "-1" }]]) })).threshold).toBeNull();
    expect(resolveThreshold(item, rules({ product: new Map([["P1", { threshold: "", packSize: 12 }]]) }))).toEqual({
      threshold: 5,
      source: "default",
      packSize: 12,
    });
    expect(resolveThreshold(item, rules({ collection: new Map([["C1", { threshold: "-1" }]]) })).threshold).toBeNull();
  });
});

describe("levels and transitions", () => {
  it("exactly at the threshold is low, zero is out, fractional thresholds work", () => {
    expect(evaluateLevel({ qty: 5, threshold: 5, perDay: 0, daysThreshold: 0 }).level).toBe("low");
    expect(evaluateLevel({ qty: 6, threshold: 5, perDay: 0, daysThreshold: 0 }).level).toBe("ok");
    expect(evaluateLevel({ qty: 0, threshold: 5, perDay: 0, daysThreshold: 0 }).level).toBe("out");
    expect(evaluateLevel({ qty: -2, threshold: 5, perDay: 0, daysThreshold: 0 }).level).toBe("out");
    expect(evaluateLevel({ qty: 0.4, threshold: 0.5, perDay: 0, daysThreshold: 0 }).level).toBe("low");
  });

  it("days rule flags plenty of units that sell fast", () => {
    // 100 units, 10/day = 10 days < 14
    expect(evaluateLevel({ qty: 100, threshold: 5, perDay: 10, daysThreshold: 14 })).toEqual({ level: "low", reason: "days" });
    expect(evaluateLevel({ qty: 100, threshold: 5, perDay: 10, daysThreshold: 0 }).level).toBe("ok");
    expect(evaluateLevel({ qty: 100, threshold: 5, perDay: 0, daysThreshold: 14 }).level).toBe("ok");
  });

  it("only a level change produces an alert", () => {
    expect(transitionEvent("ok", "low", prefs)).toBe("low");
    expect(transitionEvent("low", "low", prefs)).toBeNull();
    expect(transitionEvent("low", "out", prefs)).toBe("out");
    expect(transitionEvent("ok", "out", prefs)).toBe("out");
    expect(transitionEvent("out", "out", prefs)).toBeNull();
    expect(transitionEvent("out", "low", prefs)).toBe("back");
    expect(transitionEvent("out", "ok", prefs)).toBe("back");
    expect(transitionEvent("low", "ok", prefs)).toBeNull();
    expect(transitionEvent("out", "ok", { ...prefs, notifyBack: false })).toBeNull();
    expect(transitionEvent("ok", "low", { ...prefs, notifyLow: false })).toBeNull();
  });
});

describe("forecast", () => {
  it("per day, days left, reorder rounded up to the pack", () => {
    const f = forecast({ qty: 12, soldInPeriod: 90, periodDays: 30, coverDays: 30, threshold: 5, packSize: 10 });
    expect(f.perDay).toBe(3);
    expect(f.daysLeft).toBe(4);
    expect(f.reorderQty).toBe(80); // need 90 − 12 = 78 → 80
  });

  it("no sales: reorder just above the threshold", () => {
    const f = forecast({ qty: 2, soldInPeriod: 0, periodDays: 30, coverDays: 30, threshold: 5, packSize: 1 });
    expect(f.daysLeft).toBeNull();
    expect(f.reorderQty).toBe(4); // up to 6
  });

  it("clamps the period to 1..365", () => {
    expect(forecast({ qty: 0, soldInPeriod: 730, periodDays: 1000, coverDays: 1, threshold: 0, packSize: 1 }).perDay).toBe(2);
  });

  it("turnover from average stock", () => {
    expect(averageStock([10, 20, 30])).toBe(20);
    expect(averageStock([])).toBeNull();
    expect(turnover(20, 60, 30)).toEqual({ days: 10, turns: 3 });
    expect(turnover(20, 0, 30)).toEqual({ days: null, turns: 0 });
  });

  it("exact money", () => {
    expect(lineCost("4.70", 3, "USD")).toBe("14.10");
    expect(lineCost(null, 3, "USD")).toBeNull();
    expect(lineCost("1500", 3, "CLP")).toBe("4500");
    expect(sumMoney(["0.10", "0.20", null], "USD")).toBe("0.30");
  });
});
