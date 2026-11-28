/**
 * Verifier Agent — POST /api/agent/verify
 *
 * Fail-closed authenticated trigger for running the AI Verifier Agent on a
 * campaign's unverified submissions.
 *
 * Auth (fail-closed):
 *   - `x-agent-secret` header matching configured `AGENT_SECRET` env var, OR
 *   - `Authorization: Bearer <privy-jwt>` belonging to `campaign.creator_wallet`
 *
 * Body: { campaign_id: number }
 */
import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isAppError, toastMessage } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import { getSupabaseServer } from "@/lib/supabase";
import { runVerifierForCampaign } from "./engine";

export const runtime = "nodejs";

const log = createRouteLogger("/api/agent/verify");

const BodySchema = z.object({
  campaign_id: z.number().int().positive(),
});

function timingSafeSecretMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  const t0 = log.start();

  // ── 1. Fail-closed Auth Gate ──────────────────────────────────────────────
  const providedSecret = req.headers.get("x-agent-secret");
  const authHeader = req.headers.get("authorization");
  const configuredSecret = process.env.AGENT_SECRET?.trim() ?? "";

  let isSecretAuthed = false;
  let callerStellarAddress: string | null = null;

  if (providedSecret !== null) {
    if (
      !configuredSecret ||
      !timingSafeSecretMatch(providedSecret, configuredSecret)
    ) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    isSecretAuthed = true;
  } else if (authHeader) {
    try {
      const user = await verifyPrivyRequest(req);
      if (!user.stellarAddress) {
        return NextResponse.json(
          { error: "Stellar wallet not provisioned for this account." },
          { status: 401 },
        );
      }
      callerStellarAddress = user.stellarAddress;
    } catch (err) {
      return NextResponse.json(
        { error: isAppError(err) ? err.userMessage : "Unauthorized" },
        { status: 401 },
      );
    }
  } else {
    // Neither x-agent-secret nor Authorization header provided — fail closed!
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // ── 2. Validate Body ──────────────────────────────────────────────────────
  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { campaign_id } = parsed.data;

  // ── 3. Verify Creator Ownership (for Privy JWT callers) ───────────────────
  if (!isSecretAuthed) {
    try {
      const supabase = getSupabaseServer();
      const { data: campaign, error } = await supabase
        .from("campaigns")
        .select("campaign_id, creator_wallet")
        .eq("campaign_id", campaign_id)
        .maybeSingle();

      if (error) {
        log.error("Failed to fetch campaign for authz", error, { campaign_id });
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

      if (campaign.creator_wallet !== callerStellarAddress) {
        return NextResponse.json(
          { error: "Only the campaign creator can trigger verification." },
          { status: 403 },
        );
      }
    } catch (err) {
      log.error("Campaign ownership check failed", err, { campaign_id });
      return NextResponse.json(
        { error: toastMessage(err) },
        { status: 500 },
      );
    }
  }

  // ── 4. Run Verifier Engine ────────────────────────────────────────────────
  try {
    const result = await runVerifierForCampaign(campaign_id);
    log.end("Verifier complete", t0, { campaign_id, ...result });
    return NextResponse.json(result);
  } catch (err) {
    log.error("Verifier run failed", err, { campaign_id });
    return NextResponse.json(
      { error: toastMessage(err) },
      { status: 500 },
    );
  }
}
