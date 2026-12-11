-- CreateTable
CREATE TABLE "ShopSettings" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "countryCode" TEXT NOT NULL DEFAULT 'US',
    "validationId" TEXT,
    "validationError" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ManagedCoupon" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "nativeId" TEXT NOT NULL,
    "appDiscountId" TEXT,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "discountType" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "usageLimit" INTEGER NOT NULL DEFAULT 1,
    "audienceMode" TEXT NOT NULL DEFAULT 'all',
    "audienceTags" TEXT NOT NULL DEFAULT '[]',
    "mode" TEXT NOT NULL DEFAULT 'limit',
    "orderPercent" TEXT NOT NULL DEFAULT '0',
    "categories" TEXT NOT NULL DEFAULT '[]',
    "excludeOnSale" BOOLEAN NOT NULL DEFAULT true,
    "original" TEXT,
    "backfilledAt" DATETIME,
    "backfillCount" INTEGER NOT NULL DEFAULT 0,
    "syncedAt" DATETIME,
    "syncError" TEXT,
    "blockedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CouponUsage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "couponId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderName" TEXT NOT NULL DEFAULT '',
    "customerId" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "orderedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CouponUsage_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "ManagedCoupon" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Refusal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "couponId" TEXT,
    "code" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "customerId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Refusal_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "ManagedCoupon" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "ManagedCoupon_shop_code_idx" ON "ManagedCoupon"("shop", "code");

-- CreateIndex
CREATE UNIQUE INDEX "ManagedCoupon_shop_nativeId_key" ON "ManagedCoupon"("shop", "nativeId");

-- CreateIndex
CREATE INDEX "CouponUsage_shop_orderId_idx" ON "CouponUsage"("shop", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "CouponUsage_couponId_orderId_key" ON "CouponUsage"("couponId", "orderId");

-- CreateIndex
CREATE INDEX "Refusal_shop_createdAt_idx" ON "Refusal"("shop", "createdAt");
