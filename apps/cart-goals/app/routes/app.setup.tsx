import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { useT } from "../lib/i18n";
import { themeEditorLinks } from "../lib/links";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  // eslint-disable-next-line no-undef
  return themeEditorLinks(session.shop, process.env.SHOPIFY_API_KEY || "");
};

export default function SetupPage() {
  const links = useLoaderData<typeof loader>();
  const t = useT();
  return (
    <s-page heading={t("setup.title")}>
      <s-section heading={t("setup.step1Title")}>
        <s-stack gap="base">
          <s-paragraph>{t("setup.step1")}</s-paragraph>
          <s-button variant="primary" href={links.embed} target="_blank">
            {t("setup.step1Button")}
          </s-button>
        </s-stack>
      </s-section>
      <s-section heading={t("setup.step2Title")}>
        <s-stack gap="base">
          <s-paragraph>{t("setup.step2")}</s-paragraph>
          <s-stack direction="inline" gap="base">
            <s-button href={links.productBlock} target="_blank">
              {t("setup.step2Product")}
            </s-button>
            <s-button href={links.cartBlock} target="_blank">
              {t("setup.step2Cart")}
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>
      <s-section heading={t("setup.step3Title")}>
        <s-stack gap="base">
          <s-paragraph>{t("setup.step3")}</s-paragraph>
          <s-button href={links.shipping} target="_blank">
            {t("setup.step3Button")}
          </s-button>
        </s-stack>
      </s-section>
      <s-section slot="aside" heading={t("setup.checkoutTitle")}>
        <s-paragraph>{t("setup.checkout")}</s-paragraph>
      </s-section>
      <s-section slot="aside" heading={t("setup.currencyTitle")}>
        <s-paragraph>{t("setup.currency")}</s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
