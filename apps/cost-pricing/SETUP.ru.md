# Как запустить приложение «Цены от закупки» (Cost Pricing)

## Что нужно один раз

1. **Аккаунт Shopify Partner** (бесплатно): https://partners.shopify.com/signup
2. **Магазин для разработки** (dev store, бесплатно): Partner Dashboard → Stores → Add store →
   Create development store. Выберите «Create a store to test and build», страна US, можно
   сразу с тестовыми товарами.
3. **Node.js 22.12+** и **Shopify CLI**: `npm install -g @shopify/cli@latest`
4. Склонировать репозиторий и установить зависимости:
   ```sh
   git clone https://github.com/vkproduct/vtech.git
   cd vtech/apps/cost-pricing
   npm install
   ```

## Подключить приложение к Partner-аккаунту

```sh
npm run config:link
```
CLI откроет браузер для входа, спросит «Create a new app?» → Yes, название `Cost Pricing`.
Он сам заполнит `client_id` в `shopify.app.toml`. Этот файл можно закоммитить.

## Запуск

```sh
npm run dev
```
CLI поднимет туннель, спросит, в каком dev store устанавливать, и покажет ссылку
(клавиша **P**). Откройте её, нажмите Install. Откроется экран подписки:
в dev store списание тестовое, денег не берут.

Чтобы на время разработки отключить экран подписки: `BILLING_DISABLED=true npm run dev`.

## Что проверить в магазине

1. В нескольких товарах указать **Cost per item** (карточка товара → Pricing).
2. В приложении: Add rule → All products, markup 50 %, rounding …90 → Save.
3. Preview price changes → посмотреть таблицу → Apply.
4. History → открыть запуск → Undo: цены вернутся точь-в-точь.
5. Settings → включить автопересчёт → поменять cost у товара → через несколько секунд
   цена пересчитается сама, запись появится в History.
6. Товару поставить тег `manual-price` → он не меняется ни вручную, ни автоматически.

## Публикация (позже)

Нужен постоянный хостинг (Fly.io, Render, Railway или VPS), переменные окружения из README,
`npm run deploy` для выгрузки конфигурации, затем заявка в App Store в Partner Dashboard.
