/**
 * GET /api/campaigns/[id]/checkin-code
 *
 * Returns the plaintext IRL check-in code from `campaign_secrets` strictly
 * to the authenticated campaign creator (`verifyPrivyRequest` matching
 * `campaign.creator_wallet`).
 */
import { NextRequest, NextResponse } from "next/server";
import { isAppError, toastMessage } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import { getSupabaseServer } from "@/lib/supabase";

export const runtime = "nodejs";

const log = createRouteLogger("/api/campaigns/[id]/checkin-code");

export async function GET(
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
  const campaignId = Number(id);
  if (!Number.isInteger(campaignId) || campaignId <= 0) {
    return NextResponse.json({ error: "Invalid campaign ID." }, { status: 400 });
  }

  try {
    const supabase = getSupabaseServer();

    const { data: campaign, error: campErr } = await supabase
      .from("campaigns")
      .select("campaign_id, creator_wallet, category")
      .eq("campaign_id", campaignId)
      .maybeSingle();

    if (campErr) {
      log.error("Failed to fetch campaign", campErr, { campaignId });
      return NextResponse.json(
        { error: "Failed to load campaign." },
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
        { error: "Only the campaign creator can view the IRL check-in code." },
        { status: 403 },
      );
    }

    const { data: secret, error: secErr } = await supabase
      .from("campaign_secrets")
      .select("checkin_code_plain")
      .eq("campaign_id", campaignId)
      .maybeSingle();

    if (secErr) {
      log.error("Failed to fetch campaign_secrets", secErr, { campaignId });
      return NextResponse.json(
        { error: "Failed to load check-in code." },
        { status: 500 },
      );
    }

    return NextResponse.json({
      checkinCode: secret?.checkin_code_plain ?? null,
    });
  } catch (err) {
    log.error("GET checkin-code failed", err, { campaignId });
    return NextResponse.json({ error: toastMessage(err) }, { status: 500 });
  }
}
