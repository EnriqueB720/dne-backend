-- Suppliers can reply publicly to reviews of their business (QA round 1).
-- Additive and nullable: existing reviews simply have no reply.
ALTER TABLE "review"
  ADD COLUMN "supplier_response" TEXT,
  ADD COLUMN "supplier_responded_at" TIMESTAMP(3);
