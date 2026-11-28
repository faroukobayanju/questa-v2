/**
 * Distribution trigger — POST /api/agent/distribute
 *
 * Body: { campaign_id: number, force?: boolean }
 *
 * - When `force === true` (creator manual "Confirm & Distribute Prizes" for
 *   Hackathons/Contests), requires a valid Privy Bearer JWT whose Stellar
 *   wallet matches `campaign.creator_wallet`.
 * - When `force` is false/omitted, runs the gated autonomous distribution
 *   check (`auto_distribute === true` AND campaign filled or ended).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { distributeCampaignRewards } from "@/lib/agent/distribute";
import { isAppError, toastMessage } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import { getSupabaseServer } from "@/lib/supabase";

export const runtime = "nodejs";

const log = createRouteLogger("/api/agent/distribute");

const BodySchema = z.object({
  campaign_id: z.number().int().positive(),
  force: z.boolean().optional().default(false),
});

export async function POST(req: NextRequest) {
  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { campaign_id, force } = parsed.data;

  if (force) {
    let callerAddress: string | null = null;
    try {
      const user = await verifyPrivyRequest(req);
      callerAddress = user.stellarAddress;
      if (!callerAddress) {
        return NextResponse.json(
          { error: "Stellar wallet not provisioned for this account." },
          { status: 401 },
        );
      }
    } catch (err) {
      return NextResponse.json(
        { error: isAppError(err) ? err.userMessage : "Unauthorized" },
        { status: 401 },
      );
    }

    try {
      const supabase = getSupabaseServer();
      const { data: campaign, error } = await supabase
        .from("campaigns")
        .select("campaign_id, creator_wallet")
        .eq("campaign_id", campaign_id)
        .maybeSingle();

      if (error) {
        log.error("Failed to fetch campaign for force distribute", error, {
          campaign_id,
        });
        return NextResponse.json(
          { error: "Failed to verify campaign ownership." },
          { status: 500 },
        );
      }

      if (!campaign) {
        return NextResponse.json(
          { error: "Campaign not found." },
          { status: 404 },
        );
      }

      if (campaign.creator_wallet !== callerAddress) {
        return NextResponse.json(
          { error: "Only the campaign creator can force prize distribution." },
          { status: 403 },
        );
      }
    } catch (err) {
      log.error("Ownership verification failed", err, { campaign_id });
      return NextResponse.json(
        { error: toastMessage(err) },
        { status: 500 },
      );
    }
  }

  try {
    const result = await distributeCampaignRewards(campaign_id, { force });
    return NextResponse.json(result);
  } catch (err) {
    log.error("Distribute failed", err, { campaign_id, force });
    return NextResponse.json(
      {
        distributed: false,
        reason: "error",
        error: toastMessage(err),
      },
      { status: 500 },
    );
  }
}
