/** Theme editor deep links: https://shopify.dev/docs/apps/build/online-store/theme-app-extensions/configuration#deep-linking */
export function themeEditorLinks(shop: string, apiKey: string) {
  const base = `https://${shop}/admin/themes/current/editor`;
  return {
    embed: `${base}?context=apps&template=index&activateAppId=${apiKey}/cart-goals-embed`,
    productBlock: `${base}?template=product&addAppBlockId=${apiKey}/cart-goals-bar&target=mainSection`,
    cartBlock: `${base}?template=cart&addAppBlockId=${apiKey}/cart-goals-bar&target=mainSection`,
    shipping: `https://${shop}/admin/settings/shipping`,
  };
}
