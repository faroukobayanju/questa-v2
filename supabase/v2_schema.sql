-- ============================================================
-- QUESTA v2 — Supabase Postgres + Storage Schema (Stellar + Privy)
-- Run this in a fresh Supabase project -> SQL Editor -> New query -> Run
-- ============================================================

-- ── 1. profiles ──────────────────────────────────────────────────────────────
-- One row per Privy user / Stellar embedded wallet (G...).
CREATE TABLE IF NOT EXISTS profiles (
  privy_user_id   TEXT UNIQUE,
  wallet_address  TEXT PRIMARY KEY,
  email           TEXT,
  display_name    TEXT,
  avatar_url      TEXT,
  twitter         TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS profiles_twitter_unique
  ON profiles (twitter)
  WHERE twitter IS NOT NULL;

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "profiles_public_select"
  ON profiles FOR SELECT USING (true);

-- ── 2. campaigns ─────────────────────────────────────────────────────────────
-- Off-chain mirror + rich metadata for Soroban questa_vault campaigns.
-- campaign_id mirrors the on-chain u64 ID from contracts/questa_vault.
CREATE TABLE IF NOT EXISTS campaigns (
  campaign_id         BIGINT PRIMARY KEY,
  creator_wallet      TEXT NOT NULL,
  org_name            TEXT,
  category            TEXT NOT NULL DEFAULT 'social'
                        CHECK (category IN ('social', 'hackathon', 'contest', 'irl')),
  title               TEXT NOT NULL,
  description         TEXT,
  quest_type          TEXT NOT NULL DEFAULT 'post_original',
  entry_criteria      TEXT NOT NULL DEFAULT 'none'
                        CHECK (entry_criteria IN ('none', 'min_xlm')),
  min_xlm             NUMERIC,
  required_hashtags   TEXT,
  tag_accounts        TEXT,
  target_tweet_url    TEXT,
  follow_handle       TEXT,
  rubric              JSONB,
  payout_mode         TEXT NOT NULL DEFAULT 'equal_verified'
                        CHECK (payout_mode IN ('equal_verified', 'ranked_tiers', 'lucky_draw')),
  prize_tiers         JSONB,
  num_winners         INTEGER,
  checkin_code_hash   TEXT,
  irl_location        TEXT,
  require_photo       BOOLEAN NOT NULL DEFAULT false,
  knowledge_base      TEXT,
  create_tx_hash      TEXT,
  distribute_tx_hash  TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS campaigns_creator_idx  ON campaigns (creator_wallet);
CREATE INDEX IF NOT EXISTS campaigns_category_idx ON campaigns (category);

ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;

CREATE POLICY "campaigns_public_select"
  ON campaigns FOR SELECT USING (true);

-- ── 2b. campaign_secrets ─────────────────────────────────────────────────────
-- Stores plaintext IRL check-in codes strictly isolated from anon RLS reads.
-- Only server routes using SUPABASE_SERVICE_ROLE_KEY can read/write this table.
CREATE TABLE IF NOT EXISTS campaign_secrets (
  campaign_id         BIGINT PRIMARY KEY REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  checkin_code_plain  TEXT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE campaign_secrets ENABLE ROW LEVEL SECURITY;
-- Intentionally NO public SELECT/INSERT/UPDATE/DELETE policies.

-- ── 3. agent_actions ─────────────────────────────────────────────────────────
-- Audit & idempotency ledger for Verifier, Copilot, and Concierge agents.
CREATE TABLE IF NOT EXISTS agent_actions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent         TEXT NOT NULL,           -- 'verifier' | 'copilot' | 'concierge'
  action_type   TEXT NOT NULL,           -- e.g. 'verify_submission', 'distribute_rewards'
  campaign_id   BIGINT,
  wallet        TEXT,
  input         JSONB,
  reasoning     TEXT,
  decision      TEXT,
  confidence    NUMERIC(5, 2),
  tx_hash       TEXT,
  status        TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'confirmed', 'failed', 'skipped')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agent_actions_campaign_idx ON agent_actions (campaign_id);
CREATE INDEX IF NOT EXISTS agent_actions_wallet_idx   ON agent_actions (wallet);
CREATE INDEX IF NOT EXISTS agent_actions_status_idx   ON agent_actions (status);
CREATE INDEX IF NOT EXISTS agent_actions_created_idx  ON agent_actions (created_at DESC);

ALTER TABLE agent_actions ENABLE ROW LEVEL SECURITY;
-- Intentionally NO public SELECT policy; /api/agent/actions scopes results per authenticated user.

-- ── 4. submissions ───────────────────────────────────────────────────────────
-- One row per (campaign_id, wallet_address) across Social, Hackathon, Contest, IRL.
CREATE TABLE IF NOT EXISTS submissions (
  id                BIGSERIAL PRIMARY KEY,
  campaign_id       BIGINT NOT NULL,
  wallet_address    TEXT NOT NULL,
  proof_type        TEXT NOT NULL DEFAULT 'social',
  post_url          TEXT,
  post_text         TEXT,
  repo_url          TEXT,
  demo_url          TEXT,
  pitch_text        TEXT,
  photo_url         TEXT,
  photo_hash        TEXT,
  checkin_verified  BOOLEAN NOT NULL DEFAULT false,
  fetched_evidence  JSONB,
  tx_hash           TEXT,
  verified          BOOLEAN NOT NULL DEFAULT false,
  agent_verdict     TEXT,
  agent_score       NUMERIC(5, 2),
  rubric_scores     JSONB,
  agent_flags       TEXT[],
  agent_reasoning   TEXT,
  agent_action_id   UUID REFERENCES agent_actions(id),
  creator_override  TEXT,
  override_rank     INTEGER,
  payout_stroops    BIGINT,
  submitted_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, wallet_address)
);

CREATE INDEX IF NOT EXISTS submissions_campaign_idx   ON submissions (campaign_id);
CREATE INDEX IF NOT EXISTS submissions_wallet_idx     ON submissions (wallet_address);
CREATE INDEX IF NOT EXISTS submissions_photo_hash_idx ON submissions (photo_hash);

ALTER TABLE submissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "submissions_public_select"
  ON submissions FOR SELECT USING (true);

-- ── 5. agent_config ──────────────────────────────────────────────────────────
-- Per-campaign AI Verifier & auto-distribution configuration.
CREATE TABLE IF NOT EXISTS agent_config (
  campaign_id        BIGINT PRIMARY KEY,
  auto_verify        BOOLEAN NOT NULL DEFAULT true,
  auto_distribute    BOOLEAN NOT NULL DEFAULT false,
  quality_threshold  NUMERIC(5, 2) NOT NULL DEFAULT 60,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE agent_config ENABLE ROW LEVEL SECURITY;

CREATE POLICY "agent_config_public_select"
  ON agent_config FOR SELECT USING (true);

-- ── 6. email_subscribers ─────────────────────────────────────────────────────
-- Newsletter signups from landing page footer (public anon insert only).
CREATE TABLE IF NOT EXISTS email_subscribers (
  id         BIGSERIAL PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE email_subscribers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "email_subscribers_public_insert"
  ON email_subscribers FOR INSERT WITH CHECK (true);

-- ── 7. Storage bucket: quest-proofs ──────────────────────────────────────────
-- Public-read bucket for IRL & creative contest proof uploads (5 MB image limit).
-- Server API routes upload via SUPABASE_SERVICE_ROLE_KEY.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'quest-proofs',
  'quest-proofs',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'quest_proofs_public_read'
  ) THEN
    CREATE POLICY "quest_proofs_public_read"
      ON storage.objects FOR SELECT
      USING (bucket_id = 'quest-proofs');
  END IF;
END $$;
