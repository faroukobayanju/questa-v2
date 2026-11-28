/**
 * QUESTA v2 — Centralized Soroban Reward Distribution Gate
 *
 * Computes exact BigInt stroop allocations from effective approved submissions,
 * commits a SHA-256 hash of the canonical verdicts JSON on-chain, and executes
 * `distribute_payouts` from the server-side Soroban operator wallet.
 *
 * SECURITY: imports the operator wallet — server-side only.
 */
import { isAppError } from "../errors";
import {
  checkAndClaimAction,
  confirmAction,
  failAction,
  getAgentConfig,
} from "../idempotency";
import { createRouteLogger } from "../logger";
import { queryVaultCampaign, type OnChainCampaign } from "../stellar";
import {
  getSupabaseServer,
  type CampaignRow,
  type SubmissionWithVerdict,
} from "../supabase";
import { computePayoutAllocations, type ApprovedEntry } from "./payout-math";
import { hashReasoning, operatorDistributePayouts } from "./wallet";

const log = createRouteLogger("agent/distribute");

export type DistributeResult = {
  distributed: boolean;
  txHash?: string;
  recipientsCount?: number;
  totalPaidStroops?: string;
  reasoningHash?: string;
  reason:
    | "forced"
    | "filled"
    | "ended"
    | "already_distributed"
    | "not_ready"
    | "auto_distribute_disabled"
    | "cancelled"
    | "in_progress"
    | "not_found"
    | "query_failed"
    | "agent_unavailable";
};

function isEffectiveApproved(sub: SubmissionWithVerdict): boolean {
  return (
    sub.creator_override === "approved" ||
    (!sub.creator_override && sub.agent_verdict === "approve")
  );
}

/**
 * Distribute campaign rewards on Soroban via the operator wallet.
 *
 * When `opts?.force !== true`, requires:
 *   1. `agent_config.auto_distribute === true`
 *   2. Campaign participant cap filled OR current time >= on-chain `ends_at`
 */
export async function distributeCampaignRewards(
  campaignId: number,
  opts?: { force?: boolean },
): Promise<DistributeResult> {
  const force = opts?.force === true;

  let onChain: OnChainCampaign | null;
  try {
    onChain = await queryVaultCampaign(campaignId);
  } catch (err) {
    log.error("On-chain campaign query failed", err, { campaignId });
    return { distributed: false, reason: "query_failed" };
  }

  if (!onChain) {
    return { distributed: false, reason: "not_found" };
  }
  if (onChain.status === "Distributed") {
    return { distributed: true, reason: "already_distributed" };
  }
  if (onChain.status === "Cancelled") {
    return { distributed: false, reason: "cancelled" };
  }

  const supabase = getSupabaseServer();

  const [{ data: campaignData, error: campaignError }, { data: subsData, error: subsError }] =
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

  if (campaignError) {
    log.error("Failed to load campaign metadata", campaignError, { campaignId });
    return { distributed: false, reason: "query_failed" };
  }

  if (subsError) {
    log.error("Failed to load campaign submissions", subsError, { campaignId });
    return { distributed: false, reason: "query_failed" };
  }

  const campaignRow = (campaignData as CampaignRow | null) ?? null;
  if (campaignRow?.distribute_tx_hash) {
    return {
      distributed: true,
      txHash: campaignRow.distribute_tx_hash,
      reason: "already_distributed",
    };
  }

  const submissions = (subsData as SubmissionWithVerdict[] | null) ?? [];

  const now = Math.floor(Date.now() / 1000);
  const full = submissions.length >= onChain.max_participants;
  const ended = now >= onChain.ends_at;

  if (!force) {
    const config = await getAgentConfig(campaignId);
    if (!config.auto_distribute) {
      return { distributed: false, reason: "auto_distribute_disabled" };
    }
    if (!full && !ended) {
      return { distributed: false, reason: "not_ready" };
    }
  }

  // Filter ONLY effective approved submissions
  const approvedSubs = submissions.filter(isEffectiveApproved);
  const approvedEntries: ApprovedEntry[] = approvedSubs.map((s) => ({
    wallet: s.wallet_address,
    score: s.agent_score,
    override_rank: s.override_rank,
    submitted_at: s.submitted_at,
  }));

  const payoutMode = campaignRow?.payout_mode ?? "equal_verified";
  const seedHex = `${campaignId}:${onChain.ends_at}:${approvedEntries
    .map((e) => e.wallet)
    .sort()
    .join(",")}`;

  const allocations = computePayoutAllocations({
    poolStroops: onChain.reward_pool,
    payoutMode,
    approved: approvedEntries,
    prizeTiers: campaignRow?.prize_tiers ?? undefined,
    numWinners: campaignRow?.num_winners ?? undefined,
    seedHex,
  });

  // Canonical verdicts payload for verifiable on-chain reasoning_hash
  const canonicalVerdicts = {
    campaign_id: campaignId,
    payout_mode: payoutMode,
    pool_stroops: onChain.reward_pool.toString(),
    verdicts: submissions.map((s) => ({
      wallet: s.wallet_address,
      agent_verdict: s.agent_verdict,
      agent_score: s.agent_score,
      creator_override: s.creator_override,
      override_rank: s.override_rank,
      effective_approved: isEffectiveApproved(s),
    })),
    allocations: allocations.map((a) => ({
      recipient: a.recipient,
      amount_stroops: a.amountStroops.toString(),
    })),
  };
  const reasoningHashHex = hashReasoning(JSON.stringify(canonicalVerdicts));

  // Claim idempotency slot before submitting on-chain tx
  let actionId: string;
  try {
    actionId = await checkAndClaimAction({
      agent: "verifier",
      action_type: "distribute_rewards",
      campaign_id: campaignId,
      input: {
        force,
        payoutMode,
        recipientsCount: allocations.length,
        reasoningHash: reasoningHashHex,
      },
    });
  } catch (err) {
    if (isAppError(err) && err.code === "IDEMPOTENCY_CONFLICT") {
      return { distributed: false, reason: "in_progress" };
    }
    throw err;
  }

  try {
    const reason: "forced" | "filled" | "ended" = force
      ? "forced"
      : full
        ? "filled"
        : "ended";

    const txHash = await operatorDistributePayouts({
      campaignId,
      recipients: allocations,
      reasoningHashHex,
    });

    const totalPaid = allocations.reduce(
      (acc, a) => acc + a.amountStroops,
      BigInt(0),
    );
    const reasoning = `Distributed campaign ${campaignId} (${reason}, mode=${payoutMode}): ${allocations.length} winner(s), ${totalPaid.toString()} stroops paid, reasoning_hash=${reasoningHashHex}.`;

    // Persist distribute_tx_hash on campaign row
    await supabase
      .from("campaigns")
      .update({ distribute_tx_hash: txHash })
      .eq("campaign_id", campaignId);

    // Persist per-winner payout_stroops on submissions rows
    for (const alloc of allocations) {
      await supabase
        .from("submissions")
        .update({ payout_stroops: Number(alloc.amountStroops) })
        .eq("campaign_id", campaignId)
        .eq("wallet_address", alloc.recipient);
    }

    await confirmAction(actionId, {
      tx_hash: txHash,
      reasoning,
      decision: "distribute",
      confidence: 100,
    });

    log.info("Soroban distribution complete", {
      campaignId,
      txHash,
      reason,
      recipientsCount: allocations.length,
      totalPaidStroops: totalPaid.toString(),
    });

    return {
      distributed: true,
      txHash,
      recipientsCount: allocations.length,
      totalPaidStroops: totalPaid.toString(),
      reasoningHash: reasoningHashHex,
      reason,
    };
  } catch (err) {
    const detail = errDetail(err);

    if (
      (isAppError(err) && err.context?.vaultErrorCode === 7) ||
      /already distributed/i.test(detail)
    ) {
      await confirmAction(actionId, {
        reasoning: "already distributed on-chain",
        decision: "distribute",
      }).catch(() => {});
      return { distributed: true, reason: "already_distributed" };
    }

    await failAction(actionId, detail).catch(() => {});

    if (isAppError(err) && err.code === "AGENT_WALLET_MISSING") {
      log.error(
        "Operator wallet not configured (STELLAR_OPERATOR_SECRET) — cannot distribute",
        err,
        { campaignId },
      );
      return { distributed: false, reason: "agent_unavailable" };
    }

    log.error("Soroban distribution failed", err, { campaignId });
    throw err;
  }
}

function errDetail(err: unknown): string {
  const e = err as { message?: string; context?: { detail?: string } };
  return (
    [e?.context?.detail, e?.message].filter(Boolean).join(" ") || String(err)
  );
}
