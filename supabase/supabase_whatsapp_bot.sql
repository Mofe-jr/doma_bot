-- ============================================================================
-- DOMA.ng - WhatsApp listings bot (services/whatsapp-bot)
--
-- Run this in the Supabase SQL Editor AFTER supabase_schema.sql. It is safe to
-- run more than once.
--
-- Every table here is private: only the whatsapp-listing-action Edge Function
-- (service role) reads or writes them. They hold WhatsApp group IDs, agents'
-- numbers, the original posts and the bot's encrypted WhatsApp session.
-- WhatsApp listings themselves live in public.listings like any other listing,
-- with is_active = false until an admin approves them in admin.html.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. GROUPS the bot reads. The bot reports the groups it is in (switched off);
--    an admin switches them on in admin.html → WhatsApp.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_group_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_jid TEXT NOT NULL UNIQUE CHECK (group_jid ~ '^[0-9-]{10,80}@g[.]us$'),
    display_name TEXT NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 120),
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    -- Where the group's properties are when a post does not say (e.g. Edo / Ugbowo, Benin City)
    default_state TEXT CHECK (default_state IS NULL OR char_length(default_state) <= 40),
    default_area TEXT CHECK (default_area IS NULL OR char_length(default_area) <= 80),
    discovered_by_bot BOOLEAN NOT NULL DEFAULT FALSE,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. LISTING METADATA: where each WhatsApp listing came from, who posted it,
--    and the hash of its private management link.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_listing_meta (
    listing_id TEXT PRIMARY KEY REFERENCES public.listings(id) ON DELETE CASCADE,
    source_message_id TEXT NOT NULL UNIQUE CHECK (char_length(source_message_id) BETWEEN 8 AND 300),
    group_jid TEXT NOT NULL,
    sender_jid TEXT NOT NULL,
    sender_phone TEXT,
    sender_name TEXT,
    source_text TEXT CHECK (source_text IS NULL OR char_length(source_text) <= 4000),
    manage_token_hash TEXT NOT NULL,
    -- Set when an admin approves or pauses the listing. NULL with is_active = false
    -- means "waiting for review"; an agent's text edit sets it back to NULL.
    reviewed_at TIMESTAMPTZ,
    rented_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.whatsapp_listing_meta ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS whatsapp_listing_meta_sender_idx ON public.whatsapp_listing_meta (sender_jid, created_at DESC);
CREATE INDEX IF NOT EXISTS whatsapp_listing_meta_phone_idx ON public.whatsapp_listing_meta (sender_phone, created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. AGENT CATALOGS: one private link per WhatsApp agent listing everything the
--    bot took from them (manage.html?catalog=<token>). Only the hash is stored.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_agent_catalogs (
    sender_jid TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 4. INGESTION QUEUE: durable jobs with leases, so a crash or deploy never
--    loses a post and two workers never handle the same one.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_ingestion_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dedupe_key TEXT NOT NULL UNIQUE CHECK (char_length(dedupe_key) BETWEEN 16 AND 300),
    group_jid TEXT NOT NULL CHECK (group_jid ~ '^[0-9-]{10,80}@g[.]us$'),
    sender_jid TEXT NOT NULL CHECK (char_length(sender_jid) BETWEEN 3 AND 200),
    sender_phone TEXT,
    message_ids TEXT[] NOT NULL DEFAULT '{}',
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'processing', 'retry', 'needs_price', 'completed', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 50),
    max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
    available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lease_until TIMESTAMPTZ,
    lock_token UUID,
    locked_by TEXT,
    last_error TEXT,
    result JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS whatsapp_ingestion_jobs_claim_idx
    ON public.whatsapp_ingestion_jobs (state, available_at, created_at)
    WHERE state IN ('queued', 'retry');
CREATE INDEX IF NOT EXISTS whatsapp_ingestion_jobs_reclaim_idx
    ON public.whatsapp_ingestion_jobs (lease_until, created_at)
    WHERE state = 'processing';

-- ----------------------------------------------------------------------------
-- 5. WHATSAPP SESSION (Baileys auth state). Values are AES-256-GCM ciphertext
--    made by the bot; the key never reaches Supabase.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_auth_state (
    session_id TEXT NOT NULL CHECK (session_id ~ '^[A-Za-z0-9_-]{1,64}$'),
    key TEXT NOT NULL CHECK (char_length(key) BETWEEN 1 AND 400),
    value TEXT NOT NULL CHECK (char_length(value) BETWEEN 1 AND 1048576),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (session_id, key)
);

-- ----------------------------------------------------------------------------
-- 6. PRIVACY: Row Level Security on, and no access for browser roles at all.
-- ----------------------------------------------------------------------------
ALTER TABLE public.whatsapp_group_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_listing_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_agent_catalogs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_ingestion_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_auth_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.whatsapp_group_settings FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_listing_meta FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_agent_catalogs FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_ingestion_jobs FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_auth_state FROM public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 7. updated_at triggers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.whatsapp_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public
AS $$
BEGIN
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_touch_updated_at() FROM public;

DROP TRIGGER IF EXISTS whatsapp_group_settings_touch ON public.whatsapp_group_settings;
CREATE TRIGGER whatsapp_group_settings_touch BEFORE UPDATE ON public.whatsapp_group_settings
    FOR EACH ROW EXECUTE FUNCTION public.whatsapp_touch_updated_at();
DROP TRIGGER IF EXISTS whatsapp_ingestion_jobs_touch ON public.whatsapp_ingestion_jobs;
CREATE TRIGGER whatsapp_ingestion_jobs_touch BEFORE UPDATE ON public.whatsapp_ingestion_jobs
    FOR EACH ROW EXECUTE FUNCTION public.whatsapp_touch_updated_at();

-- ----------------------------------------------------------------------------
-- 8. Atomically claim queue jobs. An expired lease is claimable again so a
--    crash never loses a post. Only the service role may call it.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_whatsapp_ingestion_jobs(
    p_worker_id TEXT,
    p_limit INTEGER DEFAULT 1,
    p_lease_seconds INTEGER DEFAULT 900
)
RETURNS SETOF public.whatsapp_ingestion_jobs
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public
AS $$
BEGIN
    IF char_length(COALESCE(p_worker_id, '')) < 8 THEN
        RAISE EXCEPTION 'A worker identifier is required.';
    END IF;

    RETURN QUERY
    WITH candidates AS (
        SELECT id
        FROM public.whatsapp_ingestion_jobs
        WHERE (state IN ('queued', 'retry') AND available_at <= NOW() AND (lease_until IS NULL OR lease_until < NOW()))
           OR (state = 'processing' AND lease_until < NOW())
        ORDER BY available_at ASC, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 1), 10))
    ), claimed AS (
        UPDATE public.whatsapp_ingestion_jobs AS job
        SET state = 'processing',
            attempts = job.attempts + 1,
            locked_by = p_worker_id,
            lock_token = gen_random_uuid(),
            lease_until = NOW() + make_interval(secs => GREATEST(60, LEAST(COALESCE(p_lease_seconds, 900), 3600))),
            last_error = NULL
        FROM candidates
        WHERE job.id = candidates.id
        RETURNING job.*
    )
    SELECT * FROM claimed;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_whatsapp_ingestion_jobs(TEXT, INTEGER, INTEGER) FROM public;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_ingestion_jobs(TEXT, INTEGER, INTEGER) TO service_role;

-- ----------------------------------------------------------------------------
-- 9. Link a WhatsApp poster to a KYC-verified DOMA agent by phone number, so
--    their listings carry their agent record (name, agency, verified badge) and
--    show up in their agent portal. Numbers are compared as 234XXXXXXXXXX.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.doma_normalize_phone(p TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE
        WHEN d ~ '^0[0-9]{10}$' THEN '234' || substr(d, 2)
        WHEN d ~ '^[789][0-9]{9}$' THEN '234' || d
        ELSE d
    END
    FROM (SELECT regexp_replace(COALESCE(p, ''), '\D', '', 'g') AS d) s;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_verified_agent_for_phone(p_phone TEXT)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $$
    SELECT a.id
    FROM public.agents a
    WHERE a.kyc_status = 'verified'
      AND length(public.doma_normalize_phone(p_phone)) >= 8
      AND public.doma_normalize_phone(a.phone) = public.doma_normalize_phone(p_phone)
    ORDER BY a.created_at ASC
    LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_verified_agent_for_phone(TEXT) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_verified_agent_for_phone(TEXT) TO service_role;

-- ----------------------------------------------------------------------------
-- 10. MEDIA BUCKET for photos and videos when Cloudinary is not configured.
--     Public for reading (listing photos are public); only the Edge Function
--     (service role) uploads, since there is no insert policy for other roles.
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('whatsapp-media', 'whatsapp-media', TRUE, 10485760,
        ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'])
ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;
