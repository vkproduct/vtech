# Promo Limits — per-customer limits for store promo codes (Shopify app)

Turns any ordinary Shopify discount code into a code that each customer can use a
limited number of times, recognized by **account, email or phone**, with optional
audience by customer tags and an optional **own discount**: percent off by
collection that skips items already on sale.

Russian setup guide: [SETUP.ru.md](./SETUP.ru.md).

## Features

| Spec item | Implementation |
| --- | --- |
| Enabled on a regular store coupon, created as usual | "Promo codes" page lists the store's code discounts; **Enable limits** attaches the app to one |
| Limit N orders per customer (default 1, 0 = unlimited) | `ManagedCoupon.usageLimit` |
| Customer = account, email or phone | Email: case, spaces and `+tag` ignored (Gmail dots too). Phone: E.164 for US/Canada and Latin America (national, `+`, `00`, trunk `0`, Mexico `+52 1`, Argentina `+54 9` all match) — `app/lib/identity.ts` |
| Cancelled and deleted orders don't count | `orders/create`, `orders/updated`, `orders/cancelled`, `orders/delete` webhooks keep `CouponUsage.active` current; an order edited to drop the code stops counting |
| Audience: everyone / only tagged / all except tagged | Customer tags ("customer categories"); guests have no tags |
| Own discount: order % + % per collection, 0% = none, skip sale items | Discount Function `extensions/promo-limits-discount` (product discount per line, first listed collection wins) |
| Check at checkout right after email/phone, no reload, "Remove code" button | Validation Function shows the message under the email/phone field on every plan; on Shopify Plus the checkout extension `extensions/promo-limits-checkout` also shows a banner with a **Remove promo code** button |
| Order with a used-up code can't be placed | Cart and Checkout Validation Function `extensions/promo-limits-validation` (validation errors always block checkout) |
| Backfill from existing orders when enabled | `orders(query: "discount_code:…")`, last 60 days with `read_orders` (all orders after Shopify grants `read_all_orders`) |
| Refusal log: who, when, code, reason | `Refusal` table, "Refusal log" page (filled by the checkout extension's check endpoint, deduplicated per 10 minutes) |
| Removing the app → coupon works with original parameters | Limit mode never touches the store discount. Own mode only renames its code (`-PAUSED-PL`) and deactivates it; **Turn off limits** restores code, title and status exactly. See "Limits" for uninstalling in own mode |
| Billing | Shopify Billing API, "Promo Limits Pro", $9.99/30 days, 7-day trial (`PRO_PLAN_PRICE` to change) |
| i18n | Admin: English, Spanish, Portuguese. Checkout messages: en/es/pt by the buyer's language |

## How the checkout knows who used a code

Functions can't call the app, so the app keeps everything they need in metafields:

- On each managed discount, `$app:promo-limits.config`: code, limit, audience, store
  calling code and a packed list of **8-hex FNV-1a hashes** of the identities
  (`c:<customer id>`, `e:<email>`, `p:<phone>`) that reached the limit. No personal
  data is stored in Shopify. Re-written after every relevant order webhook.
- On the validation, `$app:promo-limits.vars`: all audience tags in use (input variables for `hasTags`).
- On the app discount (own mode), `$app:promo-limits.discount` (percentages) and
  `$app:promo-limits.vars` (collection ids for `inCollections`).

The validation function reads `cart.discountApplications[].metafield`, so it only
reacts to discounts the app manages.

## Layout

```
app/lib/identity.ts             email/phone normalization, identity hashes (shared with functions)
app/lib/rules.ts                limit/audience verdict and buyer messages (shared with functions)
app/lib/usage.ts                order facts, usage counting, metafield configs
app/services/shopify-data.server  Admin GraphQL: discounts, metafields, orders, validation
app/services/coupons.server     enable, backfill, sync, own mode, restore
app/services/checkout.server    check endpoint logic + refusal log
app/routes/app._index           managed codes + enable on a store code
app/routes/app.coupons.$id      settings, usage log, turn off
app/routes/app.refusals         refusal log
app/routes/api.checkout.check   endpoint for the checkout extension (session token + CORS)
app/routes/webhooks.*           orders, compliance, uninstall
extensions/promo-limits-validation  Cart and Checkout Validation Function
extensions/promo-limits-discount    Discount Function (own discount)
extensions/promo-limits-checkout    Checkout UI extension (Plus): banner + Remove button
```

## Development

Requirements: Node 22.12+, [Shopify CLI](https://shopify.dev/docs/apps/tools/cli), a Shopify Partner account and a development store.

```sh
npm install
npm run config:link      # once: connect to your app in the Partner Dashboard
npm run dev              # tunnel + local server + functions; press P to open the app
```

Checks:

```sh
npx prisma migrate deploy   # creates prisma/dev.sqlite for tests
npm test                    # normalization, both functions, end-to-end service tests
npm run typecheck && npm run lint && npm run build
npx tsc -p extensions/promo-limits-checkout
```

Before deploying, set `APP_URL` in `extensions/promo-limits-checkout/src/config.ts`
to the app's public URL (the extension calls `/api/checkout/check`).

Environment variables (production):

| Variable | Purpose |
| --- | --- |
| `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL`, `SCOPES` | Standard app credentials (`shopify app env show`) |
| `BILLING_DISABLED=true` | Skip the subscription check (development only) |
| `BILLING_TEST=true` | Create test charges (default outside production) |
| `PRO_PLAN_PRICE` | Monthly price in USD, default 9.99 |

## Limits

- **Protected customer data**: order webhooks with email/phone need approval for
  name, email and phone in the Partner Dashboard (App setup → Protected customer data).
- **Refusal log on non-Plus stores**: the validation function blocks the order but
  can't report back, and checkout UI extensions on the information step need
  Shopify Plus, so refusals are logged only on Plus stores.
- **Own mode and uninstalling**: Shopify deletes app discounts on uninstall, but the
  app can no longer edit the paused store discount. Turn limits off before
  uninstalling; otherwise rename the code back in Discounts (the title says
  "paused by Promo Limits, code …") or reinstall: the app shows paused codes with a
  **Restore** button.
- **"Categories with subcategories"**: Shopify collections are flat; list each
  collection you want. The first listed collection that contains the product wins.
- **Fractional quantities** don't exist in Shopify; percentages apply per line.
- The packed hash list holds about 7,500 identities per code (function input size);
  beyond that the admin shows a warning.
- Hash collisions (32-bit) can wrongly refuse about 1 buyer in 500,000 when 10,000
  identities are stored.
