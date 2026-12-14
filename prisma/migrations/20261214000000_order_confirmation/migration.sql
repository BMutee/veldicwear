ALTER TABLE "Order" ADD COLUMN "confirmationClaimedAt" TIMESTAMP(3), ADD COLUMN "confirmationSentAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "shippingProtectionAmount" DOUBLE PRECISION;
