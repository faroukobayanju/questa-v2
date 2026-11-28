/**
 * AI Content Generator — POST /api/generate
 *
 * Accepts:
 *   { campaign_id?, mode?, category?, tone?, topic?, campaign?, platform?, language? }
 *
 * - Fetches `knowledge_base`, `required_hashtags`, `rubric`, and `category` from
 *   Supabase when `campaign_id` is supplied.
 * - Tailors output for Social posts OR Hackathon/Contest pitch summaries OR
 *   campaign title/description drafts.
 */
import { NextRequest, NextResponse } from "next/server";
import OpenAI from "openai";
import { z } from "zod";
import { createRouteLogger } from "@/lib/logger";
import { getSupabaseServer, type CampaignRow } from "@/lib/supabase";

export const runtime = "nodejs";

const log = createRouteLogger("/api/generate");

let _client: OpenAI | null = null;
function getClient(): OpenAI {
  if (!_client) {
    _client = new OpenAI({
      apiKey: process.env.DEEPSEEK_API_KEY!,
      baseURL: "https://api.deepseek.com",
    });
  }
  return _client;
}

const BodySchema = z.object({
  campaign_id: z.number().int().positive().optional(),
  mode: z.enum(["campaign", "post", "pitch"]).optional(),
  category: z.enum(["social", "hackathon", "contest", "irl"]).optional(),
  platform: z.string().optional(),
  tone: z.string().optional().default("Authentic"),
  topic: z.string().optional().default(""),
  campaign: z.string().optional().default(""),
  language: z.string().optional().default("English"),
});

async function generateCampaignCopy(
  topic: string,
  category: string,
  tone: string,
  language: string,
) {
  const system = `You are an expert Web3 campaign strategist for QUESTA on the Stellar (Soroban) network. Create crisp, specific campaign copy that avoids generic hype.`;

  const user = `Create campaign content for a Stellar Web3 reward campaign.

Idea / Context: ${topic}
Category: ${category || "social"}
Tone: ${tone}
Output language: ${language}

Requirements:
- Title: punchy action phrase, max 70 characters
- Description: 1-2 sentences explaining what participants do, why it matters, and what they earn (120-280 characters)

Respond with ONLY a JSON object, no markdown:
{"title":"...","description":"..."}`;

  const res = await getClient().chat.completions.create({
    model: "deepseek-chat",
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    max_tokens: 250,
    temperature: 0.75,
  });

  const raw = res.choices[0]?.message?.content?.trim() ?? "{}";
  const json = raw.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
  return JSON.parse(json) as { title: string; description: string };
}

async function generateSubmissionDraft(opts: {
  category: string;
  platform: string;
  tone: string;
  topic: string;
  campaignTitle: string;
  campaignDescription?: string | null;
  knowledgeBase?: string | null;
  requiredHashtags?: string | null;
  rubricSummary?: string | null;
}) {
  const isBuildOrContest =
    opts.category === "hackathon" || opts.category === "contest";

  if (isBuildOrContest) {
    const system = `You are a technical writer helping a Stellar builder craft a concise, compelling ${opts.category} submission pitch. Focus on problem solved, technical architecture/creative approach, and alignment with the judging rubric. Avoid fluff.`;

    const user = `Write a ${opts.category} submission pitch for: "${opts.campaignTitle}"
${opts.campaignDescription ? `Campaign Brief: ${opts.campaignDescription}` : ""}
${opts.knowledgeBase ? `Project Knowledge Base / Context:\n${opts.knowledgeBase}` : ""}
${opts.rubricSummary ? `Judging Rubric:\n${opts.rubricSummary}` : ""}
Builder's notes / topic: ${opts.topic || "General submission"}
Tone: ${opts.tone}

Return ONLY the pitch text (3-5 crisp sentences), no markdown fences or preamble.`;

    const res = await getClient().chat.completions.create({
      model: "deepseek-chat",
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_tokens: 350,
      temperature: 0.7,
    });

    return {
      content: res.choices[0]?.message?.content?.trim() ?? "",
      category: opts.category,
    };
  }

  const system = `You are a Web3 social content writer for the Stellar ecosystem. Write an authentic, engaging post that satisfies campaign requirements naturally without spammy hype or excessive emojis.`;

  const user = `Generate a ${opts.platform || "X"} post for the campaign: "${opts.campaignTitle}"
${opts.campaignDescription ? `Campaign Brief: ${opts.campaignDescription}` : ""}
${opts.knowledgeBase ? `Knowledge Base / Key Facts:\n${opts.knowledgeBase}` : ""}
${opts.requiredHashtags ? `Required Hashtags (include these): ${opts.requiredHashtags}` : ""}
User Angle / Topic: ${opts.topic || "Sharing my experience"}
Tone: ${opts.tone}
Target audience: builders and community members on Stellar Network

Return ONLY the post content, no explanation.`;

  const res = await getClient().chat.completions.create({
    model: "deepseek-chat",
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    max_tokens: 300,
    temperature: 0.75,
  });

  return {
    content: res.choices[0]?.message?.content?.trim() ?? "",
    category: opts.category,
  };
}

export async function POST(req: NextRequest) {
  try {
    const parsed = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request body", issues: parsed.error.issues },
        { status: 400 },
      );
    }

    const body = parsed.data;

    if (body.mode === "campaign") {
      const result = await generateCampaignCopy(
        body.topic,
        body.category ?? "social",
        body.tone,
        body.language,
      );
      return NextResponse.json(result);
    }

    let campaignRow: CampaignRow | null = null;
    if (body.campaign_id) {
      try {
        const supabase = getSupabaseServer();
        const { data } = await supabase
          .from("campaigns")
          .select("*")
          .eq("campaign_id", body.campaign_id)
          .maybeSingle();
        campaignRow = (data as CampaignRow | null) ?? null;
      } catch (err) {
        log.warn("Could not load campaign context for /api/generate", {
          campaign_id: body.campaign_id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const effectiveCategory =
      body.mode === "pitch"
        ? "hackathon"
        : (body.category ?? campaignRow?.category ?? "social");

    const rubricSummary =
      campaignRow?.rubric && campaignRow.rubric.length > 0
        ? campaignRow.rubric
            .map((r) => `- ${r.name} (${r.weight}%): ${r.description}`)
            .join("\n")
        : null;

    const result = await generateSubmissionDraft({
      category: effectiveCategory,
      platform: body.platform ?? "X",
      tone: body.tone,
      topic: body.topic,
      campaignTitle: campaignRow?.title ?? body.campaign ?? "Stellar Campaign",
      campaignDescription: campaignRow?.description ?? null,
      knowledgeBase: campaignRow?.knowledge_base ?? null,
      requiredHashtags: campaignRow?.required_hashtags ?? null,
      rubricSummary,
    });

    return NextResponse.json(result);
  } catch (err) {
    log.error("Generation failed", err);
    return NextResponse.json({ error: "Generation failed" }, { status: 500 });
  }
}
