import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { POST as verifyPost } from "../agent/verify/route";
import { createSybilContext, detectSybilFlags } from "../agent/verify/engine";
import { POST as copilotPost } from "../agent/copilot/route";
import { ComposeOutputSchema } from "../agent/copilot/schemas";

describe("POST /api/agent/verify — fail-closed authentication", () => {
  const prevSecret = process.env.AGENT_SECRET;

  beforeEach(() => {
    process.env.AGENT_SECRET = "super-secret-agent-key";
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.AGENT_SECRET;
    else process.env.AGENT_SECRET = prevSecret;
    vi.restoreAllMocks();
  });

  it("returns 401 when neither x-agent-secret nor Authorization Bearer token is provided", async () => {
    const req = new NextRequest("http://localhost:3000/api/agent/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ campaign_id: 1 }),
    });

    const res = await verifyPost(req);
    expect(res.status).toBe(401);
  });

  it("returns 401 when x-agent-secret is wrong", async () => {
    const req = new NextRequest("http://localhost:3000/api/agent/verify", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-agent-secret": "wrong-secret",
      },
      body: JSON.stringify({ campaign_id: 1 }),
    });

    const res = await verifyPost(req);
    expect(res.status).toBe(401);
  });
});

describe("detectSybilFlags — 4-vector cross-wallet sybil detection", () => {
  it("flags duplicate normalized post_text and pitch_text across wallets (duplicate_content)", () => {
    const ctx = createSybilContext([
      {
        wallet_address: "GALICE11111111111111111111111111111111111111111111111111",
        post_text: "Building on Stellar Soroban! Check out https://example.com/a #Stellar",
      },
      {
        wallet_address: "GCAROL11111111111111111111111111111111111111111111111111",
        pitch_text: "Autonomous escrow vault for hackathons on Stellar.",
      },
    ]);

    const dupPost = detectSybilFlags(
      {
        wallet_address: "GBOB2222222222222222222222222222222222222222222222222222",
        post_text: "building on stellar soroban check out https://other.io/b stellar",
      },
      ctx,
    );
    expect(dupPost).toContain("duplicate_content");

    const dupPitch = detectSybilFlags(
      {
        wallet_address: "GDAVE222222222222222222222222222222222222222222222222222",
        pitch_text: "  AUTONOMOUS escrow vault for hackathons on Stellar!  ",
      },
      ctx,
    );
    expect(dupPitch).toContain("duplicate_content");

    // Same wallet resubmitting its own content should NOT be flagged
    const sameWallet = detectSybilFlags(
      {
        wallet_address: "GALICE11111111111111111111111111111111111111111111111111",
        post_text: "Building on Stellar Soroban! Check out https://example.com/a #Stellar",
      },
      ctx,
    );
    expect(sameWallet).not.toContain("duplicate_content");
  });

  it("flags duplicate photo_hash across wallets (duplicate_photo)", () => {
    const ctx = createSybilContext([
      {
        wallet_address: "GALICE11111111111111111111111111111111111111111111111111",
        photo_hash: "a".repeat(64),
      },
    ]);

    const flags = detectSybilFlags(
      {
        wallet_address: "GBOB2222222222222222222222222222222222222222222222222222",
        photo_hash: "A".repeat(64),
      },
      ctx,
    );
    expect(flags).toContain("duplicate_photo");
  });

  it("flags duplicate normalized repo_url across wallets (duplicate_repo)", () => {
    const ctx = createSybilContext([
      {
        wallet_address: "GALICE11111111111111111111111111111111111111111111111111",
        repo_url: "https://github.com/QuestaOrg/Soroban-Vault.git/",
      },
    ]);

    const flags = detectSybilFlags(
      {
        wallet_address: "GBOB2222222222222222222222222222222222222222222222222222",
        repo_url: "https://www.github.com/questaorg/soroban-vault",
      },
      ctx,
    );
    expect(flags).toContain("duplicate_repo");
  });

  it("flags shared X/Twitter handle across wallets (shared_twitter_handle)", () => {
    const ctx = createSybilContext([
      {
        wallet_address: "GALICE11111111111111111111111111111111111111111111111111",
        post_url: "https://x.com/StellarBuilder/status/111111111",
      },
    ]);

    const flags = detectSybilFlags(
      {
        wallet_address: "GBOB2222222222222222222222222222222222222222222222222222",
        post_url: "https://twitter.com/stellarbuilder/status/222222222",
      },
      ctx,
    );
    expect(flags).toContain("shared_twitter_handle");
  });

  it("flags duplicate oEmbed text and oEmbed author URL even with /i/status URLs or omitted/modified post_text", () => {
    const ctx = createSybilContext([]);

    const firstFlags = detectSybilFlags(
      {
        wallet_address: "GALICE11111111111111111111111111111111111111111111111111",
        post_url: "https://x.com/i/status/111111111",
        post_text: "Alice custom caption A",
        oembed_text: "Shipping my Soroban quest on Stellar! #Stellar #Questa",
        oembed_author_url: "https://twitter.com/HiddenHandle",
      },
      ctx,
    );
    expect(firstFlags).toEqual([]);

    // Second wallet uses /i/status URL and omits/modifies post_text, but oEmbed reveals same content & author
    const secondFlags = detectSybilFlags(
      {
        wallet_address: "GBOB2222222222222222222222222222222222222222222222222222",
        post_url: "https://x.com/i/status/222222222",
        post_text: null,
        oembed_text: "shipping my soroban quest on stellar stellar questa",
        oembed_author_url: "https://x.com/hiddenhandle",
      },
      ctx,
    );
    expect(secondFlags).toContain("duplicate_content");
    expect(secondFlags).toContain("shared_twitter_handle");
  });

  it("returns empty flags for unique, clean submissions", () => {
    const ctx = createSybilContext([
      {
        wallet_address: "GALICE11111111111111111111111111111111111111111111111111",
        post_text: "First unique post about Stellar",
        post_url: "https://x.com/alice/status/1",
        repo_url: "https://github.com/alice/app",
        photo_hash: "1".repeat(64),
      },
    ]);

    const flags = detectSybilFlags(
      {
        wallet_address: "GBOB2222222222222222222222222222222222222222222222222222",
        post_text: "Completely different post about Soroban smart contracts",
        post_url: "https://x.com/bob/status/2",
        repo_url: "https://github.com/bob/other-app",
        photo_hash: "2".repeat(64),
      },
      ctx,
    );
    expect(flags).toEqual([]);
  });
});

describe("POST /api/agent/copilot — validation & v2 compose schema", () => {
  it("rejects invalid mode with HTTP 400", async () => {
    const req = new NextRequest("http://localhost:3000/api/agent/copilot", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "invalid_mode", brief: "hello" }),
    });

    const res = await copilotPost(req);
    expect(res.status).toBe(400);
  });

  it("validates ComposeOutputSchema across all 4 categories with prize_tiers and rubric", () => {
    const categories = ["social", "hackathon", "contest", "irl"] as const;

    for (const category of categories) {
      const sample = {
        title: `Stellar ${category} campaign`,
        description:
          "Build and share your Stellar Soroban project with the community to earn escrowed XLM rewards.",
        category,
        quest_type: "post_original",
        entry_criteria: "none",
        min_xlm: null,
        required_hashtags: "Stellar,Soroban",
        follow_handle: null,
        rubric: [
          { name: "Relevance", weight: 40, description: "Addresses the prompt" },
          { name: "Quality", weight: 35, description: "Clear execution" },
          { name: "Originality", weight: 25, description: "Unique insight" },
        ],
        payout_mode: category === "hackathon" ? "ranked_tiers" : "equal_verified",
        prize_tiers:
          category === "hackathon"
            ? [
                { rank: 1, label: "1st Place", pct: 50 },
                { rank: 2, label: "2nd Place", pct: 30 },
                { rank: 3, label: "3rd Place", pct: 20 },
              ]
            : null,
        num_winners: null,
        irl_location: category === "irl" ? "Lagos, Nigeria" : null,
        require_photo: category === "irl",
        duration_days: 7,
        reward_suggestion: 100,
        max_participants: 50,
        reasoning: "Well-balanced Stellar XLM pool for community participation.",
        economic_warning: null,
      };

      const parsed = ComposeOutputSchema.safeParse(sample);
      expect(parsed.success, `failed for category ${category}`).toBe(true);
    }
  });
});
