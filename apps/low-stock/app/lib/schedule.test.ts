import { describe, expect, it } from "vitest";
import { canSendNow, digestDue, isQuietHour, localParts, shiftDay, type ScheduleSettings } from "./schedule";

const base: ScheduleSettings = {
  timezone: "America/Mexico_City",
  quietEnabled: true,
  quietStart: 21,
  quietEnd: 8,
  retryAt: null,
  digestEnabled: true,
  digestHour: 9,
  lastDigestDate: null,
};

describe("schedule", () => {
  it("local time in the shop zone", () => {
    // 2026-12-10 03:30 UTC = 2026-12-09 21:30 in Mexico City (UTC−6)
    expect(localParts(new Date("2026-12-10T03:30:00Z"), "America/Mexico_City")).toEqual({ day: "2026-12-09", hour: 21 });
    expect(localParts(new Date("2026-12-10T03:30:00Z"), "Bogus/Zone")).toEqual({ day: "2026-12-10", hour: 3 });
  });

  it("quiet hours wrap around midnight", () => {
    expect(isQuietHour(22, 21, 8)).toBe(true);
    expect(isQuietHour(3, 21, 8)).toBe(true);
    expect(isQuietHour(8, 21, 8)).toBe(false);
    expect(isQuietHour(13, 12, 14)).toBe(true);
    expect(isQuietHour(5, 5, 5)).toBe(false);
  });

  it("no sending at night or during the retry pause", () => {
    expect(canSendNow(base, new Date("2026-12-10T05:00:00Z"))).toBe(false); // 23:00 local
    expect(canSendNow(base, new Date("2026-12-10T15:00:00Z"))).toBe(true); // 09:00 local
    const paused = { ...base, retryAt: new Date("2026-12-10T15:10:00Z") };
    expect(canSendNow(paused, new Date("2026-12-10T15:00:00Z"))).toBe(false);
    expect(canSendNow(paused, new Date("2026-12-10T15:10:00Z"))).toBe(true);
  });

  it("digest once a day after the hour", () => {
    expect(digestDue(base, new Date("2026-12-10T14:00:00Z"))).toBe(false); // 08:00
    expect(digestDue(base, new Date("2026-12-10T15:00:00Z"))).toBe(true); // 09:00
    expect(digestDue({ ...base, lastDigestDate: "2026-12-10" }, new Date("2026-12-10T18:00:00Z"))).toBe(false);
    expect(digestDue({ ...base, digestEnabled: false }, new Date("2026-12-10T15:00:00Z"))).toBe(false);
  });

  it("shifts days", () => {
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
  });
});
