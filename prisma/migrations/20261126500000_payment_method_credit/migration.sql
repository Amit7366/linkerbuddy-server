-- AlterEnum
-- Its own migration: PostgreSQL only lets a new enum value be used after the transaction that
-- added it has committed, and 20261127000000_client_credit inserts a CREDIT payment method.
ALTER TYPE "PaymentMethodType" ADD VALUE IF NOT EXISTS 'CREDIT';
