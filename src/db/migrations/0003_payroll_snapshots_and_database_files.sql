-- Additive migration: existing financial amounts and employee records are unchanged.
ALTER TABLE public.payroll ADD COLUMN IF NOT EXISTS calculation_snapshot JSONB;

CREATE TABLE IF NOT EXISTS public.private_files (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bucket VARCHAR(40) NOT NULL CHECK (bucket IN ('employee-documents', 'contracts', 'leave-attachments', 'payslips')),
    object_path VARCHAR(1000) NOT NULL,
    content_type VARCHAR(150) NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 10485760),
    sha256 VARCHAR(64) NOT NULL,
    content BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT private_files_size_matches CHECK (octet_length(content) = size_bytes)
);
CREATE UNIQUE INDEX IF NOT EXISTS private_files_bucket_path_key ON public.private_files(bucket, object_path);
ALTER TABLE public.private_files ENABLE ROW LEVEL SECURITY;
