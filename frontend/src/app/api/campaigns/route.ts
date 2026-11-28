/**
 * Campaigns API — GET & POST /api/campaigns
 *
 * - GET  /api/campaigns?category=&creator=&limit= — list v2 campaigns from Supabase
 * - POST /api/campaigns — authenticated (Privy JWT) campaign metadata creation:
 *     - Persists rich v2 metadata to `campaigns`
 *     - For `category === "irl"`, generates (or normalizes) an 8-char check-in code,
 *       stores SHA-256 hash in `campaigns.checkin_code_hash` and plaintext in
 *       `campaign_secrets` (service-role isolated)
 *     - Upserts `agent_config` (`auto_distribute` defaults to true for `social`/`irl`,
 *       false for `hackathon`/`contest` unless explicitly overridden)
 */
import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { hashCheckinCode } from "@/lib/agent/proof-fetchers";
import { isAppError, toastMessage } from "@/lib/errors";
import { upsertAgentConfig } from "@/lib/idempotency";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import {
  getCampaigns,
  getSupabaseServer,
  type CampaignCategory,
  type CampaignRow,
} from "@/lib/supabase";

export const runtime = "nodejs";

const log = createRouteLogger("/api/campaigns");

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // unambiguous uppercase chars

function generateCheckinCode(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

const RubricItemSchema = z.object({
  name: z.string().min(1).max(100),
  weight: z.number().min(0).max(100),
  description: z.string().min(1).max(400),
});

const PrizeTierSchema = z.object({
  rank: z.number().int().positive(),
  label: z.string().min(1).max(60),
  pct: z.number().min(1).max(100),
});

const CreateCampaignSchema = z.object({
  campaign_id: z.number().int().positive(),
  org_name: z.string().max(120).nullable().optional(),
  category: z.enum(["social", "hackathon", "contest", "irl"]),
  title: z.string().min(1).max(200),
  description: z.string().max(4000).nullable().optional(),
  quest_type: z
    .enum(["post_original", "like_repost", "follow", "quote_tweet"])
    .optional()
    .default("post_original"),
  entry_criteria: z.enum(["none", "min_xlm"]).optional().default("none"),
  min_xlm: z.number().min(0).nullable().optional(),
  required_hashtags: z.string().max(300).nullable().optional(),
  tag_accounts: z.string().max(300).nullable().optional(),
  target_tweet_url: z.string().max(500).nullable().optional(),
  follow_handle: z.string().max(100).nullable().optional(),
  rubric: z.array(RubricItemSchema).max(8).nullable().optional(),
  payout_mode: z
    .enum(["equal_verified", "ranked_tiers", "lucky_draw"])
    .optional()
    .default("equal_verified"),
  prize_tiers: z.array(PrizeTierSchema).max(10).nullable().optional(),
  num_winners: z.number().int().positive().nullable().optional(),
  knowledge_base: z.string().max(10000).nullable().optional(),
  irl_location: z.string().max(300).nullable().optional(),
  require_photo: z.boolean().optional().default(false),
  checkin_code: z.string().min(4).max(32).nullable().optional(),
  create_tx_hash: z.string().max(128).nullable().optional(),
  auto_verify: z.boolean().optional().default(true),
  auto_distribute: z.boolean().optional(),
  quality_threshold: z.number().min(0).max(100).optional().default(60),
});

function authStatusForError(err: unknown): number {
  if (isAppError(err)) {
    if (
      err.code === "UNAUTHORIZED" ||
      err.code === "PRIVY_AUTH_FAILED" ||
      err.code === "NOT_AUTHENTICATED" ||
      err.code === "SESSION_EXPIRED"
    ) {
      return 401;
    }
  }
  return 500;
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const catParam = searchParams.get("category");
    const creator = searchParams.get("creator") ?? undefined;
    const limitParam = searchParams.get("limit");

    const validCategories: CampaignCategory[] = [
      "social",
      "hackathon",
      "contest",
      "irl",
    ];
    const category =
      catParam && validCategories.includes(catParam as CampaignCategory)
        ? (catParam as CampaignCategory)
        : undefined;

    const limit = limitParam ? Math.min(100, Math.max(1, Number(limitParam))) : undefined;
    const campaigns = await getCampaigns({
      category,
      creatorWallet: creator,
      limit: Number.isFinite(limit) ? limit : undefined,
    });

    return NextResponse.json({ campaigns });
  } catch (err) {
    log.error("GET /api/campaigns failed", err);
    return NextResponse.json(
      { error: toastMessage(err) },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  const t0 = log.start();

  // 1. Authenticate caller via Privy JWT
  let creatorWallet: string;
  try {
    const user = await verifyPrivyRequest(req);
    if (!user.stellarAddress) {
      return NextResponse.json(
        {
          error: "Privy embedded Stellar wallet is not provisioned yet.",
          code: "WALLET_NOT_FOUND",
        },
        { status: 400 },
      );
    }
    creatorWallet = user.stellarAddress;
  } catch (err) {
    return NextResponse.json(
      { error: toastMessage(err) },
      { status: authStatusForError(err) },
    );
  }

  // 2. Validate payload
  const parsed = CreateCampaignSchema.safeParse(
    await req.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid campaign payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const input = parsed.data;

  // Validate prize_tiers sum <= 100 when ranked_tiers
  if (input.payout_mode === "ranked_tiers" && input.prize_tiers) {
    const totalPct = input.prize_tiers.reduce((acc, t) => acc + t.pct, 0);
    if (totalPct > 100) {
      return NextResponse.json(
        { error: `Prize tier percentages sum to ${totalPct}%, which exceeds 100%.` },
        { status: 400 },
      );
    }
  }

  // 3. Handle IRL check-in code generation & hashing
  let checkinCodePlain: string | null = null;
  let checkinCodeHash: string | null = null;

  if (input.category === "irl") {
    checkinCodePlain = input.checkin_code?.trim()
      ? input.checkin_code.trim().toUpperCase()
      : generateCheckinCode(8);
    checkinCodeHash = hashCheckinCode(checkinCodePlain);
  }

  try {
    const supabase = getSupabaseServer();

    // Prevent overwriting another creator's existing campaign_id
    const { data: existing } = await supabase
      .from("campaigns")
      .select("campaign_id, creator_wallet")
      .eq("campaign_id", input.campaign_id)
      .maybeSingle();

    if (existing && existing.creator_wallet !== creatorWallet) {
      return NextResponse.json(
        { error: "Campaign ID already belongs to another creator." },
        { status: 403 },
      );
    }

    const { data: campaign, error: insertErr } = await supabase
      .from("campaigns")
      .upsert(
        {
          campaign_id: input.campaign_id,
          creator_wallet: creatorWallet,
          org_name: input.org_name ?? null,
          category: input.category,
          title: input.title.trim(),
          description: input.description ?? null,
          quest_type: input.quest_type,
          entry_criteria: input.entry_criteria,
          min_xlm: input.entry_criteria === "min_xlm" ? (input.min_xlm ?? 0) : null,
          required_hashtags: input.required_hashtags ?? null,
          tag_accounts: input.tag_accounts ?? null,
          target_tweet_url: input.target_tweet_url ?? null,
          follow_handle: input.follow_handle ?? null,
          rubric: input.rubric ?? null,
          payout_mode: input.payout_mode,
          prize_tiers: input.prize_tiers ?? null,
          num_winners: input.num_winners ?? null,
          checkin_code_hash: checkinCodeHash,
          irl_location: input.irl_location ?? null,
          require_photo: input.require_photo,
          knowledge_base: input.knowledge_base ?? null,
          create_tx_hash: input.create_tx_hash ?? null,
        },
        { onConflict: "campaign_id" },
      )
      .select("*")
      .single();

    if (insertErr || !campaign) {
      log.error("Failed to save campaign", insertErr, {
        campaign_id: input.campaign_id,
      });
      return NextResponse.json(
        { error: "Failed to save campaign metadata." },
        { status: 500 },
      );
    }

    // Store plaintext IRL check-in code strictly in `campaign_secrets`
    if (checkinCodePlain) {
      const { error: secretErr } = await supabase
        .from("campaign_secrets")
        .upsert(
          {
            campaign_id: input.campaign_id,
            checkin_code_plain: checkinCodePlain,
          },
          { onConflict: "campaign_id" },
        );

      if (secretErr) {
        log.error("Failed to persist IRL check-in secret", secretErr, {
          campaign_id: input.campaign_id,
        });
        return NextResponse.json(
          { error: "Campaign saved, but failed to store IRL check-in code." },
          { status: 500 },
        );
      }
    }

    // Configure agent_config defaults
    const autoDistribute =
      input.auto_distribute !== undefined
        ? input.auto_distribute
        : input.category === "social" || input.category === "irl";

    await upsertAgentConfig({
      campaign_id: input.campaign_id,
      auto_verify: input.auto_verify,
      auto_distribute: autoDistribute,
      quality_threshold: input.quality_threshold,
    });

    log.end("Campaign created", t0, {
      campaign_id: input.campaign_id,
      category: input.category,
      autoDistribute,
    });

    return NextResponse.json(
      {
        campaign: campaign as CampaignRow,
        checkinCode: checkinCodePlain,
      },
      { status: 201 },
    );
  } catch (err) {
    log.error("POST /api/campaigns failed", err);
    return NextResponse.json(
      { error: toastMessage(err) },
      { status: 500 },
    );
  }
}
