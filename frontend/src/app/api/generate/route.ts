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
  const system = `You write campaign copy for Questa on the Stellar (Soroban) network. Write plain, direct human copy. Do not use em dashes, buzzwords (like "leverage", "unlock", "seamless", "empower", "robust", "cutting-edge", "elevate", "harness", "frictionless", "delve"), "not X, it's Y" contrasts, or hype.`;

  const user = `Write campaign copy for a Stellar reward campaign.

Idea / Context: ${topic}
Category: ${category || "social"}
Tone: ${tone}
Output language: ${language}

Requirements:
- Title: clear, direct action phrase, max 70 characters, no emojis or em dashes
- Description: 1-2 plain sentences explaining what participants do and what they earn (120-280 characters), no em dashes or buzzwords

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
    const system = `You help Stellar builders write plain, direct ${opts.category} submission pitches. Focus on the problem solved, the technical or creative approach, and how it fits the judging rubric. Write like a human: no em dashes, no buzzwords (like "leverage", "robust", "seamless", "cutting-edge", "empower", "elevate", "delve"), no "not X, it's Y" phrasing, and no filler.`;

    const user = `Write a ${opts.category} submission pitch for: "${opts.campaignTitle}"
${opts.campaignDescription ? `Campaign Brief: ${opts.campaignDescription}` : ""}
${opts.knowledgeBase ? `Project Knowledge Base / Context:\n${opts.knowledgeBase}` : ""}
${opts.rubricSummary ? `Judging Rubric:\n${opts.rubricSummary}` : ""}
Builder's notes / topic: ${opts.topic || "General submission"}
Tone: ${opts.tone}

Return ONLY the pitch text (3-5 plain sentences), no markdown fences, em dashes, or preamble.`;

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

  const system = `You write plain, natural social posts for builders and community members on Stellar. Write like a real person: no em dashes, no buzzwords (like "leverage", "unlock", "seamless", "empower", "cutting-edge", "elevate", "harness", "frictionless", "delve", "game changer"), no "not X, it's Y" phrasing, no filler openers, and no extra hashtags beyond the required ones. Avoid decorative emojis.`;

  const user = `Write a ${opts.platform || "X"} post for the campaign: "${opts.campaignTitle}"
${opts.campaignDescription ? `Campaign Brief: ${opts.campaignDescription}` : ""}
${opts.knowledgeBase ? `Knowledge Base / Key Facts:\n${opts.knowledgeBase}` : ""}
${opts.requiredHashtags ? `Required Hashtags (include only these hashtags, do not add extra ones): ${opts.requiredHashtags}` : "Do not add hashtags."}
User Angle / Topic: ${opts.topic || "Sharing my experience"}
Tone: ${opts.tone}
Target audience: builders and community members on Stellar Network

Return ONLY the post text, with no em dashes, no buzzwords, and no explanation.`;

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
