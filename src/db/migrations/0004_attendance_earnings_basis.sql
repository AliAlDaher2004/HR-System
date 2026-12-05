-- Preserve finalized historical values; the new policy is opt-in on recalculated drafts.
ALTER TABLE public.payroll ADD COLUMN IF NOT EXISTS earnings_basis JSONB;
