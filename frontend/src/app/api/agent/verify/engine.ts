/**
 * QUESTA v2 — Verifier Engine & 4-Vector Sybil Detection
 *
 * Pure sybil detection helpers + server-side `runVerifierForCampaign` runner.
 * Kept in a dedicated module (outside route.ts) so Next.js App Router route
 * exports remain strictly compliant while both `/api/agent/verify`,
 * `/api/submissions`, and unit tests can import directly without HTTP loopback.
 */
import crypto from "crypto";
import { z } from "zod";
import { isAppError } from "@/lib/errors";
import {
  checkAndClaimAction,
  confirmAction,
  failAction,
  getAgentConfig,
} from "@/lib/idempotency";
import { createRouteLogger } from "@/lib/logger";
import {
  getSupabaseServer,
  type CampaignCategory,
  type CampaignRow,
  type SubmissionWithVerdict,
} from "@/lib/supabase";
import { distributeCampaignRewards } from "@/lib/agent/distribute";
import { llmCall } from "@/lib/agent/llm";
import {
  fetchProofEvidence,
  type FetchedEvidence,
} from "@/lib/agent/proof-fetchers";

const log = createRouteLogger("/api/agent/verify/engine");

// ── Sybil Detection (Pure, Testable) ──────────────────────────────────────────

export interface SybilSubmissionInput {
  wallet_address: string;
  post_url?: string | null;
  post_text?: string | null;
  pitch_text?: string | null;
  repo_url?: string | null;
  photo_hash?: string | null;
  oembed_text?: string | null;
  oembed_author_url?: string | null;
}

export interface SybilContext {
  seenContentHashes: Map<string, string>;
  seenPhotoHashes: Map<string, string>;
  seenRepos: Map<string, string>;
  seenHandles: Map<string, string>;
}

const RESERVED_X_PATHS = new Set([
  "i",
  "intent",
  "home",
  "search",
  "explore",
  "hashtag",
  "share",
  "status",
]);

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function hashNormalizedText(text: string): string | null {
  const norm = normalizeText(text);
  if (!norm) return null;
  return crypto.createHash("sha256").update(norm, "utf8").digest("hex");
}

export function normalizeRepoUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const path = parsed.pathname
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .toLowerCase();
    if (!path || path === "/") return null;
    return `${host}${path}`;
  } catch {
    return trimmed
      .toLowerCase()
      .replace(/^https?:\/\/(www\.)?/, "")
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "") || null;
  }
}

export function extractXHandle(url: string): string | null {
  const m =
    url.match(/(?:twitter\.com|x\.com)\/([A-Za-z0-9_]+)(?:\/|$|\?)/i);
  if (!m) return null;
  const handle = m[1].toLowerCase();
  if (RESERVED_X_PATHS.has(handle)) return null;
  return handle;
}

function recordInContext(sub: SybilSubmissionInput, ctx: SybilContext): void {
  const wallet = sub.wallet_address;

  for (const field of [sub.post_text, sub.pitch_text, sub.oembed_text]) {
    if (field) {
      const h = hashNormalizedText(field);
      if (h && !ctx.seenContentHashes.has(h)) {
        ctx.seenContentHashes.set(h, wallet);
      }
    }
  }

  if (sub.photo_hash) {
    const ph = sub.photo_hash.trim().toLowerCase();
    if (ph && !ctx.seenPhotoHashes.has(ph)) {
      ctx.seenPhotoHashes.set(ph, wallet);
    }
  }

  if (sub.repo_url) {
    const repo = normalizeRepoUrl(sub.repo_url);
    if (repo && !ctx.seenRepos.has(repo)) {
      ctx.seenRepos.set(repo, wallet);
    }
  }

  for (const urlField of [sub.post_url, sub.oembed_author_url]) {
    if (urlField) {
      const handle = extractXHandle(urlField);
      if (handle && !ctx.seenHandles.has(handle)) {
        ctx.seenHandles.set(handle, wallet);
      }
    }
  }
}

/**
 * Create a SybilContext pre-seeded with previously submitted entries so
 * cross-batch sybil attacks are caught against the full campaign history.
 */
export function createSybilContext(
  existingSubmissions: SybilSubmissionInput[] = [],
): SybilContext {
  const ctx: SybilContext = {
    seenContentHashes: new Map(),
    seenPhotoHashes: new Map(),
    seenRepos: new Map(),
    seenHandles: new Map(),
  };
  for (const sub of existingSubmissions) {
    recordInContext(sub, ctx);
  }
  return ctx;
}

/**
 * Evaluate a submission against the 4 sybil vectors and update the context:
 *   1. `duplicate_content`     — duplicate normalized `post_text` or `pitch_text` across wallets
 *   2. `duplicate_photo`       — duplicate `photo_hash` across wallets
 *   3. `duplicate_repo`        — duplicate normalized `repo_url` across wallets
 *   4. `shared_twitter_handle` — same X/Twitter handle used by different wallets
 */
export function detectSybilFlags(
  sub: SybilSubmissionInput,
  ctx: SybilContext,
): string[] {
  const flags = new Set<string>();
  const wallet = sub.wallet_address;

  // 1. Duplicate normalized text (post_text / pitch_text / fetched oembed_text)
  for (const field of [sub.post_text, sub.pitch_text, sub.oembed_text]) {
    if (!field) continue;
    const h = hashNormalizedText(field);
    if (!h) continue;
    const existing = ctx.seenContentHashes.get(h);
    if (existing && existing !== wallet) {
      flags.add("duplicate_content");
    } else if (!existing) {
      ctx.seenContentHashes.set(h, wallet);
    }
  }

  // 2. Duplicate photo_hash
  if (sub.photo_hash) {
    const ph = sub.photo_hash.trim().toLowerCase();
    if (ph) {
      const existing = ctx.seenPhotoHashes.get(ph);
      if (existing && existing !== wallet) {
        flags.add("duplicate_photo");
      } else if (!existing) {
        ctx.seenPhotoHashes.set(ph, wallet);
      }
    }
  }

  // 3. Duplicate normalized repo_url
  if (sub.repo_url) {
    const repo = normalizeRepoUrl(sub.repo_url);
    if (repo) {
      const existing = ctx.seenRepos.get(repo);
      if (existing && existing !== wallet) {
        flags.add("duplicate_repo");
      } else if (!existing) {
        ctx.seenRepos.set(repo, wallet);
      }
    }
  }

  // 4. Shared X/Twitter handle (submitted post_url + server-fetched oembed_author_url)
  for (const urlField of [sub.post_url, sub.oembed_author_url]) {
    if (!urlField) continue;
    const handle = extractXHandle(urlField);
    if (!handle) continue;
    const existing = ctx.seenHandles.get(handle);
    if (existing && existing !== wallet) {
      flags.add("shared_twitter_handle");
    } else if (!existing) {
      ctx.seenHandles.set(handle, wallet);
    }
  }

  return Array.from(flags);
}

// ── LLM Output Schema & Fail-Closed Decision Logic ────────────────────────────

const VerifierOutputSchema = z.object({
  fulfills: z.boolean(),
  quality_score: z.number().min(0).max(100),
  rubric_scores: z.record(z.string(), z.number().min(0).max(100)).optional().default({}),
  flags: z.array(z.string()).default([]),
  reasoning: z.string(),
});

type VerifierOutput = z.infer<typeof VerifierOutputSchema>;

const HARD_REJECT_FLAGS = new Set([
  "duplicate_content",
  "duplicate_photo",
  "duplicate_repo",
  "shared_twitter_handle",
  "invalid_checkin_code",
  "repo_unreachable",
  "ssrf_blocked",
  "missing_photo",
  "missing_repo_url",
  "invalid_repo_url",
]);

export interface VerifierRunResult {
  processed: number;
  approved: number;
  rejected: number;
  flagged: number;
  distribute_tx?: string;
}

/**
 * Run the AI Verifier pipeline for all unverified submissions in `campaignId`.
 * Loads ALL existing submissions first so sybil checks run across previously
 * verified entries as well as the current batch.
 */
export async function runVerifierForCampaign(
  campaignId: number,
): Promise<VerifierRunResult> {
  const supabase = getSupabaseServer();

  const [{ data: campaignData }, { data: allSubsData, error: subErr }] =
    await Promise.all([
      supabase
        .from("campaigns")
        .select("*")
        .eq("campaign_id", campaignId)
        .maybeSingle(),
      supabase
        .from("submissions")
        .select("*")
        .eq("campaign_id", campaignId)
        .order("submitted_at", { ascending: true }),
    ]);

  if (subErr) {
    log.error("Failed to fetch submissions", subErr, { campaignId });
    throw new Error(`Failed to fetch submissions: ${subErr.message}`);
  }

  const campaign = (campaignData as CampaignRow | null) ?? null;
  const allSubmissions = (allSubsData as SubmissionWithVerdict[] | null) ?? [];

  const alreadyVerified = allSubmissions.filter((s) => s.agent_verdict !== null);
  const unverified = allSubmissions.filter((s) => s.agent_verdict === null);

  if (unverified.length === 0) {
    log.info("No unverified submissions", { campaignId });
    return { processed: 0, approved: 0, rejected: 0, flagged: 0 };
  }

  const config = await getAgentConfig(campaignId);
  const sybilCtx = createSybilContext(alreadyVerified);
  const category: CampaignCategory = campaign?.category ?? "social";

  let approved = 0;
  let rejected = 0;
  let flagged = 0;

  for (const sub of unverified) {
    let actionId: string | null = null;

    try {
      actionId = await checkAndClaimAction({
        agent: "verifier",
        action_type: "verify_submission",
        campaign_id: campaignId,
        wallet: sub.wallet_address,
        input: {
          submission_id: sub.id,
          proof_type: sub.proof_type,
          post_url: sub.post_url,
          repo_url: sub.repo_url,
        },
      });
    } catch (err) {
      if (isAppError(err) && err.code === "IDEMPOTENCY_CONFLICT") {
        log.info("Skipping already-claimed submission", {
          campaignId,
          wallet: sub.wallet_address,
        });
        continue;
      }
      log.error("Idempotency claim failed", err, {
        campaignId,
        wallet: sub.wallet_address,
      });
      continue;
    }

    try {
      // 1. Fetch verifiable external evidence
      let evidence: FetchedEvidence;
      if (category === "irl") {
        // Plaintext check-in codes are never persisted; use `sub.checkin_verified`
        // computed at submission time against `campaign.checkin_code_hash`.
        evidence = await fetchProofEvidence(
          "irl",
          { photo_url: sub.photo_url },
          {
            title: campaign?.title,
            description: campaign?.description,
            checkin_code_hash: null,
            irl_location: campaign?.irl_location,
            require_photo: campaign?.require_photo,
          },
        );
        const requiresCode = Boolean(campaign?.checkin_code_hash);
        const checkinOk = !requiresCode || Boolean(sub.checkin_verified);
        evidence.checkin_verified = checkinOk;
        evidence.data.checkin_verified = checkinOk;
        if (!checkinOk && !evidence.flags.includes("invalid_checkin_code")) {
          evidence.flags.push("invalid_checkin_code");
          evidence.summary = `IRL check-in code did not match campaign hash. ${evidence.summary}`;
        }
      } else {
        evidence = await fetchProofEvidence(
          category,
          {
            post_url: sub.post_url,
            post_text: sub.post_text,
            repo_url: sub.repo_url,
            demo_url: sub.demo_url,
            pitch_text: sub.pitch_text,
            photo_url: sub.photo_url,
          },
          {
            title: campaign?.title,
            description: campaign?.description,
            checkin_code_hash: campaign?.checkin_code_hash,
            irl_location: campaign?.irl_location,
            require_photo: campaign?.require_photo,
          },
        );
      }

      const oembedText =
        typeof evidence.data.oembed_text === "string"
          ? evidence.data.oembed_text
          : null;
      const oembedAuthorUrl =
        typeof evidence.data.oembed_author_url === "string"
          ? evidence.data.oembed_author_url
          : null;

      // 2. Run 4-vector cross-wallet sybil detection (including server-fetched oEmbed text & author URL)
      const sybilFlags = detectSybilFlags(
        {
          ...sub,
          oembed_text: oembedText,
          oembed_author_url: oembedAuthorUrl,
        },
        sybilCtx,
      );

      // 3. LLM evaluation with full campaign brief, rubric, knowledge base, and fetched evidence
      const rubricText =
        campaign?.rubric && campaign.rubric.length > 0
          ? campaign.rubric
              .map((r) => `- ${r.name} (weight ${r.weight}%): ${r.description}`)
              .join("\n")
          : "No custom rubric — score overall fulfillment, authenticity, and quality (0-100).";

      const systemPrompt = `You are the Questa Verifier Agent. Evaluate quest, hackathon, creative contest, and IRL attendance submissions fairly against the campaign brief, rubric, knowledge base, and server-fetched proof evidence. For "follow" and "like_repost" social quests, participants complete the action directly on X and do not need an original post URL or hashtags; approve if their confirmation matches the quest and there are no sybil/spam flags. Output ONLY valid JSON.`;

      const userPrompt = `Campaign Brief:
- Title: ${campaign?.title ?? `Campaign #${campaignId}`}
- Category: ${category}
- Description: ${campaign?.description ?? "N/A"}
- Quest Type: ${campaign?.quest_type ?? "N/A"}
- Required Hashtags: ${campaign?.required_hashtags ?? "none"}
- Follow Handle: ${campaign?.follow_handle ?? "none"}
- IRL Location: ${campaign?.irl_location ?? "N/A"}
- Require Photo: ${campaign?.require_photo ? "yes" : "no"}
- Knowledge Base / Judging Notes: ${campaign?.knowledge_base ?? "none"}

Scoring Rubric:
${rubricText}

Submission:
- Wallet: ${sub.wallet_address}
- Proof Type: ${sub.proof_type}
- Post URL: ${sub.post_url ?? "none"}
- Post Text: ${sub.post_text ?? "none"}
- Repo URL: ${sub.repo_url ?? "none"}
- Demo URL: ${sub.demo_url ?? "none"}
- Pitch Text: ${sub.pitch_text ?? "none"}
- Photo URL: ${sub.photo_url ?? "none"}
- Check-in Verified: ${sub.checkin_verified}
- Submitted At: ${sub.submitted_at}

Server-Fetched Proof Evidence:
- Summary: ${evidence.summary}
- Evidence Flags: ${evidence.flags.join(", ") || "none"}
- Evidence Data: ${JSON.stringify(evidence.data).slice(0, 3000)}

Pre-Flagged Sybil Signals:
- ${sybilFlags.join(", ") || "none"}

Evaluate this submission and return ONLY JSON:
{
  "fulfills": boolean,
  "quality_score": number (0-100),
  "rubric_scores": { "<criterion_name>": number (0-100) },
  "flags": string[] (e.g. ["spam", "off_topic", "low_effort", "missing_hashtag"]),
  "reasoning": string (2-3 clear sentences explaining your score and decision)
}`;

      const llmOut: VerifierOutput = await llmCall(
        { system: systemPrompt, user: userPrompt, maxTokens: 450, temperature: 0.2 },
        VerifierOutputSchema,
      );

      const allFlags = Array.from(
        new Set([...sybilFlags, ...evidence.flags, ...llmOut.flags]),
      );

      // 4. Deterministic fail-closed decision rules
      let decision: "approve" | "reject" | "flag_for_human";
      const hasHardReject = allFlags.some((f) => HARD_REJECT_FLAGS.has(f));

      if (hasHardReject) {
        decision = "reject";
      } else if (!llmOut.fulfills || llmOut.quality_score < config.quality_threshold) {
        decision = "reject";
      } else if (
        llmOut.quality_score < config.quality_threshold + 15 ||
        allFlags.length > 0
      ) {
        decision = "flag_for_human";
      } else {
        decision = "approve";
      }

      // 5. Persist verdict + evidence to Supabase (throw on DB error so catch calls failAction)
      const { error: updateErr } = await supabase
        .from("submissions")
        .update({
          agent_verdict: decision,
          agent_score: llmOut.quality_score,
          rubric_scores: llmOut.rubric_scores,
          agent_flags: allFlags,
          agent_reasoning: llmOut.reasoning,
          agent_action_id: actionId,
          fetched_evidence: evidence as unknown as Record<string, unknown>,
          verified: decision === "approve",
        })
        .eq("id", sub.id);

      if (updateErr) {
        throw new Error(`Failed to persist submission verdict: ${updateErr.message}`);
      }

      await confirmAction(actionId, {
        reasoning: llmOut.reasoning,
        decision,
        confidence: llmOut.quality_score,
      });

      if (decision === "approve") approved++;
      else if (decision === "flag_for_human") flagged++;
      else rejected++;

      log.info("Submission verified", {
        campaignId,
        wallet: sub.wallet_address,
        decision,
        score: llmOut.quality_score,
        flags: allFlags,
      });
    } catch (err) {
      log.error("Failed to verify submission", err, {
        campaignId,
        wallet: sub.wallet_address,
      });
      if (actionId) {
        await failAction(
          actionId,
          err instanceof Error ? err.message : String(err),
        ).catch(() => {});
      }
      // Fail-closed
      rejected++;
    }
  }

  // 6. Auto-distribute if enabled
  let distributeTxHash: string | undefined;
  if (config.auto_distribute) {
    try {
      const distRes = await distributeCampaignRewards(campaignId, {
        force: false,
      });
      if (distRes.distributed && distRes.txHash) {
        distributeTxHash = distRes.txHash;
      }
      log.info("Auto-distribute check complete", { campaignId, ...distRes });
    } catch (err) {
      log.error("Auto-distribution failed", err, { campaignId });
    }
  }

  return {
    processed: unverified.length,
    approved,
    rejected,
    flagged,
    distribute_tx: distributeTxHash,
  };
}
