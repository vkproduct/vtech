-- CreateTable
CREATE TABLE "ShopSettings" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "allowDecrease" BOOLEAN NOT NULL DEFAULT false,
    "compareAtMode" TEXT NOT NULL DEFAULT 'keep',
    "excludeTag" TEXT NOT NULL DEFAULT 'manual-price',
    "autoRecalc" BOOLEAN NOT NULL DEFAULT false,
    "snapshotInitialized" BOOLEAN NOT NULL DEFAULT false,
    "lastScanAt" DATETIME,
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "locale" TEXT NOT NULL DEFAULT 'en',
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PricingRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT NOT NULL DEFAULT '',
    "scopeType" TEXT NOT NULL DEFAULT 'all',
    "scopeValue" TEXT NOT NULL DEFAULT '',
    "scopeLabel" TEXT NOT NULL DEFAULT '',
    "costMin" TEXT NOT NULL DEFAULT '',
    "costMax" TEXT NOT NULL DEFAULT '',
    "markupPercent" TEXT NOT NULL DEFAULT '0',
    "addAmount" TEXT NOT NULL DEFAULT '',
    "rounding" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PricingRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "totalScanned" INTEGER NOT NULL DEFAULT 0,
    "changeCount" INTEGER NOT NULL DEFAULT 0,
    "skipCount" INTEGER NOT NULL DEFAULT 0,
    "appliedCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "appliedAt" DATETIME,
    "revertedAt" DATETIME
);

-- CreateTable
CREATE TABLE "PriceChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productTitle" TEXT NOT NULL,
    "variantTitle" TEXT NOT NULL,
    "sku" TEXT NOT NULL DEFAULT '',
    "cost" TEXT NOT NULL DEFAULT '',
    "oldPrice" TEXT NOT NULL,
    "newPrice" TEXT NOT NULL DEFAULT '',
    "oldCompareAt" TEXT,
    "newCompareAt" TEXT,
    "ruleId" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    CONSTRAINT "PriceChange_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PricingRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CostSnapshot" (
    "shop" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "cost" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("shop", "variantId")
);

-- CreateIndex
CREATE INDEX "PricingRule_shop_position_idx" ON "PricingRule"("shop", "position");

-- CreateIndex
CREATE INDEX "PricingRun_shop_createdAt_idx" ON "PricingRun"("shop", "createdAt");

-- CreateIndex
CREATE INDEX "PriceChange_runId_status_idx" ON "PriceChange"("runId", "status");

-- CreateIndex
CREATE INDEX "CostSnapshot_shop_inventoryItemId_idx" ON "CostSnapshot"("shop", "inventoryItemId");
