# Cart Goals — free shipping, discount and gift goals (Shopify app)

A live progress bar in the cart, the cart drawer and on product pages that tells the
customer how much is left to free shipping, a discount or a free gift (up to 3 goals),
and a Shopify Discount Function that applies the reached discount and gift automatically,
in every currency the store sells in.

Russian setup guide: [SETUP.ru.md](./SETUP.ru.md).

## Features

| Spec item | Implementation |
| --- | --- |
| Up to 3 goals: amount, reward (free shipping / % discount / gift / other), goal and reward names | `app._index` editor, `app/lib/config.ts` (one normalized JSON document per shop) |
| Bar with texts for none / some / all reached, empty-cart text on product pages, labels under the bar | `extensions/cart-goals-theme/assets/cart-goals.js` (pure core + storefront runtime) |
| Cart page (top of page or before a CSS selector), cart drawer, product page next to add-to-cart | App embed `cart-goals-embed` places the bar automatically; app block `cart-goals-bar` for a manual spot |
| Live update on quantity change, removal, discount code | The script watches the theme's Ajax Cart API calls (`/cart/add|change|update|clear`, `/discount/`) and re-reads `/cart.js`; it also re-inserts the bar when a theme re-renders its drawer |
| Base: subtotal before discounts or after the store's discounts, never after our own | `cartBase()` in the widget; one unit of a gift is always left out so it can't count towards its own goal |
| Discount of the highest reached goal, optional rounding to whole units, not duplicated | Discount Function `extensions/cart-goals-discount`: one order-discount candidate (highest %), fixed amount when rounding is on |
| Free gift | 100% off one unit of the gift variant; the widget adds it to the cart when the goal is reached and removes it below the goal (a customer's own removal is respected) |
| Free shipping only announced | Default. A warning in the admin links to Shipping settings. Optional: apply it through the discount (delivery target) |
| Multi-currency | Goals in the shop currency; the widget converts with `Shopify.currency.rate`, the function with `presentmentCurrencyRate`; texts in the customer's currency |
| Appearance: font, size, weight, italic, bold amounts, alignment, colors, radius (0 allowed) | Admin with live preview using the same renderer as the storefront |
| CSS versioning | Theme app extension assets are served by Shopify's CDN with a version in the URL |
| Billing | Shopify Billing API, "Cart Goals Pro", $6.99/30 days, 7-day trial (`PRO_PLAN_PRICE` to change) |
| i18n | Admin in English, Spanish, Portuguese; default texts in the admin's language |

Checkout: the bar is shown in the online store. Blocks inside Shopify's checkout pages
(Checkout UI extensions) are only available on Shopify Plus, so they are not part of this
version; the discount and the gift work in every checkout.

## How it fits together

```
admin (app._index) ──save──> ShopConfig (SQLite)
          │
          └─ sync.server ──> app-data metafield  cart_goals.config      ──> theme app extension (Liquid + cart-goals.js)
                         └─> automatic app discount + metafield
                              $app:cart-goals.function-configuration   ──> Discount Function (order, product, delivery)
```

## Layout

```
app/lib/config.ts                         config model, defaults, normalization, function/storefront subsets
app/lib/widget.ts                         typed access to the storefront core (admin preview, tests)
app/services/sync.server.ts               metafields + automatic discount (create / update / re-create / (de)activate)
app/routes/app._index.tsx                 goals, discount, texts, appearance, placement, live preview
app/routes/app.setup.tsx                  theme editor deep links, shipping and checkout notes
app/routes/app.billing.tsx                subscription
extensions/cart-goals-theme/              app embed, app block, cart-goals.js, cart-goals.css
extensions/cart-goals-discount/           Discount Function (JavaScript), tests in tests/
```

## Development

Requirements: Node 22.12+, [Shopify CLI](https://shopify.dev/docs/apps/tools/cli), a Shopify Partner account and a development store.

```sh
npm install
npm run config:link      # once: connect to your app in the Partner Dashboard
npm run dev              # tunnel + local server + extensions; press P to open the app
```

Checks:

```sh
npx prisma migrate deploy
npm test                    # config, widget core, Discount Function, Shopify sync
npm run typecheck && npm run lint && npm run build
```

Environment variables (production):

| Variable | Purpose |
| --- | --- |
| `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL`, `SCOPES` | Standard app credentials (`shopify app env show`) |
| `BILLING_DISABLED=true` | Skip the subscription check (development only) |
| `BILLING_TEST=true` | Create test charges (default outside production) |
| `PRO_PLAN_PRICE` | Monthly price in USD, default 6.99 |

## Notes and limits

- Discount Functions run side by side and can't see other discounts, so the automatic
  discount always checks the goals against the items subtotal. The "after store discounts"
  base changes what the bar shows; the admin explains this next to the setting.
- The gift is identified by its variant: if a customer buys the gift product on purpose,
  one unit of it is free once the goal is reached.
- Themes that render the cart page without the Ajax API get a page reload after the gift is
  added or removed; drawers are told to refresh with the `cart:refresh` event.
- Built from the official [Shopify React Router app template](https://github.com/Shopify/shopify-app-template-react-router).
