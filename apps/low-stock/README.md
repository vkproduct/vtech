# Low Stock Alerts — running-out alerts, forecast and reorder lists (Shopify app)

Tells the merchant that an item is running out while there is still time to reorder,
and suggests how much to order from which supplier. Alerts by email, Slack and
(optionally) Telegram, with quiet hours, a daily digest and per-recipient retries.

Russian setup guide: [SETUP.ru.md](./SETUP.ru.md).

## Features (spec #2 adapted to Shopify)

| Spec item | Implementation |
| --- | --- |
| Thresholds in units (decimals allowed): general, category, product, `-1` excludes; priority product → category → warehouse → general | `ThresholdRule` (variant, product, collection) + `LocationSetting.threshold` + general threshold. Priority **variant → product → collection → location → general**; with several collections the highest wins. Thresholds accept `0.5` / `0,5` |
| Threshold in days of sales | `daysThreshold`: flag items whose stock lasts fewer than N days at the current sales rate (reason "forecast") |
| Warehouses: which to count, sum or each separately, skip hidden | Shopify **locations**: choose counted locations, "total" or "each location" mode, location threshold; draft/archived products skipped by default |
| Alerts at threshold and at zero, once per event; back in stock; daily digest at an hour; quiet hours | `StockState` keeps each item's level (low / out); only a level change creates an `AlertEvent`. "Back in stock" optional. Digest after the chosen hour in the **store time zone**. Quiet hours hold alerts and send them as one message afterwards |
| Channels: email (several), Telegram (chat, group, topic, channel; several); supergroup migration | Email (SMTP, several addresses), **Slack** incoming webhooks (several), Telegram (chats, groups, forum topics `chatId:topicId`, channels; `migrate_to_chat_id` saved automatically). WhatsApp is not included: it needs a Meta Business account per merchant |
| Reliability: retry in 15 minutes, last error shown, missed digest repeated | Each recipient is tracked separately; failed ones are retried after 15 minutes, delivered ones are not repeated. Last error on the Low stock and Notifications pages. Digest retried the same day until all recipients got it |
| Forecast: sales for 1–365 days, per day, days left, reorder for N days rounded up to the quantity step, reorder cost at purchase price | Sales ledger from `orders/*` webhooks + 60-day backfill on install. Reorder = per day × days to cover − stock, at least back above the threshold, rounded up to the **case pack** (per product/variant). Cost from `inventoryItem.unitCost` |
| Turnover: average stock ÷ sales per day, number of turns | Shopify has no stock movement journal in the API, so the app stores the end-of-day stock per item (`StockDaily`) and averages it over the period |
| Supplier from a product attribute; grouping with totals | Vendor, or a metafield (`namespace.key`, variant first, then product). List, digest and CSV grouped by supplier with reorder totals |
| Report page: search, status/supplier filters, own threshold in the table, Check & send, Send digest, Test message, CSV (all / one supplier), menu counter | `app/routes/app._index.tsx`, `app.export.tsx`; the nav item shows the number of flagged items |
| Telegram setup: steps, "Find chats", "Send test" before saving with a result per recipient | Notifications page; the test uses the values on screen, unsaved |
| Check triggers: after orders, "on the way", cron, button | `inventory_levels/update` and `orders/create` webhooks (affected items only, debounced), app open (full check at most every 15 min), `POST /api/cron`, `npm run check`, button |
| CSV opens in Excel without breaking accents, values are never formulas | UTF-8 BOM, CRLF, text starting with `= + - @ tab CR` prefixed with `'`; comma format (US) or semicolon with decimal comma (Spanish/Portuguese Excel) |

Shopify stock is counted in whole units, so a product sold by weight should be tracked in its
smallest sold unit (e.g. 100 g); fractional thresholds still work.

## Layout

```
app/lib/stock.ts             thresholds, levels, alert transitions, forecast, turnover
app/lib/schedule.ts          store time zone, quiet hours, digest timing, retry pause
app/lib/csv.ts, report.ts    report filters / supplier groups, Excel-safe CSV
app/lib/messages.ts          alert and digest texts (en/es/pt)
app/services/catalog.server  Admin GraphQL: shop, locations, variants + stock, orders
app/services/check.server    the stock check, per-shop lock, webhook debounce, cron tick
app/services/notify.server   outbox, per-recipient delivery and retry, digest, test
app/services/channels.server email (SMTP), Slack, Telegram
app/services/sales.server    sales ledger and backfill
app/routes/app._index        Low stock report
app/routes/app.settings      thresholds, locations, collections/products, forecast
app/routes/app.notifications channels, schedule, Telegram helper
app/routes/app.export        CSV download
app/routes/webhooks.*        inventory levels, orders, compliance, uninstall
app/routes/api.cron          external scheduler endpoint
scripts/check.ts             console command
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
npm test                    # logic + end-to-end check/notification tests
npm run typecheck && npm run lint && npm run build
```

Environment variables (production):

| Variable | Purpose |
| --- | --- |
| `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL`, `SCOPES` | Standard app credentials (`shopify app env show`) |
| `SMTP_URL`, `MAIL_FROM` | Outgoing email, e.g. `smtps://apikey:KEY@smtp.sendgrid.net:465` and `Low Stock Alerts <alerts@yourdomain.com>` |
| `CRON_SECRET` | Bearer token for `POST /api/cron` |
| `CHECK_INTERVAL_MINUTES` | Full check from cron when the last one is older than this, default 60 |
| `BILLING_DISABLED=true` | Skip the subscription check (development only) |
| `BILLING_TEST=true` | Create test charges (default outside production) |
| `PRO_PLAN_PRICE` | Monthly price in USD, default 9.99 |

Cron: call `curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<app>/api/cron`
every 15 minutes (delivers held alerts and the digest; full stock check hourly), or run
`npm run check` on the app server.

## Notes and limits

- `orders/*` webhooks need **Protected customer data access** (level 1, no fields) in the
  Partner Dashboard. The app stores only order id, variant and quantity, no customer data.
- Without `read_all_orders` Shopify returns the last 60 days of orders, so the backfill covers
  at most 60 days; longer periods fill up from webhooks over time.
- In "each location" mode the days-of-sales rule and the forecast use the store's total sales.
- Checks run inside the web process. Host the app as a single always-on instance
  (Fly.io, Render, Railway, a VPS). SQLite is fine for one instance; switch the Prisma provider
  to PostgreSQL for anything bigger.
- Built from the official [Shopify React Router app template](https://github.com/Shopify/shopify-app-template-react-router).
