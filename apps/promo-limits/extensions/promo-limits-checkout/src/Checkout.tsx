import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

import { APP_URL } from "./config";

export default async () => {
  render(<Extension />, document.body);
};

interface Refusal {
  code: string;
  message: string;
}

/**
 * Checks the applied promo codes as soon as the buyer enters an email or phone
 * (no reload, nothing they typed is lost) and offers to remove a used-up code.
 */
function Extension() {
  const email = shopify.buyerIdentity?.email.value ?? "";
  const phone = shopify.buyerIdentity?.phone.value ?? "";
  const codes = shopify.discountCodes.value.map((d) => d.code);
  const language = shopify.localization.language.value.isoCode;
  const [refusals, setRefusals] = useState<Refusal[]>([]);
  const [removing, setRemoving] = useState<string | null>(null);
  const key = `${email}|${phone}|${codes.join(",")}`;

  useEffect(() => {
    if (!APP_URL || !codes.length || (!email && !phone)) {
      setRefusals([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const token = await shopify.sessionToken.get();
        const res = await fetch(`${APP_URL}/api/checkout/check`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ codes, email, phone, language }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { refusals?: Refusal[] };
        if (!cancelled) setRefusals(data.refusals ?? []);
      } catch {
        // Network problems must never get in the buyer's way; the validation function still guards the order.
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!refusals.length) return null;

  const remove = async (code: string) => {
    setRemoving(code);
    const result = await shopify.applyDiscountCodeChange({ type: "removeDiscountCode", code });
    setRemoving(null);
    if (result.type === "success") setRefusals((r) => r.filter((x) => x.code !== code));
  };

  return (
    <s-stack gap="base">
      {refusals.map((r) => (
        <s-banner key={r.code} tone="critical">
          <s-stack gap="small">
            <s-text>{r.message}</s-text>
            <s-button
              variant="secondary"
              loading={removing === r.code}
              disabled={!shopify.instructions.value.discounts.canUpdateDiscountCodes}
              onClick={() => remove(r.code)}
            >
              {shopify.i18n.translate("remove")}
            </s-button>
          </s-stack>
        </s-banner>
      ))}
    </s-stack>
  );
}
