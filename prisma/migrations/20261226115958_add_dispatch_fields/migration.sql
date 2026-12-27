/*
  Warnings:

  - Added the required column `expires_at` to the `rider_offers` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "delivery_latitude" DOUBLE PRECISION,
ADD COLUMN     "delivery_longitude" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "rider_offers" ADD COLUMN     "expires_at" TIMESTAMP(3) NOT NULL;

-- AlterTable
ALTER TABLE "riders" ADD COLUMN     "delivery_capacity" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE INDEX "rider_offers_status_expires_at_idx" ON "rider_offers"("status", "expires_at");
