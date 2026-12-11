-- CreateTable
CREATE TABLE "ShopSettings" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "shopName" TEXT NOT NULL DEFAULT '',
    "defaultThreshold" TEXT NOT NULL DEFAULT '5',
    "daysThreshold" INTEGER NOT NULL DEFAULT 0,
    "locationMode" TEXT NOT NULL DEFAULT 'sum',
    "skipInactive" BOOLEAN NOT NULL DEFAULT true,
    "periodDays" INTEGER NOT NULL DEFAULT 30,
    "coverDays" INTEGER NOT NULL DEFAULT 30,
    "supplierSource" TEXT NOT NULL DEFAULT 'vendor',
    "supplierMetafield" TEXT NOT NULL DEFAULT 'custom.supplier',
    "notifyLow" BOOLEAN NOT NULL DEFAULT true,
    "notifyOut" BOOLEAN NOT NULL DEFAULT true,
    "notifyBack" BOOLEAN NOT NULL DEFAULT false,
    "digestEnabled" BOOLEAN NOT NULL DEFAULT true,
    "digestHour" INTEGER NOT NULL DEFAULT 8,
    "quietEnabled" BOOLEAN NOT NULL DEFAULT false,
    "quietStart" INTEGER NOT NULL DEFAULT 21,
    "quietEnd" INTEGER NOT NULL DEFAULT 8,
    "emailEnabled" BOOLEAN NOT NULL DEFAULT false,
    "emails" TEXT NOT NULL DEFAULT '',
    "slackEnabled" BOOLEAN NOT NULL DEFAULT false,
    "slackWebhooks" TEXT NOT NULL DEFAULT '',
    "telegramEnabled" BOOLEAN NOT NULL DEFAULT false,
    "telegramToken" TEXT NOT NULL DEFAULT '',
    "telegramChats" TEXT NOT NULL DEFAULT '',
    "lastCheckAt" DATETIME,
    "salesBackfilledAt" DATETIME,
    "lastDigestDate" TEXT,
    "digestDelivered" TEXT NOT NULL DEFAULT '',
    "retryAt" DATETIME,
    "lastError" TEXT,
    "lastErrorAt" DATETIME,
    "lastSentAt" DATETIME,
    "lowCount" INTEGER NOT NULL DEFAULT 0,
    "outCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LocationSetting" (
    "shop" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "included" BOOLEAN NOT NULL DEFAULT true,
    "threshold" TEXT NOT NULL DEFAULT '',

    PRIMARY KEY ("shop", "locationId")
);

-- CreateTable
CREATE TABLE "ThresholdRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "threshold" TEXT NOT NULL DEFAULT '',
    "packSize" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "StockState" (
    "shop" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "locationKey" TEXT NOT NULL,
    "locationName" TEXT NOT NULL DEFAULT '',
    "variantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sku" TEXT NOT NULL DEFAULT '',
    "supplier" TEXT NOT NULL DEFAULT '',
    "level" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT 'qty',
    "qty" REAL NOT NULL,
    "threshold" TEXT NOT NULL DEFAULT '',
    "unitCost" TEXT,
    "soldInPeriod" REAL NOT NULL DEFAULT 0,
    "perDay" REAL NOT NULL DEFAULT 0,
    "daysLeft" REAL,
    "reorderQty" INTEGER NOT NULL DEFAULT 0,
    "packSize" INTEGER NOT NULL DEFAULT 1,
    "avgStock" REAL,
    "since" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("shop", "inventoryItemId", "locationKey")
);

-- CreateTable
CREATE TABLE "AlertEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "locationKey" TEXT NOT NULL,
    "locationName" TEXT NOT NULL DEFAULT '',
    "title" TEXT NOT NULL,
    "sku" TEXT NOT NULL DEFAULT '',
    "supplier" TEXT NOT NULL DEFAULT '',
    "qty" REAL NOT NULL,
    "threshold" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT 'qty',
    "daysLeft" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" DATETIME,
    "delivered" TEXT NOT NULL DEFAULT ''
);

-- CreateTable
CREATE TABLE "SaleLine" (
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL,

    PRIMARY KEY ("shop", "orderId", "variantId")
);

-- CreateTable
CREATE TABLE "StockDaily" (
    "shop" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "qty" REAL NOT NULL,

    PRIMARY KEY ("shop", "inventoryItemId", "day")
);

-- CreateIndex
CREATE UNIQUE INDEX "ThresholdRule_shop_scope_targetId_key" ON "ThresholdRule"("shop", "scope", "targetId");

-- CreateIndex
CREATE INDEX "StockState_shop_level_idx" ON "StockState"("shop", "level");

-- CreateIndex
CREATE INDEX "AlertEvent_shop_sentAt_idx" ON "AlertEvent"("shop", "sentAt");

-- CreateIndex
CREATE INDEX "SaleLine_shop_variantId_createdAt_idx" ON "SaleLine"("shop", "variantId", "createdAt");
