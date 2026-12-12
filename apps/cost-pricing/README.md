# Cost Pricing — retail prices from cost (Shopify app)

Sets each variant's retail price from its **cost per item** using markup rules,
with US-style price endings (.99, …9.99, …90), a preview before anything
changes, a full change log with one-click undo, and optional automatic
repricing when costs change.

Russian setup guide: [SETUP.ru.md](./SETUP.ru.md).

## Features

| Spec item | Implementation |
| --- | --- |
| Rules: scope, cost range, markup %, fixed amount, rounding | `PricingRule` table. Scope: all products, collection, product type, vendor, product tag. Endings: none, .00, .99, .95, .49, …9, …9.99, …90, …99, …99.99, …990, …900, …999 or any custom ending |
| Order = priority, first match wins | Rules page with up/down arrows |
| Preview "cost → old price → new price" | `Preview price changes` builds a run in the background; table with paging |
| Apply with log, undo | Old price and compare-at price are stored exactly as Shopify returned them and written back on undo |
| Auto-recalculation on cost change, by cron or "on the way" | `inventory_items/create|update` webhooks, `POST /api/cron`, `npm run recalc`, and a rescan when the admin opens the app (at most hourly) |
| Settings: allow decrease, compare-at mode (keep / keep % / remove), exclusion tag | Settings page |
| Cost snapshot: first auto run only remembers costs | `CostSnapshot` table |
| Store currency, batches of 500 | Prices are computed in the store currency with exact integer math (0-decimal currencies such as CLP are supported); runs are logged and written 500 variants at a time, grouped per product via `productVariantsBulkUpdate` |
| Billing | Shopify Billing API, "Cost Pricing Pro", $9.99/30 days, 7-day trial (`PRO_PLAN_PRICE` to change) |
| i18n | English, Spanish, Portuguese (`app/locales`), picked from the admin user's language |

Formula: `price = ceil_to_cent(cost × (1 + markup/100)) + fixed`, then rounded **up**
to the nearest value ending in the chosen digits. Example from the spec:
cost 470, markup 50%, ending …90 → 705 → **790**.

## Layout

```
app/lib/money.ts             exact decimal math in minor units
app/lib/pricing.ts           pure engine: matching, markup, endings, compare-at
app/services/catalog.server  Admin GraphQL: read variants + cost, bulk price writes
app/services/jobs.server     preview / apply / undo / auto-scan / webhook jobs
app/routes/app._index        rules list
app/routes/app.rules.$id     rule editor
app/routes/app.runs.*        history, preview & log with undo
app/routes/app.settings      settings
app/routes/app.billing       subscription
app/routes/webhooks.*        inventory items, compliance, uninstall
app/routes/api.cron          external scheduler endpoint
scripts/recalc.ts            console command for cron
```

## Development

Requirements: Node 22.12+, [Shopify CLI](https://shopify.dev/docs/apps/tools/cli), a Shopify Partner account and a development store.

```sh
npm install
npm run config:link      # once: connect to your app in the Partner Dashboard
npm run dev              # tunnel + local server; press P to open the app
```

Checks:

```sh
npx prisma migrate deploy   # creates prisma/dev.sqlite for tests
npm test                    # engine + job pipeline tests
npm run typecheck && npm run lint && npm run build
```

Environment variables (production):

| Variable | Purpose |
| --- | --- |
| `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL`, `SCOPES` | Standard app credentials (`shopify app env show`) |
| `CRON_SECRET` | Bearer token for `POST /api/cron` |
| `BILLING_DISABLED=true` | Skip the subscription check (development only) |
| `BILLING_TEST=true` | Create test charges (default outside production) |
| `PRO_PLAN_PRICE` | Monthly price in USD, default 9.99 |

Cron: either call `curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<app>/api/cron`
hourly, or run `npm run recalc` (optionally `npm run recalc -- shop.myshopify.com`) on the
app server with the same environment.

## Notes and limits

- Jobs run inside the web process. Host the app as a single always-on instance
  (Fly.io, Render, Railway, a VPS); serverless platforms would cut long jobs.
  SQLite is fine for one instance; switch the Prisma provider to PostgreSQL
  for anything bigger.
- Cost per item lives on the inventory item; Shopify needs `read_inventory` to expose it.
- Markets/international pricing: prices are written in the store currency. Market
  price lists with fixed prices are not touched.
- Built from the official [Shopify React Router app template](https://github.com/Shopify/shopify-app-template-react-router);
  its docs cover deployment and troubleshooting.
