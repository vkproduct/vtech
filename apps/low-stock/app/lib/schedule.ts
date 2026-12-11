/** Shop-time-zone helpers for quiet hours, the daily digest and daily stock snapshots. */

export function localParts(date: Date, timeZone: string): { day: string; hour: number } {
  let tz = timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) % 24 };
}

/** Quiet window [start, end) in local hours; may wrap midnight (21 → 8). start === end means off. */
export function isQuietHour(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export interface ScheduleSettings {
  timezone: string;
  quietEnabled: boolean;
  quietStart: number;
  quietEnd: number;
  retryAt: Date | null;
  digestEnabled: boolean;
  digestHour: number;
  lastDigestDate: string | null;
}

export function isQuietNow(s: ScheduleSettings, now: Date): boolean {
  return s.quietEnabled && isQuietHour(localParts(now, s.timezone).hour, s.quietStart, s.quietEnd);
}

/** Alerts may go out now: not in quiet hours and not inside the 15-minute pause after a failure. */
export function canSendNow(s: ScheduleSettings, now: Date): boolean {
  if (isQuietNow(s, now)) return false;
  return !s.retryAt || now.getTime() >= new Date(s.retryAt).getTime();
}

/** Once a day after the chosen hour, if today's digest has not gone out (a failed one is retried). */
export function digestDue(s: ScheduleSettings, now: Date): boolean {
  if (!s.digestEnabled) return false;
  const { day, hour } = localParts(now, s.timezone);
  return hour >= s.digestHour && s.lastDigestDate !== day && canSendNow(s, now);
}

/** Local date `days` days before `day` (YYYY-MM-DD). */
export function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const RETRY_MS = 15 * 60 * 1000;
