/**
 * Quest Concierge — POST /api/agent/concierge
 *
 * A read-only tool-using agent on Stellar (Soroban) that:
 *   1. Lists active campaigns across Social, Hackathon, Contest, and IRL
 *   2. Checks user eligibility (XLM balance via Horizon, past submissions)
 *   3. Ranks campaigns by expected XLM reward
 *   4. Answers natural-language questions about Stellar, Soroban, and QUESTA
 *   5. Logs every completed turn to `agent_actions` for live `/agents` visibility
 *
 * NEVER signs transactions or moves funds on behalf of the user.
 */
import { NextRequest, NextResponse } from "next/server";
import OpenAI from "openai";
import { z } from "zod";
import { isAppError } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import {
  fetchXlmBalance,
  queryVaultCampaign,
  queryVaultCampaigns,
  queryVaultStats,
  stroopsToXlm,
} from "@/lib/stellar";
import { getSupabaseServer, type CampaignRow } from "@/lib/supabase";

export const runtime = "nodejs";

const log = createRouteLogger("/api/agent/concierge");

let _openai: OpenAI | null = null;
function getOpenAI(): OpenAI {
  if (!_openai) {
    _openai = new OpenAI({
      apiKey: process.env.DEEPSEEK_API_KEY!,
      baseURL: "https://api.deepseek.com",
    });
  }
  return _openai;
}

// ── Stellar Tool Definitions ──────────────────────────────────────────────────

const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "listActiveCampaigns",
      description:
        "List all currently active QUESTA campaigns on Stellar Soroban with their category, XLM pool, spots left, and eligibility metadata",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "getCampaignDetails",
      description:
        "Get full on-chain and off-chain details for a specific campaign including rubric, payout mode, prize tiers, and entry criteria",
      parameters: {
        type: "object",
        properties: { campaign_id: { type: "number" } },
        required: ["campaign_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "getStellarBalance",
      description: "Get the XLM balance of a Stellar G... wallet address",
      parameters: {
        type: "object",
        properties: { wallet: { type: "string" } },
        required: ["wallet"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "getUserSubmissions",
      description:
        "Get a Stellar wallet's past campaign submissions, AI verdicts, scores, and payouts",
      parameters: {
        type: "object",
        properties: { wallet: { type: "string" } },
        required: ["wallet"],
      },
    },
  },
];

// ── Tool Implementations ──────────────────────────────────────────────────────

async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const supabase = getSupabaseServer();

  if (name === "listActiveCampaigns") {
    const now = Math.floor(Date.now() / 1000);
    let onChainList: Awaited<ReturnType<typeof queryVaultCampaigns>> = [];
    try {
      const startAfter = await queryVaultStats()
        .then((stats) => Math.max(0, stats.total_campaigns - 100))
        .catch(() => 0);
      onChainList = await queryVaultCampaigns(100, startAfter);
    } catch (err) {
      log.warn("Soroban list_campaigns failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const activeOnChain = onChainList.filter(
      (c) => c.status === "Active" && c.ends_at > now,
    );

    const ids = activeOnChain.map((c) => c.id);
    const metaMap: Record<number, CampaignRow> = {};
    const subCountMap: Record<number, number> = {};

    if (ids.length > 0) {
      const [{ data: metas }, { data: subs }] = await Promise.all([
        supabase.from("campaigns").select("*").in("campaign_id", ids),
        supabase.from("submissions").select("campaign_id").in("campaign_id", ids),
      ]);

      for (const m of (metas as CampaignRow[] | null) ?? []) {
        metaMap[m.campaign_id] = m;
      }
      for (const s of (subs as { campaign_id: number }[] | null) ?? []) {
        subCountMap[s.campaign_id] = (subCountMap[s.campaign_id] ?? 0) + 1;
      }
    }

    const open = activeOnChain
      .map((c) => {
        const count = subCountMap[c.id] ?? 0;
        const spotsLeft = Math.max(0, c.max_participants - count);
        const poolXlm = stroopsToXlm(c.reward_pool);
        const m = metaMap[c.id];
        return {
          id: c.id,
          title: m?.title ?? c.title,
          description: m?.description ?? "",
          org_name: m?.org_name ?? null,
          category: m?.category ?? c.category,
          payout_mode: m?.payout_mode ?? "equal_verified",
          reward_pool_xlm: poolXlm,
          estimated_reward_per_spot_xlm:
            c.max_participants > 0 ? poolXlm / c.max_participants : 0,
          participant_count: count,
          spots_left: spotsLeft,
          max_participants: c.max_participants,
          ends_at: c.ends_at,
          entry_criteria: m?.entry_criteria ?? "none",
          min_xlm: m?.min_xlm ?? null,
          required_hashtags: m?.required_hashtags ?? null,
          irl_location: m?.irl_location ?? null,
        };
      })
      .filter((c) => c.spots_left > 0);

    return JSON.stringify({ available_count: open.length, campaigns: open });
  }

  if (name === "getCampaignDetails") {
    const id = Number(args.campaign_id);
    if (!Number.isFinite(id) || id <= 0) {
      return JSON.stringify({ error: "Invalid campaign_id" });
    }

    const [onChain, { data: meta }, { count: subCount }] = await Promise.all([
      queryVaultCampaign(id).catch(() => null),
      supabase.from("campaigns").select("*").eq("campaign_id", id).maybeSingle(),
      supabase
        .from("submissions")
        .select("id", { count: "exact", head: true })
        .eq("campaign_id", id),
    ]);

    if (!onChain && !meta) {
      return JSON.stringify({ error: "Campaign not found" });
    }

    const now = Math.floor(Date.now() / 1000);
    const participants = subCount ?? 0;
    const maxParticipants = onChain?.max_participants ?? 0;
    const poolXlm = onChain ? stroopsToXlm(onChain.reward_pool) : 0;

    return JSON.stringify({
      campaign_id: id,
      status: onChain?.status ?? "Unknown",
      reward_pool_xlm: poolXlm,
      participant_count: participants,
      max_participants: maxParticipants,
      spots_left: Math.max(0, maxParticipants - participants),
      ends_at: onChain?.ends_at ?? null,
      is_open: Boolean(
        onChain &&
          onChain.status === "Active" &&
          onChain.ends_at > now &&
          participants < onChain.max_participants,
      ),
      ...(meta ?? {}),
      checkin_code_hash: undefined, // never expose hash details unnecessarily
    });
  }

  if (name === "getStellarBalance") {
    const wallet = String(args.wallet ?? "").trim();
    if (!wallet) {
      return JSON.stringify({ wallet, balance_xlm: 0, error: "missing wallet" });
    }
    try {
      const balanceXlm = await fetchXlmBalance(wallet);
      return JSON.stringify({ wallet, balance_xlm: balanceXlm });
    } catch {
      return JSON.stringify({
        wallet,
        balance_xlm: 0,
        error: "Could not fetch Stellar balance",
      });
    }
  }

  if (name === "getUserSubmissions") {
    const wallet = String(args.wallet ?? "").trim();
    if (!wallet) {
      return JSON.stringify({ wallet, submissions: [] });
    }
    const { data, error } = await supabase
      .from("submissions")
      .select(
        "id, campaign_id, proof_type, agent_verdict, agent_score, creator_override, payout_stroops, submitted_at",
      )
      .eq("wallet_address", wallet)
      .order("submitted_at", { ascending: false })
      .limit(25);

    if (error) {
      return JSON.stringify({ wallet, submissions: [], error: error.message });
    }

    const rows = (data ?? []).map((r) => ({
      ...r,
      payout_xlm:
        typeof r.payout_stroops === "number"
          ? stroopsToXlm(BigInt(r.payout_stroops))
          : null,
    }));

    return JSON.stringify({ wallet, count: rows.length, submissions: rows });
  }

  return JSON.stringify({ error: `Unknown tool: ${name}` });
}

// ── Input Validation ──────────────────────────────────────────────────────────

const BodySchema = z.object({
  message: z.string().min(1, "message is required").max(2000),
  wallet: z.string().nullable().optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      }),
    )
    .max(20)
    .optional()
    .default([]),
});

// ── Route Handler ─────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const t0 = log.start();

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { message, wallet, history } = parsed.data;

  const systemPrompt = `You are the Quest Concierge for Questa, a reward campaign platform on the Stellar (Soroban) network. You help participants discover and join Social Quests, Hackathons, Creative Contests, and IRL Events.

Your role:
- Check user eligibility for active campaigns using your Stellar tools
- Rank campaigns by expected XLM reward and category fit
- Explain clearly if a user doesn't meet min_xlm or other requirements
- Review a user's past submissions and verification statuses when asked
- Answer questions about Questa, Stellar, Soroban smart contracts, and XLM

IMPORTANT: You NEVER sign transactions or move funds for users. Read-only only.

Writing style:
- Answer plainly and directly in short, clear sentences.
- Do not use em dashes (—). Use periods, commas, or colons instead.
- Do not use hype, filler, or AI buzzwords (no "delve", "leverage", "unlock", "seamless", "empower", "cutting-edge", "frictionless", "elevate", "harness", "robust", etc.).
- Do not use throat-clearing openers ("Great question!", "Here's the thing") or "not X, it's Y" phrasing.
- Be specific and use real campaign titles and numbers from your tools.

Rules for campaign counts:
- ALWAYS call listActiveCampaigns before stating which/how many campaigns are open.
- Use ONLY its "available_count" and "campaigns". Never guess or invent campaigns.
- If available_count is 0, clearly say there are no open campaigns right now.
${wallet ? `The user's Stellar wallet is: ${wallet}` : "The user has not signed in with a Stellar wallet yet."}`;

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt },
    ...history.map((h) => ({
      role: h.role as "user" | "assistant",
      content: h.content,
    })),
    { role: "user", content: message },
  ];

  try {
    const loopMessages = [...messages];
    const toolsUsed: string[] = [];
    let reply = "";

    for (let i = 0; i < 5; i++) {
      const res = await getOpenAI().chat.completions.create({
        model: "deepseek-chat",
        messages: loopMessages,
        tools,
        tool_choice: "auto",
        max_tokens: 650,
        temperature: 0.6,
      });

      const choice = res.choices[0];
      if (!choice) break;

      const msg = choice.message;
      loopMessages.push(
        msg as OpenAI.Chat.Completions.ChatCompletionMessageParam,
      );

      if (!msg.tool_calls || msg.tool_calls.length === 0) {
        reply = msg.content ?? "";
        break;
      }

      for (const tc of msg.tool_calls) {
        if (!("function" in tc)) continue;
        const fnTc = tc as {
          id: string;
          function: { name: string; arguments: string };
        };
        let toolArgs: Record<string, unknown> = {};
        try {
          toolArgs = JSON.parse(fnTc.function.arguments);
        } catch {
          toolArgs = {};
        }

        toolsUsed.push(fnTc.function.name);
        log.info("Concierge tool call", {
          tool: fnTc.function.name,
          args: toolArgs,
        });
        const result = await callTool(fnTc.function.name, toolArgs);

        loopMessages.push({
          role: "tool",
          tool_call_id: fnTc.id,
          content: result,
        });
      }
    }

    const finalReply = reply || "I'm not sure how to help with that.";

    // Log every completed turn to agent_actions so /agents Concierge tab shows live activity
    try {
      const supabase = getSupabaseServer();
      await supabase.from("agent_actions").insert({
        agent: "concierge",
        action_type: "quest_guidance",
        wallet: wallet ?? null,
        input: {
          query: message.slice(0, 500),
          tools_used: toolsUsed,
        },
        reasoning: finalReply.slice(0, 500),
        decision: "advised",
        confidence: 90,
        status: "confirmed",
      });
    } catch (logErr) {
      log.warn("Failed to log concierge turn to agent_actions", {
        error: logErr instanceof Error ? logErr.message : String(logErr),
      });
    }

    log.end("Concierge response", t0, {
      wallet: wallet ?? "anon",
      toolsUsed: toolsUsed.length,
    });
    return NextResponse.json({ reply: finalReply });
  } catch (err) {
    log.error("Concierge failed", err);
    if (isAppError(err)) {
      return NextResponse.json({ error: err.userMessage }, { status: 500 });
    }
    return NextResponse.json(
      { error: "Concierge is temporarily unavailable." },
      { status: 500 },
    );
  }
}
