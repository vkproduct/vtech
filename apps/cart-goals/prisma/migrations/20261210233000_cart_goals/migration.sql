-- CreateTable
CREATE TABLE "ShopConfig" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "configJson" TEXT NOT NULL DEFAULT '',
    "discountId" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "syncedAt" DATETIME,
    "syncError" TEXT,
    "updatedAt" DATETIME NOT NULL
);
