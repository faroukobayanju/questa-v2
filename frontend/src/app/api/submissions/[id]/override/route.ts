/**
 * POST /api/submissions/[id]/override
 *
 * Allows the authenticated campaign creator (`verifyPrivyRequest` matching
 * `campaign.creator_wallet`) to override an AI verdict (`"approved" | "rejected"`)
 * and optionally set `override_rank` (for ranked contests/hackathons).
 * Logs every override to `agent_actions`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isAppError, toastMessage } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import { getSupabaseServer, type SubmissionWithVerdict } from "@/lib/supabase";

export const runtime = "nodejs";

const log = createRouteLogger("/api/submissions/[id]/override");

const OverrideBodySchema = z.object({
  creator_override: z.enum(["approved", "rejected"]).nullable(),
  override_rank: z.number().int().positive().nullable().optional(),
  reasoning: z.string().max(500).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  let callerAddress: string;
  try {
    const user = await verifyPrivyRequest(req);
    if (!user.stellarAddress) {
      return NextResponse.json(
        { error: "Stellar wallet not provisioned for this account." },
        { status: 400 },
      );
    }
    callerAddress = user.stellarAddress;
  } catch (err) {
    const status =
      isAppError(err) &&
      (err.code === "UNAUTHORIZED" ||
        err.code === "PRIVY_AUTH_FAILED" ||
        err.code === "NOT_AUTHENTICATED" ||
        err.code === "SESSION_EXPIRED")
        ? 401
        : 500;
    return NextResponse.json({ error: toastMessage(err) }, { status });
  }

  const { id } = await context.params;
  const submissionId = Number(id);
  if (!Number.isInteger(submissionId) || submissionId <= 0) {
    return NextResponse.json(
      { error: "Invalid submission ID." },
      { status: 400 },
    );
  }

  const parsed = OverrideBodySchema.safeParse(
    await req.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid override payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { creator_override, override_rank, reasoning } = parsed.data;

  try {
    const supabase = getSupabaseServer();

    const { data: sub, error: subErr } = await supabase
      .from("submissions")
      .select("id, campaign_id, wallet_address, agent_verdict")
      .eq("id", submissionId)
      .maybeSingle();

    if (subErr) {
      log.error("Failed to fetch submission", subErr, { submissionId });
      return NextResponse.json(
        { error: "Failed to load submission." },
        { status: 500 },
      );
    }

    if (!sub) {
      return NextResponse.json(
        { error: "Submission not found." },
        { status: 404 },
      );
    }

    const { data: campaign, error: campErr } = await supabase
      .from("campaigns")
      .select("campaign_id, creator_wallet")
      .eq("campaign_id", sub.campaign_id)
      .maybeSingle();

    if (campErr || !campaign) {
      return NextResponse.json(
        { error: "Campaign not found." },
        { status: 404 },
      );
    }

    if (campaign.creator_wallet !== callerAddress) {
      return NextResponse.json(
        { error: "Only the campaign creator can override submission verdicts." },
        { status: 403 },
      );
    }

    const effectiveVerified =
      creator_override === "approved"
        ? true
        : creator_override === "rejected"
          ? false
          : sub.agent_verdict === "approve";

    const updateFields: Record<string, unknown> = {
      creator_override,
      verified: effectiveVerified,
    };
    if (override_rank !== undefined) {
      updateFields.override_rank = override_rank;
    }

    const { data: updated, error: updateErr } = await supabase
      .from("submissions")
      .update(updateFields)
      .eq("id", submissionId)
      .select("*")
      .single();

    if (updateErr || !updated) {
      log.error("Failed to update submission override", updateErr, {
        submissionId,
      });
      return NextResponse.json(
        { error: "Failed to apply override." },
        { status: 500 },
      );
    }

    // Audit log to agent_actions
    try {
      await supabase.from("agent_actions").insert({
        agent: "verifier",
        action_type: "creator_override",
        campaign_id: sub.campaign_id,
        wallet: sub.wallet_address,
        input: {
          submission_id: submissionId,
          creator_wallet: callerAddress,
          creator_override,
          override_rank: override_rank ?? null,
        },
        reasoning:
          reasoning?.trim() ||
          `Creator ${callerAddress.slice(0, 8)}... set override=${creator_override ?? "cleared"}${override_rank ? ` (rank #${override_rank})` : ""}.`,
        decision: creator_override ?? "cleared",
        confidence: 100,
        status: "confirmed",
      });
    } catch (logErr) {
      log.warn("Failed to log creator override to agent_actions", {
        error: logErr instanceof Error ? logErr.message : String(logErr),
      });
    }

    log.info("Creator override applied", {
      submissionId,
      campaign_id: sub.campaign_id,
      creator_override,
      override_rank,
    });

    return NextResponse.json({
      submission: updated as SubmissionWithVerdict,
    });
  } catch (err) {
    log.error("POST override failed", err, { submissionId });
    return NextResponse.json({ error: toastMessage(err) }, { status: 500 });
  }
}
