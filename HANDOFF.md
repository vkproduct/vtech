# Developer handoff: four Shopify apps (vtech)

Audience: the Shopify developer taking over this repository.
Status date: 19 December 2026.

This document explains **what each app does and how it works inside**, what has and has
not been verified, and what we expect from you first. Per-app details live in each app's
`README.md` (English) and `SETUP.ru.md` (Russian). The project-wide log is `PROJECT.md`
(Russian, on the `claude/project-thread-t4z8wt` branch).

---

## 1. Product context

- Paid subscription apps for Shopify merchants in the **US and Latin America**.
- Admin UI languages: English, Spanish, Portuguese (picked from the admin user's locale).
- All math runs in the **store currency**, including zero-decimal currencies (CLP, COP…).
- App prices in USD, Shopify Billing API, 30-day recurring, 7-day trial.
- Later the same four products will be ported to WooCommerce, BigCommerce and Wix, so keep
  pure business logic (`app/lib/*`) free of Shopify calls where possible.

| # | App | Folder | Branch | PR | Price |
|---|---|---|---|---|---|
| 4 | Cost Pricing: retail price from cost | `apps/cost-pricing` | `claude/project-thread-t4z8wt` | #1 | $9.99 |
| 3 | Promo Limits: per-customer promo code limits | `apps/promo-limits` | `claude/project-thread-8uhhyq` | #2 | $9.99 |
| 1 | Cart Goals: free shipping / discount / gift progress bar | `apps/cart-goals` | `claude/project-thread-pkaqa7` | #3 | $6.99 |
| 2 | Low Stock Alerts: alerts, forecast, reorder lists | `apps/low-stock` | `claude/project-thread-xokye1` | #4 | $9.99 |

## 2. Current state (read this first)

- All four PRs are **open, not merged**. `main` holds only a README.
- CI (lint, typecheck, Vitest, build) is green on every PR: 18 / 28 / 39 / 33 tests.
- **No app has been run in a real Shopify store yet.** The code was written in an
  environment without access to Shopify's CDN, so the admin UI (Polaris web components,
  App Bridge) and the storefront widget have never been rendered. Expect UI bugs on first run.
  Business logic is covered by unit tests and end-to-end tests with a mocked Admin API.
- No `client_id` is set: apps are not linked to a Partner organization yet.
- No hosting, no production database, no App Store listings.

## 3. Common architecture

Every app is an independent project generated from the official
[Shopify React Router app template](https://github.com/Shopify/shopify-app-template-react-router):
its own `package.json`, `shopify.app.toml`, Prisma schema, Dockerfile and CI workflow
(`.github/workflows/<app>.yml`).

| Layer | Choice |
|---|---|
| Server + admin | React Router 7 (SSR), Node 22.12+ |
| Admin UI | Polaris web components (`s-page`, `s-table`, …), App Bridge, embedded |
| Shopify API | Admin GraphQL `2026-10` |
| Storage | Prisma + SQLite (one instance); switch `provider` to PostgreSQL to scale |
| Checkout logic | Shopify Functions (Discount, Cart & Checkout Validation) |
| Storefront | Theme app extension (Cart Goals only) |
| Billing | Billing API; `BILLING_DISABLED=true` skips it in dev, `BILLING_TEST=true` makes test charges |
| i18n | `app/locales/{en,es,pt}.json` |
| Tests | Vitest: pure engines + service tests with a fake Admin API |

Conventions shared by all apps:

- **Pure engine / service split.** `app/lib/*` holds pure, tested logic. `app/services/*.server.ts`
  talks to Shopify and Prisma. Routes are thin.
- **Background jobs run inside the web process** (no queue). Host each app as **one always-on
  instance** (Fly.io, Render, Railway, VPS). Serverless will cut long jobs. If you want a queue
  (BullMQ, etc.) that is a welcome improvement, but discuss first.
- **Cron**: apps with periodic work expose `POST /api/cron` guarded by
  `Authorization: Bearer $CRON_SECRET`, plus a console script.
- **Compliance webhooks** (`customers/data_request`, `customers/redact`, `shop/redact`) are
  implemented everywhere; `shop/redact` and `app/uninstalled` delete the shop's data.
- **Money** is integer minor units; never floats.

---

## 4. App #4: Cost Pricing (`apps/cost-pricing`)

**Merchant problem.** Retail price should follow the purchase cost by a markup formula,
end in a "nice" number and update by itself when the cost changes.

### Mechanics

1. **Rules** (`PricingRule`). Each rule has:
   - scope: all products / collection / product type / vendor / product tag;
   - cost range "from – to" (inclusive, optional);
   - markup %, fixed add-on amount;
   - price ending: none, `.00`, `.99`, `.95`, `.49`, `…9`, `…9.99`, `…90`, `…99`, `…99.99`,
     `…990`, `…900`, `…999` or custom.
   Rules are ordered; **the first matching rule wins** (up/down arrows in the list).
2. **Formula** (`app/lib/pricing.ts`, `money.ts`):
   `price = ceil_to_cent(cost × (1 + markup/100)) + fixed`, then rounded **up** to the next
   value with the chosen ending. Spec example: cost 470, markup 50 %, ending `…90` → 705 → **790**.
3. **Settings** (`ShopSettings`): allow price decreases or not; compare-at price mode
   (leave as is / keep the same % discount / remove); exclusion tag (default `manual-price`).
4. **Preview → apply → undo** (`PricingRun`, `PriceChange`):
   - Preview builds a run in the background: for every variant with a cost, "cost → current
     price → new price", paged table.
   - Apply writes via `productVariantsBulkUpdate`, grouped by product, 500 variants per batch.
   - Every change stores the old price and compare-at **exactly as Shopify returned them**;
     undo writes them back byte for byte.
5. **Auto repricing** (`CostSnapshot`):
   - The first auto run only remembers costs; later runs reprice variants whose cost changed.
   - Triggers: `inventory_items/create|update` webhooks, `POST /api/cron` (hourly),
     `npm run recalc [shop]`, and a rescan when the admin opens the app (at most hourly).

**Scopes:** `read_products, write_products, read_inventory` (cost lives on the inventory item).
**Env:** `CRON_SECRET`, `PRO_PLAN_PRICE`.
**Key files:** `app/lib/pricing.ts`, `app/services/catalog.server.ts`, `app/services/jobs.server.ts`,
`app/routes/app.rules.$id.tsx`, `app/routes/app.runs.*`.
**Limits:** Markets price lists with fixed prices are not touched; prices are written in the store currency.

---

## 5. App #3: Promo Limits (`apps/promo-limits`)

**Merchant problem.** One shared promo code (e.g. `WELCOME10`) that each customer may use
only N times, even if they check out as a guest with a different spelling of their email.

### Mechanics

1. **Enable on an existing store code.** The "Promo codes" page lists the store's code
   discounts; *Enable limits* creates a `ManagedCoupon` (limit N, default 1, 0 = unlimited).
2. **Identity** (`app/lib/identity.ts`, shared with the functions). A buyer is matched by any of:
   - customer account id;
   - email, normalized: lowercase, trimmed, `+tag` removed, Gmail dots removed;
   - phone, normalized to E.164 for US/Canada and Latin America (national format, `+`, `00`,
     trunk `0`, Mexico `+52 1`, Argentina `+54 9` all collapse to one value).
3. **Usage log** (`CouponUsage`). Fed by `orders/create|updated|cancelled|delete` webhooks.
   Cancelled/deleted orders and orders edited to drop the code stop counting. On enable, a
   **backfill** reads orders with that code (60 days; all history once `read_all_orders` is granted).
4. **How checkout knows** (functions can't call the app):
   - On each managed discount the app writes metafield `$app:promo-limits.config`: code,
     limit, audience, store calling code and a packed list of **8-hex FNV-1a hashes** of
     identities that reached the limit (`c:<id>`, `e:<email>`, `p:<phone>`). No PII in Shopify.
     Rewritten after every relevant order webhook. Capacity ≈ 7,500 identities per code.
   - **Cart & Checkout Validation Function** (`extensions/promo-limits-validation`) hashes the
     buyer's identities and blocks checkout with a message under the email/phone field,
     without reload. Works on every plan.
   - On **Shopify Plus** a Checkout UI extension (`extensions/promo-limits-checkout`) shows a
     banner with a *Remove promo code* button and calls `/api/checkout/check` (session token +
     CORS), which also fills the **refusal log** (`Refusal`). Non-Plus stores get no refusal log.
5. **Audience**: everyone / only customers with tags / everyone except tags (guests have no tags).
   Tags are passed to the function via `$app:promo-limits.vars` (`hasTags` input variables).
6. **"Own discount" mode** (optional): order % + % per collection, 0 % = none, items already on
   sale (compare-at > price) excluded. Implementation: the original store discount is paused
   (code renamed to `<CODE>-PAUSED-PL`, deactivated) and an **app discount** with the same code
   is created, backed by the Discount Function `extensions/promo-limits-discount`
   (first listed collection that contains the product wins).
7. **Turn off** restores the original code, title and status exactly. If the app is uninstalled
   while in own mode, the store discount stays paused (documented; reinstall shows *Restore*).

**Scopes:** `read_discounts, write_discounts, read_orders, read_customers, write_validations`.
**Partner Dashboard:** request **Protected customer data** (name, email, phone).
**Before deploy:** set `APP_URL` in `extensions/promo-limits-checkout/src/config.ts`.
**Key files:** `app/lib/identity.ts`, `app/lib/rules.ts`, `app/lib/usage.ts`,
`app/services/coupons.server.ts`, `app/services/checkout.server.ts`, the three extensions.

---

## 6. App #1: Cart Goals (`apps/cart-goals`)

**Merchant problem.** Raise average order value: show "$12 left to free shipping / 10 % off /
a free gift" and actually grant the reward when reached.

### Mechanics

1. **Config** (`ShopConfig`, one normalized JSON per shop, `app/lib/config.ts`): up to **3 goals**,
   each with amount (shop currency), reward type (free shipping / % discount / gift variant /
   other), goal and reward names; texts for none / some / all reached, empty-cart text,
   labels under the bar; appearance (font, size, weight, colors, alignment, radius); base
   (subtotal before discounts or after store discounts); rounding of the discount.
2. **Sync** (`app/services/sync.server.ts`) on save:
   - storefront subset → app-data metafield `cart_goals.config`, read by the theme extension in Liquid;
   - function subset → an **automatic app discount** + metafield
     `$app:cart-goals.function-configuration`. The discount is created, updated, re-created if
     deleted, and (de)activated.
3. **Storefront** (`extensions/cart-goals-theme`):
   - **App embed** `cart-goals-embed` auto-places the bar on the cart page, in the cart drawer
     and next to add-to-cart on product pages; **app block** `cart-goals-bar` for manual placement.
   - `assets/cart-goals.js` = pure core (also used by the admin live preview and tests via
     `globalThis.CartGoalsCore`) + runtime that watches the theme's Ajax Cart API calls
     (`/cart/add|change|update|clear`, `/discount/`), re-reads `/cart.js` and re-inserts the bar
     when the theme re-renders its drawer.
   - Gift: when its goal is reached the script adds the gift variant; below the goal it removes
     it; a customer's own removal is respected. One unit of the gift never counts toward its own goal.
   - Multi-currency: converts with `Shopify.currency.rate`; texts in the buyer's currency.
4. **Discount Function** (`extensions/cart-goals-discount`, JavaScript): one order-discount
   candidate for the highest reached % goal (fixed amount when rounding is on), 100 % off one
   unit of the gift variant, optional free-shipping delivery discount. Converts thresholds with
   `presentmentCurrencyRate`. Functions can't see other discounts, so the function always
   compares against the items subtotal.
5. **Free shipping** is only *announced* by default; the admin warns and links to Shipping
   settings. Optionally it can be applied via the delivery target.

**Scopes:** `read_products, write_discounts`.
**Not built:** bar inside checkout pages (Checkout UI extensions on info/shipping steps are Plus-only).
**Key files:** `app/lib/config.ts`, `app/services/sync.server.ts`, `app/routes/app._index.tsx`,
`extensions/cart-goals-theme/assets/cart-goals.js`, `extensions/cart-goals-discount/src/*`.
**Watch for:** App Store storefront performance review (script size, Lighthouse impact) and
theme compatibility (Dawn and other OS 2.0 themes; drawers get a `cart:refresh` event).

---

## 7. App #2: Low Stock Alerts (`apps/low-stock`)

**Merchant problem.** Know an item is running out while there is still time to reorder, and
get a reorder list grouped by supplier.

### Mechanics

1. **Thresholds** (`ThresholdRule`, `LocationSetting`, `ShopSettings`): in units (decimals
   accepted), priority **variant → product → collection → location → general**; with several
   collections the highest wins; `-1` excludes. Plus an optional **days-of-sales** threshold
   (flag items lasting fewer than N days at the current rate).
2. **Locations**: choose which count; "total" mode or "each location separately"; draft and
   archived products skipped.
3. **State machine** (`StockState`, `AlertEvent`): each item has a level (ok / low / out). Only a
   level change creates an event, so one alert per crossing; optional "back in stock".
4. **Notifications** (`app/services/notify.server.ts`, `channels.server.ts`): outbox per
   recipient. Channels: email (SMTP, several addresses), Slack incoming webhooks, Telegram
   (chats, groups, forum topics `chatId:topicId`, channels; `migrate_to_chat_id` handled).
   Failed recipients retried after 15 minutes; delivered ones are not repeated; last error
   shown in the admin. **Quiet hours** hold alerts and send one combined message afterwards.
   **Daily digest** after a chosen hour in the store time zone, retried the same day.
5. **Forecast** (`app/lib/stock.ts`): sales ledger (`SaleLine`) from `orders/*` webhooks + 60-day
   backfill on install. Per day = sales / period (1–365 days); days left; reorder = per day ×
   days to cover − stock, at least back above threshold, rounded up to the **case pack**;
   reorder cost from `inventoryItem.unitCost`. Turnover from end-of-day snapshots (`StockDaily`),
   because the API has no stock movement journal.
6. **Supplier**: vendor, or a metafield `namespace.key` (variant first, then product). Report,
   digest and CSV grouped by supplier with totals.
7. **Report page**: search, filters, inline own threshold, *Check & send*, *Send digest*,
   *Test message*, CSV (all / one supplier; UTF-8 BOM, formula-injection safe, comma or
   semicolon format), counter in the nav.
8. **Check triggers**: `inventory_levels/update` and `orders/create` webhooks (affected items,
   debounced), app open (full check at most every 15 min), `POST /api/cron` every 15 min
   (full check every `CHECK_INTERVAL_MINUTES`, default 60), `npm run check`. Per-shop lock.

**Scopes:** `read_products, read_inventory, read_locations, read_orders`.
**Partner Dashboard:** Protected customer data, level 1 (no fields). Stores only order id, variant, qty.
**Env:** `SMTP_URL`, `MAIL_FROM`, `CRON_SECRET`, `CHECK_INTERVAL_MINUTES`.
**Not built:** WhatsApp (needs a Meta Business account per merchant).

---

## 8. Running locally

```sh
cd apps/<app>
npm install
npm run config:link              # links to an app in OUR Partner organization (see §10)
BILLING_DISABLED=true npm run dev  # tunnel + server + extensions; press P to open
```

Checks (same as CI):

```sh
npx prisma migrate deploy
npm test
npm run typecheck && npm run lint && npm run build
```

Production: see `PROJECT.md` §11 and each README (env vars, Dockerfile, `npm run deploy`,
cron with `curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron`).

## 9. What we expect first (milestones)

1. **Review** the four PRs and the architecture; send questions and a list of concerns.
2. **Run each app in our development store** from its PR branch; fix UI/runtime bugs.
   Acceptance checks are in `PROJECT.md` §13, for example:
   - Cost Pricing: 50 % + `…90` turns cost 470 into 790; preview → apply → undo restores prices;
     `manual-price` tag untouched; changing Cost per item reprices.
   - Promo Limits: second order with `Ivan+sale@…` is blocked; after cancelling the first order
     the code works again; "own discount" skips sale items; turning off restores the code.
   - Cart Goals: below / exactly at / above each threshold; discount not doubled; gift added and
     removed; second currency.
   - Low Stock: threshold and zero send one message each; quiet hours → one message after;
     Telegram/Slack/email tests; CSV opens in Excel with accents intact.
   - All: subscription screen, es/pt UI, uninstall cleans data.
3. **Merge** PRs into `main` (order #1 → #2 → #3 → #4; each adds one row to the root README
   table, so resolve that one-line conflict by keeping all rows) and make `main` the default branch.
4. **Deploy** to production hosting under our accounts, set env vars and cron, `npm run deploy`.
5. **App Store submission**: listing texts en/es/pt, screenshots, privacy policy, Protected
   customer data justifications, review fixes.

## 10. Working rules

- Work in feature branches and open PRs into `main`; keep CI green; add tests with fixes.
- Apps, dev stores and hosting are created **in our Partner organization and our accounts**;
  you get access as a team member. Do not create the apps in your own Partner org.
- Secrets never go into the repo or chat; use `.env` locally (gitignored) and the hosting's secret store.
- Keep `PROJECT.md` (status table, changelog) and each app's README up to date.
- Keep the pure logic in `app/lib` platform-neutral: it will be reused for WooCommerce.
