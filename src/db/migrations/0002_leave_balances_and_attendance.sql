-- Additive: preserve existing requests, attendance and imported balances.
ALTER TABLE public.leave_requests ADD COLUMN IF NOT EXISTS paid_days NUMERIC(5, 2);
ALTER TABLE public.leave_requests ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'REQUEST';
ALTER TABLE public.attendance ADD COLUMN IF NOT EXISTS paid_leave_days NUMERIC(5, 2);
-- Daily workers can have a partly paid day when their remaining balance is fractional.
ALTER TABLE public.payroll ALTER COLUMN worked_days TYPE DOUBLE PRECISION USING worked_days::DOUBLE PRECISION;
