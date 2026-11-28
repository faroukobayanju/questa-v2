/**
 * Submissions API — POST /api/submissions
 *
 * Authenticated (Privy JWT) proof intake for all 4 campaign categories:
 *   - Social:    `post_url`, `post_text` (requires linked X account)
 *   - Hackathon: `repo_url`, `demo_url`, `pitch_text`
 *   - Contest:   `post_url` / `demo_url`, `pitch_text`, optional photo upload
 *   - IRL:       `checkin_code_input` (verified against `checkin_code_hash`
 *                without storing plaintext), optional/required photo upload
 *
 * Enforces:
 *   - Campaign active, not full, not creator's own campaign
 *   - `min_xlm` balance check via `fetchXlmBalance`
 *   - Linked X account ONLY when `campaign.category === "social"`
 *   - Photo upload <= 5 MB image -> SHA-256 `photo_hash` -> Supabase Storage
 *     `quest-proofs/{campaignId}/{wallet}-{hash12}.{ext}`
 *   - Triggers `runVerifierForCampaign(campaignId)` asynchronously when
 *     `agent_config.auto_verify === true` (direct server call, no HTTP loopback)
 */
import crypto from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  hashCheckinCode,
  isSafePublicUrl,
} from "@/lib/agent/proof-fetchers";
import { isAppError, toastMessage } from "@/lib/errors";
import { getAgentConfig } from "@/lib/idempotency";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import { fetchXlmBalance, queryVaultCampaign } from "@/lib/stellar";
import {
  getSupabaseServer,
  type CampaignRow,
  type SubmissionWithVerdict,
} from "@/lib/supabase";
import { runVerifierForCampaign } from "../agent/verify/engine";

export const runtime = "nodejs";

const log = createRouteLogger("/api/submissions");

const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

const DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

const JsonSubmissionSchema = z.object({
  campaign_id: z.number().int().positive(),
  post_url: z.string().max(1000).nullable().optional(),
  post_text: z.string().max(4000).nullable().optional(),
  repo_url: z.string().max(1000).nullable().optional(),
  demo_url: z.string().max(1000).nullable().optional(),
  pitch_text: z.string().max(5000).nullable().optional(),
  checkin_code_input: z.string().max(64).nullable().optional(),
  photo_base64: z.string().nullable().optional(),
  tx_hash: z.string().max(128).nullable().optional(),
});

function safeHashEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex.trim().toLowerCase(), "utf8");
  const b = Buffer.from(bHex.trim().toLowerCase(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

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

interface ParsedInput {
  campaign_id: number;
  post_url: string | null;
  post_text: string | null;
  repo_url: string | null;
  demo_url: string | null;
  pitch_text: string | null;
  checkin_code_input: string | null;
  tx_hash: string | null;
  photoBuffer: Buffer | null;
  photoMime: string | null;
}

async function parseSubmissionRequest(
  req: NextRequest,
): Promise<{ ok: true; data: ParsedInput } | { ok: false; error: string }> {
  const contentType = req.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const campaignId = Number(form.get("campaign_id"));
    if (!Number.isInteger(campaignId) || campaignId <= 0) {
      return { ok: false, error: "Valid campaign_id is required." };
    }

    const strField = (key: string): string | null => {
      const val = form.get(key);
      if (typeof val !== "string") return null;
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : null;
    };

    let photoBuffer: Buffer | null = null;
    let photoMime: string | null = null;

    const photoEntry = form.get("photo");
    if (photoEntry && typeof photoEntry !== "string") {
      const mime = (photoEntry.type || "").toLowerCase();
      if (!ALLOWED_MIME_TO_EXT[mime]) {
        return {
          ok: false,
          error: "Unsupported photo format. Use JPEG, PNG, WebP, or GIF.",
        };
      }
      const buf = Buffer.from(await photoEntry.arrayBuffer());
      if (buf.byteLength > MAX_PHOTO_BYTES) {
        return { ok: false, error: "Photo must be 5 MB or smaller." };
      }
      if (buf.byteLength > 0) {
        photoBuffer = buf;
        photoMime = mime;
      }
    }

    if (strField("photo_url")) {
      return {
        ok: false,
        error:
          "Client-supplied photo_url is not allowed. Upload a photo file or photo_base64 instead.",
      };
    }

    return {
      ok: true,
      data: {
        campaign_id: campaignId,
        post_url: strField("post_url"),
        post_text: strField("post_text"),
        repo_url: strField("repo_url"),
        demo_url: strField("demo_url"),
        pitch_text: strField("pitch_text"),
        checkin_code_input: strField("checkin_code_input"),
        tx_hash: strField("tx_hash"),
        photoBuffer,
        photoMime,
      },
    };
  }

  const rawJson = await req.json().catch(() => null);
  if (
    rawJson &&
    typeof rawJson === "object" &&
    "photo_url" in rawJson &&
    (rawJson as Record<string, unknown>).photo_url != null &&
    String((rawJson as Record<string, unknown>).photo_url).trim().length > 0
  ) {
    return {
      ok: false,
      error:
        "Client-supplied photo_url is not allowed. Upload a photo file or photo_base64 instead.",
    };
  }
  const parsed = JsonSubmissionSchema.safeParse(rawJson);
  if (!parsed.success) {
    return { ok: false, error: "Invalid submission request body." };
  }

  const d = parsed.data;
  let photoBuffer: Buffer | null = null;
  let photoMime: string | null = null;

  if (d.photo_base64 && d.photo_base64.trim().length > 0) {
    const m = d.photo_base64.trim().match(DATA_URL_RE);
    if (!m) {
      return {
        ok: false,
        error:
          "photo_base64 must be a base64 data URI (JPEG, PNG, WebP, or GIF).",
      };
    }
    const mime = m[1].toLowerCase();
    const buf = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
    if (buf.byteLength === 0 || buf.byteLength > MAX_PHOTO_BYTES) {
      return { ok: false, error: "Photo must be between 1 byte and 5 MB." };
    }
    photoBuffer = buf;
    photoMime = mime;
  }

  const clean = (v?: string | null) => (v && v.trim() ? v.trim() : null);

  return {
    ok: true,
    data: {
      campaign_id: d.campaign_id,
      post_url: clean(d.post_url),
      post_text: clean(d.post_text),
      repo_url: clean(d.repo_url),
      demo_url: clean(d.demo_url),
      pitch_text: clean(d.pitch_text),
      checkin_code_input: clean(d.checkin_code_input),
      tx_hash: clean(d.tx_hash),
      photoBuffer,
      photoMime,
    },
  };
}

export async function POST(req: NextRequest) {
  const t0 = log.start();

  // 1. Authenticate caller via Privy JWT
  let user: Awaited<ReturnType<typeof verifyPrivyRequest>>;
  try {
    user = await verifyPrivyRequest(req);
    if (!user.stellarAddress) {
      return NextResponse.json(
        {
          error: "Privy embedded Stellar wallet is not provisioned yet.",
          code: "WALLET_NOT_FOUND",
        },
        { status: 400 },
      );
    }
  } catch (err) {
    return NextResponse.json(
      { error: toastMessage(err) },
      { status: authStatusForError(err) },
    );
  }

  const wallet = user.stellarAddress;

  // 2. Parse JSON or multipart FormData
  const parsedInput = await parseSubmissionRequest(req);
  if (!parsedInput.ok) {
    return NextResponse.json({ error: parsedInput.error }, { status: 400 });
  }
  const input = parsedInput.data;

  // SSRF guard on user-provided URLs
  for (const [fieldName, urlVal] of [
    ["post_url", input.post_url],
    ["repo_url", input.repo_url],
    ["demo_url", input.demo_url],
  ] as const) {
    if (urlVal && !isSafePublicUrl(urlVal)) {
      return NextResponse.json(
        { error: `${fieldName} must be a valid public http(s) URL.` },
        { status: 400 },
      );
    }
  }

  try {
    const supabase = getSupabaseServer();

    // 3. Load campaign metadata + on-chain state + existing submissions
    const [
      { data: campaignData, error: campErr },
      onChain,
      { data: existingSub },
      { count: totalSubsCount },
    ] = await Promise.all([
      supabase
        .from("campaigns")
        .select("*")
        .eq("campaign_id", input.campaign_id)
        .maybeSingle(),
      queryVaultCampaign(input.campaign_id).catch(() => null),
      supabase
        .from("submissions")
        .select("id")
        .eq("campaign_id", input.campaign_id)
        .eq("wallet_address", wallet)
        .maybeSingle(),
      supabase
        .from("submissions")
        .select("id", { count: "exact", head: true })
        .eq("campaign_id", input.campaign_id),
    ]);

    if (campErr) {
      log.error("Failed to fetch campaign", campErr, {
        campaign_id: input.campaign_id,
      });
      return NextResponse.json(
        { error: "Failed to load campaign." },
        { status: 500 },
      );
    }

    const campaign = campaignData as CampaignRow | null;
    if (!campaign) {
      return NextResponse.json(
        { error: "Campaign not found." },
        { status: 404 },
      );
    }

    // 4. Enforce eligibility rules
    if (campaign.creator_wallet === wallet) {
      return NextResponse.json(
        { error: "Creators cannot submit entries to their own campaign." },
        { status: 403 },
      );
    }

    if (existingSub) {
      return NextResponse.json(
        { error: "You have already submitted an entry for this campaign." },
        { status: 409 },
      );
    }

    if (onChain) {
      const now = Math.floor(Date.now() / 1000);
      if (onChain.status !== "Active") {
        return NextResponse.json(
          { error: `Campaign is ${onChain.status.toLowerCase()} and no longer accepting submissions.` },
          { status: 409 },
        );
      }
      if (now >= onChain.ends_at) {
        return NextResponse.json(
          { error: "Campaign deadline has passed." },
          { status: 409 },
        );
      }
      if ((totalSubsCount ?? 0) >= onChain.max_participants) {
        return NextResponse.json(
          { error: "Campaign has reached its maximum number of participants." },
          { status: 409 },
        );
      }
    }

    if (
      campaign.entry_criteria === "min_xlm" &&
      typeof campaign.min_xlm === "number" &&
      campaign.min_xlm > 0
    ) {
      const balance = await fetchXlmBalance(wallet);
      if (balance < campaign.min_xlm) {
        return NextResponse.json(
          {
            error: `This campaign requires at least ${campaign.min_xlm} XLM (your balance: ${balance.toFixed(2)} XLM).`,
          },
          { status: 403 },
        );
      }
    }

    // Require linked X account ONLY when category === "social"
    if (campaign.category === "social") {
      let linkedTwitter = user.twitter;
      if (!linkedTwitter) {
        const { data: profile } = await supabase
          .from("profiles")
          .select("twitter")
          .eq("wallet_address", wallet)
          .maybeSingle();
        linkedTwitter = (profile?.twitter as string | null) ?? null;
      }
      if (!linkedTwitter) {
        return NextResponse.json(
          {
            error:
              "Link your X (Twitter) account in Profile before submitting to a Social Quest.",
          },
          { status: 403 },
        );
      }
    }

    // 5. Upload photo to Supabase Storage `quest-proofs` (if provided)
    let photoUrl: string | null = null;
    let photoHash: string | null = null;

    if (input.photoBuffer && input.photoMime) {
      photoHash = crypto
        .createHash("sha256")
        .update(input.photoBuffer)
        .digest("hex");
      const ext = ALLOWED_MIME_TO_EXT[input.photoMime] ?? "jpg";
      const storagePath = `${input.campaign_id}/${wallet}-${photoHash.slice(0, 12)}.${ext}`;

      const { error: uploadErr } = await supabase.storage
        .from("quest-proofs")
        .upload(storagePath, input.photoBuffer, {
          contentType: input.photoMime,
          upsert: true,
        });

      if (uploadErr) {
        log.error("Photo upload to quest-proofs failed", uploadErr, {
          campaign_id: input.campaign_id,
          wallet,
        });
        return NextResponse.json(
          { error: "Failed to upload proof photo. Please retry." },
          { status: 500 },
        );
      }

      const { data: publicData } = supabase.storage
        .from("quest-proofs")
        .getPublicUrl(storagePath);
      photoUrl = publicData.publicUrl;
    }

    // 6. Verify IRL check-in code against hash WITHOUT storing plaintext
    let checkinVerified = false;
    if (campaign.category === "irl") {
      if (!campaign.checkin_code_hash) {
        checkinVerified = true;
      } else if (input.checkin_code_input) {
        const computed = hashCheckinCode(input.checkin_code_input);
        checkinVerified = safeHashEqual(computed, campaign.checkin_code_hash);
      }
    }

    // 7. Insert submission row (reject concurrent duplicate via unique constraint)
    const { data: submission, error: insertErr } = await supabase
      .from("submissions")
      .insert({
        campaign_id: input.campaign_id,
        wallet_address: wallet,
        proof_type: campaign.category,
        post_url: input.post_url,
        post_text: input.post_text,
        repo_url: input.repo_url,
        demo_url: input.demo_url,
        pitch_text: input.pitch_text,
        photo_url: photoUrl,
        photo_hash: photoHash,
        checkin_verified: checkinVerified,
        tx_hash: input.tx_hash,
        verified: false,
        agent_verdict: null,
        agent_score: null,
        rubric_scores: null,
        agent_flags: null,
        agent_reasoning: null,
        submitted_at: new Date().toISOString(),
      })
      .select("*")
      .single();

    if (insertErr || !submission) {
      if (insertErr?.code === "23505") {
        return NextResponse.json(
          { error: "You have already submitted an entry for this campaign." },
          { status: 409 },
        );
      }
      log.error("Submission insert failed", insertErr, {
        campaign_id: input.campaign_id,
        wallet,
      });
      return NextResponse.json(
        { error: "Failed to save submission." },
        { status: 500 },
      );
    }

    // 8. Trigger AI Verifier in Next.js `after()` lifecycle if auto_verify=true
    const config = await getAgentConfig(input.campaign_id);
    if (config.auto_verify) {
      const runBg = () =>
        runVerifierForCampaign(input.campaign_id).catch((err) => {
          log.error("Async auto-verify failed", err, {
            campaign_id: input.campaign_id,
          });
        });
      try {
        after(runBg);
      } catch {
        // Fallback outside Next.js request context (e.g. unit tests)
        void runBg();
      }
    }

    log.end("Submission recorded", t0, {
      campaign_id: input.campaign_id,
      wallet,
      category: campaign.category,
      checkinVerified,
    });

    return NextResponse.json(
      {
        submission: submission as SubmissionWithVerdict,
        checkin_verified: checkinVerified,
        auto_verify_triggered: config.auto_verify,
      },
      { status: 201 },
    );
  } catch (err) {
    log.error("POST /api/submissions failed", err);
    return NextResponse.json(
      { error: toastMessage(err) },
      { status: 500 },
    );
  }
}
