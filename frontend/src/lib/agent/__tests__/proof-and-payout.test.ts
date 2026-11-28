import { describe, it, expect, vi, afterEach } from "vitest";
import {
  isSafePublicUrl,
  hashCheckinCode,
  fetchProofEvidence,
} from "../proof-fetchers";
import { computePayoutAllocations } from "../payout-math";
import { visionInspectImage } from "../llm";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isSafePublicUrl (SSRF protection)", () => {
  it("blocks localhost, loopback, link-local, RFC1918, and non-http protocols", () => {
    const blocked = [
      "http://127.0.0.1:3000",
      "http://localhost:8080",
      "http://169.254.169.254/latest",
      "http://10.0.0.1",
      "http://192.168.1.1",
      "http://172.16.0.5/admin",
      "http://172.31.255.254",
      "http://[::1]:3000",
      "http://[fe80::1]/meta",
      "http://[fc00::1]/internal",
      "http://service.local/api",
      "http://db.internal/query",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "not-a-url",
    ];

    for (const url of blocked) {
      expect(isSafePublicUrl(url), `expected blocked: ${url}`).toBe(false);
    }
  });

  it("allows public https URLs such as GitHub and X", () => {
    const allowed = [
      "https://github.com/org/repo",
      "https://x.com/user/status/123",
      "https://example.org/demo",
      "http://172.32.0.1/public",
    ];

    for (const url of allowed) {
      expect(isSafePublicUrl(url), `expected allowed: ${url}`).toBe(true);
    }
  });
});

describe("fetchProofEvidence — IRL check-in code verification", () => {
  it("sets checkin_verified: true when submitted check-in code matches campaign hash (case/whitespace normalized)", async () => {
    const hash = hashCheckinCode("STELLAR-LAGOS-2026");

    const evidence = await fetchProofEvidence(
      "irl",
      { checkin_code: "  stellar-lagos-2026  ", photo_url: null },
      { checkin_code_hash: hash, irl_location: "Lagos", require_photo: false },
    );

    expect(evidence.checkin_verified).toBe(true);
    expect(evidence.flags).not.toContain("invalid_checkin_code");
  });

  it("sets invalid_checkin_code flag and checkin_verified: false on mismatch", async () => {
    const hash = hashCheckinCode("STELLAR-LAGOS-2026");

    const evidence = await fetchProofEvidence(
      "irl",
      { checkin_code: "WRONG-CODE", photo_url: null },
      { checkin_code_hash: hash, irl_location: "Lagos", require_photo: false },
    );

    expect(evidence.checkin_verified).toBe(false);
    expect(evidence.flags).toContain("invalid_checkin_code");
  });
});

describe("fetchProofEvidence — Hackathon GitHub fetcher", () => {
  it("emits repo_unreachable flag when GitHub returns 404", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
    );

    const evidence = await fetchProofEvidence(
      "hackathon",
      { repo_url: "https://github.com/missing-org/missing-repo" },
      { title: "Stellar Hackathon" },
    );

    expect(evidence.flags).toContain("repo_unreachable");
  });

  it("extracts repo description and README snippet on 200", async () => {
    const readmeText = "# Questa Soroban App\nBuilt for Stellar hackathon.";
    const readmeB64 = Buffer.from(readmeText, "utf8").toString("base64");

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            full_name: "org/repo",
            description: "Autonomous Soroban reward vault",
            stargazers_count: 42,
            language: "Rust",
            pushed_at: "2026-11-27T00:00:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            content: readmeB64,
            encoding: "base64",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const evidence = await fetchProofEvidence(
      "hackathon",
      { repo_url: "https://github.com/org/repo" },
      { title: "Stellar Hackathon" },
    );

    expect(evidence.flags).not.toContain("repo_unreachable");
    expect(evidence.data.description).toBe("Autonomous Soroban reward vault");
    expect(evidence.data.readme_snippet).toContain("Questa Soroban App");
    expect(evidence.summary).toContain("Autonomous Soroban reward vault");
  });
});

describe("computePayoutAllocations — exact BigInt stroop math", () => {
  const POOL_10_XLM = BigInt(100_000_000);

  it("equal_verified: 100_000_000 stroops across 3 winners -> 33_333_333 each, sum 99_999_999 <= pool", () => {
    const result = computePayoutAllocations({
      poolStroops: POOL_10_XLM,
      payoutMode: "equal_verified",
      approved: [
        { wallet: "GAAA1" },
        { wallet: "GBBB2" },
        { wallet: "GCCC3" },
      ],
    });

    expect(result).toHaveLength(3);
    for (const r of result) {
      expect(r.amountStroops).toBe(BigInt(33_333_333));
    }
    const sum = result.reduce((acc, r) => acc + r.amountStroops, BigInt(0));
    expect(sum).toBe(BigInt(99_999_999));
    expect(sum <= POOL_10_XLM).toBe(true);
  });

  it("ranked_tiers: [50%, 30%, 20%] on 100_000_000 with 3 winners ranked by override_rank ?? score", () => {
    const tiers = [
      { rank: 1, label: "1st", pct: 50 },
      { rank: 2, label: "2nd", pct: 30 },
      { rank: 3, label: "3rd", pct: 20 },
    ];

    const result = computePayoutAllocations({
      poolStroops: POOL_10_XLM,
      payoutMode: "ranked_tiers",
      prizeTiers: tiers,
      approved: [
        { wallet: "G_LOW", score: 70 },
        { wallet: "G_TOP_OVERRIDE", score: 65, override_rank: 1 },
        { wallet: "G_HIGH_SCORE", score: 95 },
      ],
    });

    expect(result).toEqual([
      { recipient: "G_TOP_OVERRIDE", amountStroops: BigInt(50_000_000) },
      { recipient: "G_HIGH_SCORE", amountStroops: BigInt(30_000_000) },
      { recipient: "G_LOW", amountStroops: BigInt(20_000_000) },
    ]);
  });

  it("ranked_tiers: with only 2 approved winners pays 1st 50_000_000 and 2nd 30_000_000 (leaving 20_000_000 for Soroban refund)", () => {
    const tiers = [
      { rank: 1, label: "1st", pct: 50 },
      { rank: 2, label: "2nd", pct: 30 },
      { rank: 3, label: "3rd", pct: 20 },
    ];

    const result = computePayoutAllocations({
      poolStroops: POOL_10_XLM,
      payoutMode: "ranked_tiers",
      prizeTiers: tiers,
      approved: [
        { wallet: "G_SECOND", score: 80 },
        { wallet: "G_FIRST", score: 92 },
      ],
    });

    expect(result).toEqual([
      { recipient: "G_FIRST", amountStroops: BigInt(50_000_000) },
      { recipient: "G_SECOND", amountStroops: BigInt(30_000_000) },
    ]);
    const sum = result.reduce((acc, r) => acc + r.amountStroops, BigInt(0));
    expect(POOL_10_XLM - sum).toBe(BigInt(20_000_000));
  });

  it("lucky_draw: deterministic selection with seedHex picks exact min(numWinners, approved.length) unique winners with equal shares", () => {
    const approved = [
      { wallet: "G1" },
      { wallet: "G2" },
      { wallet: "G3" },
      { wallet: "G4" },
      { wallet: "G5" },
    ];

    const run1 = computePayoutAllocations({
      poolStroops: POOL_10_XLM,
      payoutMode: "lucky_draw",
      approved,
      numWinners: 3,
      seedHex: "deadbeef1234",
    });

    const run2 = computePayoutAllocations({
      poolStroops: POOL_10_XLM,
      payoutMode: "lucky_draw",
      approved,
      numWinners: 3,
      seedHex: "deadbeef1234",
    });

    expect(run1).toEqual(run2);
    expect(run1).toHaveLength(3);
    const unique = new Set(run1.map((r) => r.recipient));
    expect(unique.size).toBe(3);
    for (const r of run1) {
      expect(r.amountStroops).toBe(BigInt(33_333_333));
      expect(approved.map((a) => a.wallet)).toContain(r.recipient);
    }
    const sum = run1.reduce((acc, r) => acc + r.amountStroops, BigInt(0));
    expect(sum <= POOL_10_XLM).toBe(true);

    // When numWinners exceeds approved.length, picks approved.length
    const capped = computePayoutAllocations({
      poolStroops: POOL_10_XLM,
      payoutMode: "lucky_draw",
      approved: [{ wallet: "G1" }, { wallet: "G2" }],
      numWinners: 5,
      seedHex: "deadbeef1234",
    });
    expect(capped).toHaveLength(2);
    expect(capped[0].amountStroops).toBe(BigInt(50_000_000));
    expect(capped[1].amountStroops).toBe(BigInt(50_000_000));
  });

  it("returns [] when there are 0 approved entries", () => {
    for (const payoutMode of ["equal_verified", "ranked_tiers", "lucky_draw"] as const) {
      expect(
        computePayoutAllocations({
          poolStroops: POOL_10_XLM,
          payoutMode,
          approved: [],
          prizeTiers: [{ rank: 1, label: "1st", pct: 100 }],
          numWinners: 3,
          seedHex: "abc",
        }),
      ).toEqual([]);
    }
  });
});

describe("SSRF redirect rejection & visionInspectImage guard", () => {
  it("blocks 302 redirect from public contest URL to cloud metadata IP", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      }),
    );

    const evidence = await fetchProofEvidence(
      "contest",
      { post_url: "https://evil.example.com/redirect" },
      { title: "Design Contest" },
    );

    expect(evidence.flags).toContain("ssrf_blocked");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][1]?.redirect).toBe("manual");
  });

  it("blocks 302 redirect on hackathon demo_url to localhost", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ full_name: "org/repo", description: "Demo" }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1:8080/internal" },
        }),
      );

    const evidence = await fetchProofEvidence(
      "hackathon",
      {
        repo_url: "https://github.com/org/repo",
        demo_url: "https://demo.example.com/hop",
      },
      { title: "Hackathon" },
    );

    expect(evidence.flags).toContain("ssrf_blocked");
    expect(evidence.data.demo_reachable).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("visionInspectImage rejects private URLs without calling fetch", async () => {
    const prevGemini = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-gemini-key";
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    try {
      const res1 = await visionInspectImage(
        "http://127.0.0.1:8080/secret.png",
        "describe",
      );
      const res2 = await visionInspectImage(
        "http://169.254.169.254/latest/meta-data/",
        "describe",
      );

      expect(res1).toBeNull();
      expect(res2).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
    }
  });

  it("visionInspectImage rejects 302 redirect to private IP when downloading image", async () => {
    const prevGemini = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-gemini-key";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      }),
    );

    try {
      const res = await visionInspectImage(
        "https://public.example.com/photo.jpg",
        "describe",
      );
      expect(res).toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
    }
  });
});
