/**
 * GET /api/agent/actions?agent=verifier&limit=50
 *
 * Personal agent feed. Requires a Privy Bearer token and returns only:
 *   - actions on the caller's own Stellar wallet (their submissions, questions, payouts)
 *   - actions on campaigns the caller created
 * plus a summary of the caller's own activity.
 */
import { NextRequest, NextResponse } from "next/server";
import { isAppError } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import { getSupabaseServer } from "@/lib/supabase";

export const runtime = "nodejs";

const log = createRouteLogger("/api/agent/actions");

const AGENTS = new Set(["verifier", "copilot", "concierge"]);

export async function GET(req: NextRequest) {
  let wallet: string;
  try {
    const user = await verifyPrivyRequest(req);
    if (!user.stellarAddress) {
      return NextResponse.json({ error: "No Stellar wallet on this account yet." }, { status: 400 });
    }
    wallet = user.stellarAddress;
  } catch (err) {
    if (isAppError(err)) {
      return NextResponse.json({ error: "Sign in to see your agent activity." }, { status: 401 });
    }
    log.error("Auth check failed", err);
    return NextResponse.json({ error: "Could not verify your session." }, { status: 500 });
  }

  const { searchParams } = new URL(req.url);
  const agentParam = searchParams.get("agent");
  const agent = agentParam && AGENTS.has(agentParam) ? agentParam : undefined;
  const limitRaw = Number(searchParams.get("limit") ?? 50);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 200) : 50;

  try {
    const supabase = getSupabaseServer();

    const [{ data: ownCampaigns, error: campErr }, { data: subs, error: subErr }] = await Promise.all([
      supabase.from("campaigns").select("campaign_id, title").eq("creator_wallet", wallet),
      supabase
        .from("submissions")
        .select("campaign_id, verified, agent_verdict, creator_override, payout_stroops")
        .eq("wallet_address", wallet),
    ]);
    if (campErr) throw campErr;
    if (subErr) throw subErr;

    const createdIds = (ownCampaigns ?? []).map((c) => Number(c.campaign_id));

    let query = supabase
      .from("agent_actions")
      .select("id, agent, action_type, campaign_id, wallet, reasoning, decision, confidence, tx_hash, status, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);

    query = createdIds.length
      ? query.or(`wallet.eq.${wallet},campaign_id.in.(${createdIds.join(",")})`)
      : query.eq("wallet", wallet);
    if (agent) query = query.eq("agent", agent);

    const { data: actions, error: actErr } = await query;
    if (actErr) throw actErr;

    // Rows on the caller's own campaigns are returned in full so creators can review them.
    const submissions = subs ?? [];
    const earnedStroops = submissions.reduce(
      (sum, s) => sum + BigInt(s.payout_stroops ?? 0),
      BigInt(0),
    );

    return NextResponse.json({
      wallet,
      actions: (actions ?? []).map((a) => ({
        ...a,
        scope: a.wallet === wallet ? "you" : "your_campaign",
      })),
      summary: {
        submissions: submissions.length,
        approved: submissions.filter((s) => s.verified).length,
        rejected: submissions.filter((s) => !s.verified && s.agent_verdict === "reject").length,
        pending: submissions.filter((s) => !s.verified && !s.agent_verdict).length,
        earned_xlm: Number(earnedStroops) / 1e7,
        campaigns_created: createdIds.length,
      },
    });
  } catch (err) {
    log.error("Failed to load personal agent feed", err);
    return NextResponse.json({ error: "Could not load your agent activity." }, { status: 500 });
  }
}
