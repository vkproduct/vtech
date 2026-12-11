# Как запустить приложение «Заканчивающиеся остатки» (Low Stock Alerts)

## Что нужно один раз

1. **Аккаунт Shopify Partner** (бесплатно): https://partners.shopify.com/signup
2. **Магазин для разработки** (dev store): Partner Dashboard → Stores → Add store →
   Create development store, страна US, можно сразу с тестовыми товарами.
3. **Node.js 22.12+** и **Shopify CLI**: `npm install -g @shopify/cli@latest`
4. Склонировать репозиторий и установить зависимости:
   ```sh
   git clone https://github.com/vkproduct/vtech.git
   cd vtech/apps/low-stock
   npm install
   ```

## Подключить приложение к Partner-аккаунту

```sh
npm run config:link
```
CLI спросит «Create a new app?» → Yes, название `Low Stock Alerts`, и сам заполнит `client_id`.

**Важно:** приложение читает заказы (для прогноза продаж). В Partner Dashboard →
Apps → Low Stock Alerts → API access → **Protected customer data access** выберите
уровень 1 (без полей) и опишите цель: «sales velocity for stock forecast, no customer data stored».
Без этого Shopify не отдаст webhooks заказов.

## Запуск

```sh
npm run dev
```
Клавиша **P** открывает приложение в магазине → Install → экран подписки
(в dev store списание тестовое). Отключить экран подписки на время разработки:
`BILLING_DISABLED=true npm run dev`.

Почта: для отправки писем нужен SMTP (например SendGrid, Mailgun, Amazon SES).
Локально можно положить в `.env`: `SMTP_URL=smtps://user:pass@smtp.example.com:465`,
`MAIL_FROM="Low Stock Alerts <alerts@example.com>"`. Без них работают Slack и Telegram.

## Что проверить в магазине

1. У нескольких товаров включить Track quantity и поставить остаток 0, 3 и 50.
   В карточке указать **Cost per item** и Vendor (это поставщик).
2. Открыть приложение: через минуту в списке «Low stock» товары с 0 и 3 (порог по умолчанию 5).
3. Notifications → Slack: в Slack создать Incoming Webhook, вставить URL → **Send test message**.
   Telegram: @BotFather → /newbot → токен → написать боту → **Find chats** → Use → Save.
4. Поменять остаток товара в админке → через несколько секунд придёт одно сообщение;
   повторно о том же товаре не приходит, пока не сменится уровень (мало → нет → снова в наличии).
5. Thresholds: порог для коллекции/товара, `-1` исключает товар; режим «каждая локация».
6. Включить тихие часы на текущее время → изменить остаток → сообщение придёт одно, после окончания.
7. Сделать тестовый заказ → в списке появятся продажи в день, дни до конца, сколько дозаказать.
8. Download CSV → открыть в Excel (для испанского/португальского Excel формат «Semicolon»).

## Публикация (позже)

Постоянный хостинг (Fly.io, Render, Railway или VPS), переменные из README, cron каждые 15 минут
на `POST /api/cron` с `CRON_SECRET`, `npm run deploy`, заявка в App Store.
