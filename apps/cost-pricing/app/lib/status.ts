export type Tone = "neutral" | "info" | "success" | "caution" | "warning" | "critical";

export const ACTIVE_STATUSES = ["queued", "previewing", "applying", "reverting"];

export function statusTone(status: string): Tone {
  switch (status) {
    case "applied":
      return "success";
    case "previewed":
      return "info";
    case "failed":
      return "critical";
    case "reverted":
      return "neutral";
    default:
      return ACTIVE_STATUSES.includes(status) ? "caution" : "neutral";
  }
}
