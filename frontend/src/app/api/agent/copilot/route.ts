/**
 * Campaign Copilot — POST /api/agent/copilot
 *
 * Two modes:
 *   1. `compose`  — natural-language brief -> complete v2 Stellar campaign config
 *                   across all 4 categories (`social`, `hackathon`, `contest`, `irl`)
 *   2. `insights` — Stellar/XLM campaign metrics + Supabase submission quality
 *                   distribution -> actionable creator recommendations
 *
 * Every recommendation is logged to `agent_actions`.
 */
import { NextRequest, NextResponse } from "next/server";
import { llmCall } from "@/lib/agent/llm";
import { isAppError } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { getSupabaseServer } from "@/lib/supabase";
import {
  ComposeOutputSchema,
  CopilotBodySchema,
  InsightsOutputSchema,
  type ComposeOutput,
} from "./schemas";

export const runtime = "nodejs";

const log = createRouteLogger("/api/agent/copilot");

function checkEconomics(config: ComposeOutput): string | null {
  if (config.payout_mode === "equal_verified") {
    const perParticipant = config.reward_suggestion / config.max_participants;
    if (perParticipant < 0.1) {
      return `Warning: reward per participant is low (${perParticipant.toFixed(3)} XLM). Consider reducing max_participants or increasing reward_suggestion.`;
    }
  }
  if (config.payout_mode === "ranked_tiers" && config.prize_tiers) {
    const sumPct = config.prize_tiers.reduce((acc, t) => acc + t.pct, 0);
    if (sumPct > 100) {
      return `Warning: prize_tiers percentages sum to ${sumPct}% (exceeds 100%).`;
    }
  }
  if (config.duration_days < 2 && config.max_participants > 500) {
    return `Warning: ${config.duration_days}-day campaign with ${config.max_participants} spots may not fill. Consider extending to at least 5 days.`;
  }
  return null;
}

export async function POST(req: NextRequest) {
  const t0 = log.start();

  const parsed = CopilotBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const body = parsed.data;

  // ── Mode: compose ──────────────────────────────────────────────────────────
  if (body.mode === "compose") {
    const brief = body.brief.trim();
    if (!brief) {
      return NextResponse.json({ error: "brief is required" }, { status: 400 });
    }

    const system = `You are a campaign designer for Questa. Turn the creator's brief into a complete campaign configuration tailored strictly to the creator's own brand, topic, and audience.

Rules:
- Stay strictly on the creator's topic and brand. Do NOT mention Stellar, Soroban, Questa, or Web3 in the title, description, or hashtags unless the creator's brief explicitly mentions them.
- Write plain, direct copy. No em dashes, no buzzwords, and no generic filler.
- category: "social" (X/Twitter quests), "hackathon" (GitHub + demo builds), "contest" (memes/art/videos/threads), or "irl" (physical meetups/events)
- quest_type: "post_original" | "like_repost" | "follow" | "quote_tweet"
- entry_criteria: "none" | "min_xlm" (use "none" unless brief mentions an XLM balance requirement)
- min_xlm: number >= 0 when entry_criteria === "min_xlm", else null
- required_hashtags: for "post_original" or "quote_tweet", 1-3 comma-separated tags relevant ONLY to the creator's brief (no # prefix); for "follow", "like_repost", or non-social categories, return ""
- follow_handle: handle without @ only for follow quests, else null
- rubric: 3-4 scored criteria whose weights sum to 100
- payout_mode: "equal_verified" (best for social/irl), "ranked_tiers" (best for hackathon/contest), or "lucky_draw"
- prize_tiers: when payout_mode === "ranked_tiers", provide 3-5 tiers (e.g. 1st 50%, 2nd 30%, 3rd 20%), else null
- num_winners: when payout_mode === "lucky_draw", provide positive integer, else null
- irl_location: city/venue string when category === "irl", else null
- require_photo: true for irl/visual contests if appropriate, else false
- duration_days: 1-30 based on the brief
- reward_suggestion: total XLM pool (typically 25-2000 XLM, or whatever the brief specifies)
- max_participants: realistic cap (10-1000, or whatever the brief specifies)
- economic_warning: null or a concise warning if economics look problematic
- reasoning: one concise sentence explaining key choices
Output ONLY valid JSON.`;

    const user = `Campaign brief: "${brief}"

Return JSON matching:
{
  "title": string (<=70 chars),
  "description": string (120-280 chars),
  "category": "social"|"hackathon"|"contest"|"irl",
  "quest_type": "post_original"|"like_repost"|"follow"|"quote_tweet",
  "entry_criteria": "none"|"min_xlm",
  "min_xlm": number|null,
  "required_hashtags": string,
  "follow_handle": string|null,
  "rubric": [{ "name": string, "weight": number, "description": string }],
  "payout_mode": "equal_verified"|"ranked_tiers"|"lucky_draw",
  "prize_tiers": [{ "rank": number, "label": string, "pct": number }] | null,
  "num_winners": number|null,
  "irl_location": string|null,
  "require_photo": boolean,
  "duration_days": number,
  "reward_suggestion": number,
  "max_participants": number,
  "reasoning": string,
  "economic_warning": string|null
}`;

    try {
      const result = await llmCall(
        { system, user, maxTokens: 750, temperature: 0.6 },
        ComposeOutputSchema,
      );

      const econCheck = result.economic_warning ?? checkEconomics(result);

      try {
        const supabase = getSupabaseServer();
        await supabase.from("agent_actions").insert({
          agent: "copilot",
          action_type: "compose_campaign",
          input: { brief, category: result.category },
          reasoning: result.reasoning,
          decision: "compose",
          confidence: 90,
          status: "confirmed",
        });
      } catch (logErr) {
        log.warn("Failed to log copilot compose action", {
          error: logErr instanceof Error ? logErr.message : String(logErr),
        });
      }

      log.end("Copilot compose complete", t0, { category: result.category });
      return NextResponse.json({ ...result, economic_warning: econCheck });
    } catch (err) {
      log.error("Copilot compose failed", err);
      if (isAppError(err)) {
        return NextResponse.json({ error: err.userMessage }, { status: 500 });
      }
      return NextResponse.json({ error: "Composition failed" }, { status: 500 });
    }
  }

  // ── Mode: insights ─────────────────────────────────────────────────────────
  const campaignId = body.campaign_id;
  const now = Date.now() / 1000;
  const totalSec = body.ends_at - body.created_at;
  const elapsedSec = Math.max(0, now - body.created_at);
  const daysLeft = Math.round(Math.max(0, body.ends_at - now) / 86400);
  const fillPct =
    body.max_participants > 0
      ? Math.round((body.participant_count / body.max_participants) * 100)
      : 0;
  const timeElapsedPct =
    totalSec > 0 ? Math.round((elapsedSec / totalSec) * 100) : 100;

  // Enrich with real submission quality distribution from Supabase
  let qualityStats = {
    total: body.submissions.length,
    approved: 0,
    rejected: 0,
    flagged: 0,
    pending: 0,
    avgScore: null as number | null,
  };

  if (campaignId) {
    try {
      const supabase = getSupabaseServer();
      const { data: subRows } = await supabase
        .from("submissions")
        .select("agent_verdict, agent_score, creator_override")
        .eq("campaign_id", campaignId);

      if (subRows && subRows.length > 0) {
        const scores: number[] = [];
        let approved = 0;
        let rejected = 0;
        let flagged = 0;
        let pending = 0;

        for (const r of subRows) {
          const eff = r.creator_override ?? r.agent_verdict;
          if (eff === "approve" || eff === "approved") approved++;
          else if (eff === "reject" || eff === "rejected") rejected++;
          else if (eff === "flag_for_human") flagged++;
          else pending++;
          if (typeof r.agent_score === "number") scores.push(r.agent_score);
        }

        qualityStats = {
          total: subRows.length,
          approved,
          rejected,
          flagged,
          pending,
          avgScore:
            scores.length > 0
              ? Math.round(
                  (scores.reduce((a, b) => a + b, 0) / scores.length) * 10,
                ) / 10
              : null,
        };
      }
    } catch {
      // Non-fatal — continue with request metrics
    }
  }

  const system = `You are a Web3 campaign performance analyst for QUESTA on the Stellar (Soroban) blockchain. Analyze campaign metrics and submission quality distribution to give concrete, actionable creator recommendations. Output ONLY valid JSON.`;

  const user = `Campaign: "${body.title}"
Category: ${body.category ?? body.platform ?? "social"}, Status: ${body.status}
Description: ${body.description}
Escrowed Reward Pool: ${body.reward_pool_xlm} XLM

Participation Metrics:
- ${body.participant_count}/${body.max_participants} spots (${fillPct}%)
- ${timeElapsedPct}% through timeline, ${daysLeft} days left

Submission Quality Distribution:
- Total recorded submissions: ${qualityStats.total}
- Approved: ${qualityStats.approved}, Flagged for review: ${qualityStats.flagged}, Rejected: ${qualityStats.rejected}, Pending: ${qualityStats.pending}
- Average AI quality score: ${qualityStats.avgScore !== null ? `${qualityStats.avgScore}/100` : "N/A"}

Return JSON:
{
  "participation_rate": number,
  "velocity": "fast"|"steady"|"slow",
  "projected_fill": "full"|"partial"|"low",
  "content_diversity_hint": string,
  "top_recommendation": string,
  "additional_tips": string[],
  "sentiment": "strong"|"good"|"weak",
  "sentiment_label": string,
  "urgency": "high"|"medium"|"low",
  "urgency_message": string
}`;

  try {
    const result = await llmCall(
      { system, user, maxTokens: 450, temperature: 0.5 },
      InsightsOutputSchema,
    );

    if (campaignId) {
      try {
        const supabase = getSupabaseServer();
        await supabase.from("agent_actions").insert({
          agent: "copilot",
          action_type: "campaign_insights",
          campaign_id: campaignId,
          reasoning: result.top_recommendation,
          decision: "insights",
          confidence: 80,
          status: "confirmed",
        });
      } catch {
        // Non-fatal
      }
    }

    log.end("Copilot insights complete", t0, { campaign_id: campaignId });
    return NextResponse.json({
      ...result,
      participation_rate: fillPct,
      quality_distribution: qualityStats,
    });
  } catch (err) {
    log.error("Copilot insights failed", err, { campaign_id: campaignId });
    if (isAppError(err)) {
      return NextResponse.json({ error: err.userMessage }, { status: 500 });
    }
    return NextResponse.json(
      { error: "Insights generation failed" },
      { status: 500 },
    );
  }
}
