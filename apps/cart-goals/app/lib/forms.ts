/* eslint-disable @typescript-eslint/no-explicit-any -- untyped Admin API JSON and web-component elements */
/**
 * Collects values from every element with a `name` inside `root`, including
 * Polaris web components (s-text-field, s-select, s-checkbox, s-switch...).
 * Reading properties directly keeps this independent of form-association support.
 */
export function collectFields(root: HTMLElement | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!root) return out;
  root.querySelectorAll<HTMLElement>("[name]").forEach((el) => {
    const name = el.getAttribute("name");
    if (!name) return;
    const tag = el.tagName.toLowerCase();
    const anyEl = el as any;
    const isCheck =
      tag === "s-checkbox" ||
      tag === "s-switch" ||
      (tag === "input" && ["checkbox", "radio"].includes(anyEl.type));
    if (isCheck) {
      if (tag === "input" && anyEl.type === "radio") {
        if (anyEl.checked) out[name] = anyEl.value;
      } else {
        out[name] = anyEl.checked ? "on" : "";
      }
      return;
    }
    out[name] = String(anyEl.value ?? el.getAttribute("value") ?? "");
  });
  return out;
}
