/**
 * QUESTA v2 — Copilot Zod Schemas
 *
 * Kept outside route.ts so Next.js App Router route exports stay clean while
 * unit tests and the route handler share the exact same schemas.
 */
import { z } from "zod";

export const ComposeBodySchema = z.object({
  mode: z.literal("compose"),
  brief: z.string().min(1).max(2000),
});

export const InsightsBodySchema = z.object({
  mode: z.literal("insights"),
  campaign_id: z.number().int().positive().optional(),
  title: z.string(),
  description: z.string().optional().default(""),
  category: z.enum(["social", "hackathon", "contest", "irl"]).optional(),
  platform: z.string().optional(),
  participant_count: z.number().int().min(0),
  max_participants: z.number().int().min(1),
  created_at: z.number(),
  ends_at: z.number(),
  status: z.string(),
  reward_pool_xlm: z.number().min(0),
  submissions: z
    .array(
      z.object({
        post_url: z.string().nullable().optional(),
        joined_at: z.number().optional(),
      }),
    )
    .optional()
    .default([]),
});

export const CopilotBodySchema = z.discriminatedUnion("mode", [
  ComposeBodySchema,
  InsightsBodySchema,
]);

export const RubricItemSchema = z.object({
  name: z.string().min(1),
  weight: z.number().min(0).max(100),
  description: z.string().min(1),
});

export const PrizeTierSchema = z.object({
  rank: z.number().int().positive(),
  label: z.string().min(1),
  pct: z.number().min(1).max(100),
});

export const ComposeOutputSchema = z.object({
  title: z.string(),
  description: z.string(),
  category: z.enum(["social", "hackathon", "contest", "irl"]),
  quest_type: z.enum(["post_original", "like_repost", "follow", "quote_tweet"]),
  entry_criteria: z.enum(["none", "min_xlm"]),
  min_xlm: z.number().min(0).nullable(),
  required_hashtags: z.string(),
  follow_handle: z.string().nullable(),
  rubric: z.array(RubricItemSchema).min(1).max(6),
  payout_mode: z.enum(["equal_verified", "ranked_tiers", "lucky_draw"]),
  prize_tiers: z.array(PrizeTierSchema).nullable(),
  num_winners: z.number().int().positive().nullable(),
  irl_location: z.string().nullable(),
  require_photo: z.boolean(),
  duration_days: z.number().int().min(1).max(90),
  reward_suggestion: z.number().min(1),
  max_participants: z.number().int().min(1),
  reasoning: z.string(),
  economic_warning: z.string().nullable(),
});

export type ComposeOutput = z.infer<typeof ComposeOutputSchema>;

export const InsightsOutputSchema = z.object({
  participation_rate: z.number(),
  velocity: z.enum(["fast", "steady", "slow"]),
  projected_fill: z.enum(["full", "partial", "low"]),
  content_diversity_hint: z.string(),
  top_recommendation: z.string(),
  additional_tips: z.array(z.string()),
  sentiment: z.enum(["strong", "good", "weak"]),
  sentiment_label: z.string(),
  urgency: z.enum(["high", "medium", "low"]),
  urgency_message: z.string(),
});
