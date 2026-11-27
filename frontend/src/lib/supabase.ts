import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// ── Domain types (QUESTA v2) ──────────────────────────────────────────────────

export type CampaignCategory = "social" | "hackathon" | "contest" | "irl";

export type QuestType =
  | "post_original"
  | "like_repost"
  | "follow"
  | "quote_tweet";

export type EntryCriteria = "none" | "min_xlm";

export type PayoutMode = "equal_verified" | "ranked_tiers" | "lucky_draw";

export type PrizeTier = {
  rank: number;
  label: string;
  pct: number;
};

export type RubricItem = {
  name: string;
  weight: number;
  description: string;
};

// ── Row types ─────────────────────────────────────────────────────────────────

export type ProfileRow = {
  privy_user_id: string | null;
  wallet_address: string;
  email: string | null;
  display_name: string | null;
  avatar_url: string | null;
  twitter: string | null;
  updated_at: string;
};

export type CampaignRow = {
  campaign_id: number;
  creator_wallet: string;
  org_name: string | null;
  category: CampaignCategory;
  title: string;
  description: string | null;
  quest_type: QuestType;
  entry_criteria: EntryCriteria;
  min_xlm: number | null;
  required_hashtags: string | null;
  tag_accounts: string | null;
  target_tweet_url: string | null;
  follow_handle: string | null;
  rubric: RubricItem[] | null;
  payout_mode: PayoutMode;
  prize_tiers: PrizeTier[] | null;
  num_winners: number | null;
  checkin_code_hash: string | null;
  irl_location: string | null;
  require_photo: boolean;
  knowledge_base: string | null;
  create_tx_hash: string | null;
  distribute_tx_hash: string | null;
  created_at: string;
};

export type SubmissionRow = {
  id: number;
  campaign_id: number;
  wallet_address: string;
  proof_type: string;
  post_url: string | null;
  post_text: string | null;
  repo_url: string | null;
  demo_url: string | null;
  pitch_text: string | null;
  photo_url: string | null;
  photo_hash: string | null;
  checkin_verified: boolean;
  fetched_evidence: Record<string, unknown> | null;
  tx_hash: string | null;
  verified: boolean;
  submitted_at: string;
};

export type SubmissionWithVerdict = SubmissionRow & {
  agent_verdict: string | null;
  agent_score: number | null;
  rubric_scores: Record<string, number> | null;
  agent_flags: string[] | null;
  agent_reasoning: string | null;
  agent_action_id: string | null;
  creator_override: string | null;
  override_rank: number | null;
  payout_stroops: number | null;
};

// ── Clients ───────────────────────────────────────────────────────────────────

let _anonClient: SupabaseClient | null = null;
let _serverClient: SupabaseClient | null = null;

function getSupabaseUrl(): string {
  return process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? "";
}

/** Lazy public/anon Supabase client (safe to import in SSR/tests without env vars). */
export function getSupabaseAnon(): SupabaseClient {
  if (_anonClient) return _anonClient;
  const url = getSupabaseUrl();
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  if (!url || !anon) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY",
    );
  }
  _anonClient = createClient(url, anon);
  return _anonClient;
}

/**
 * Browser-safe lazy proxy over the anon Supabase client.
 * Defers client instantiation until a property (e.g. `.from()`) is accessed.
 */
export const supabase: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop, receiver) {
    const client = getSupabaseAnon();
    const value = Reflect.get(client, prop, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

/**
 * Server-only Supabase client authenticated with SUPABASE_SERVICE_ROLE_KEY.
 * Bypasses RLS for trusted API route writes and `campaign_secrets` reads.
 */
export function getSupabaseServer(): SupabaseClient {
  if (typeof window !== "undefined") {
    throw new Error("getSupabaseServer() must only be called on the server");
  }
  if (_serverClient) return _serverClient;

  const url = getSupabaseUrl();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !serviceKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY",
    );
  }

  _serverClient = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _serverClient;
}

function getReadClient(): SupabaseClient {
  if (typeof window === "undefined" && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return getSupabaseServer();
  }
  return getSupabaseAnon();
}

// ── Profile helpers ───────────────────────────────────────────────────────────

/** Fetch a single profile by Stellar wallet address. Returns null if not found. */
export async function getProfile(
  walletAddress: string,
): Promise<ProfileRow | null> {
  const { data, error } = await getReadClient()
    .from("profiles")
    .select("*")
    .eq("wallet_address", walletAddress)
    .maybeSingle();

  if (error) {
    console.warn("[supabase] getProfile error:", error.message);
    return null;
  }
  return data as ProfileRow | null;
}

/**
 * Batch-fetch display names for a list of Stellar wallet addresses.
 * Returns a map: { [walletAddress]: displayName | null }.
 */
export async function getDisplayNames(
  addresses: string[],
): Promise<Record<string, string | null>> {
  if (addresses.length === 0) return {};

  const { data, error } = await getReadClient()
    .from("profiles")
    .select("wallet_address, display_name")
    .in("wallet_address", addresses);

  if (error || !data) return {};

  return Object.fromEntries(
    (data as { wallet_address: string; display_name: string | null }[]).map(
      (r) => [r.wallet_address, r.display_name],
    ),
  );
}

// ── Campaign helpers ──────────────────────────────────────────────────────────

/** Fetch v2 campaigns, optionally filtered by category or creator wallet. */
export async function getCampaigns(opts?: {
  category?: CampaignCategory;
  creatorWallet?: string;
  limit?: number;
}): Promise<CampaignRow[]> {
  let query = getReadClient()
    .from("campaigns")
    .select("*")
    .order("created_at", { ascending: false });

  if (opts?.category) {
    query = query.eq("category", opts.category);
  }
  if (opts?.creatorWallet) {
    query = query.eq("creator_wallet", opts.creatorWallet);
  }
  if (opts?.limit) {
    query = query.limit(opts.limit);
  }

  const { data, error } = await query;
  if (error || !data) {
    if (error) console.warn("[supabase] getCampaigns error:", error.message);
    return [];
  }
  return data as CampaignRow[];
}

/** Fetch a single v2 campaign by numeric ID. Returns null if not found. */
export async function getCampaign(
  campaignId: number,
): Promise<CampaignRow | null> {
  const { data, error } = await getReadClient()
    .from("campaigns")
    .select("*")
    .eq("campaign_id", campaignId)
    .maybeSingle();

  if (error) {
    console.warn("[supabase] getCampaign error:", error.message);
    return null;
  }
  return data as CampaignRow | null;
}

// ── Submission helpers ────────────────────────────────────────────────────────

/** Fetch all submissions (including AI verdicts and payouts) for a campaign. */
export async function getCampaignSubmissions(
  campaignId: number,
): Promise<SubmissionWithVerdict[]> {
  const { data, error } = await getReadClient()
    .from("submissions")
    .select("*")
    .eq("campaign_id", campaignId)
    .order("submitted_at", { ascending: true });

  if (error || !data) {
    if (error) {
      console.warn("[supabase] getCampaignSubmissions error:", error.message);
    }
    return [];
  }
  return data as SubmissionWithVerdict[];
}

/** Fetch all submissions for a given Stellar wallet address across campaigns. */
export async function getWalletSubmissions(
  walletAddress: string,
): Promise<SubmissionWithVerdict[]> {
  const { data, error } = await getReadClient()
    .from("submissions")
    .select("*")
    .eq("wallet_address", walletAddress)
    .order("submitted_at", { ascending: false });

  if (error || !data) {
    if (error) {
      console.warn("[supabase] getWalletSubmissions error:", error.message);
    }
    return [];
  }
  return data as SubmissionWithVerdict[];
}
