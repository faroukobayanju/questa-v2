/**
 * GET /api/verify-tweet?url=<tweetUrl>
 *
 * Verifies a public X/Twitter post URL using Twitter's free public oEmbed API
 * first (extracting real tweet text + author without paid Twitter API keys).
 * Falls back to Twitter API v2 if `TWITTER_BEARER_TOKEN` is configured and
 * oEmbed fails.
 */
import { NextRequest, NextResponse } from "next/server";
import { isSafePublicUrl } from "@/lib/agent/proof-fetchers";

export const runtime = "nodejs";

function extractTweetId(url: string): string | null {
  const m = url.match(/\/status\/(\d+)/);
  return m ? m[1] : null;
}

function isTwitterHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
    return host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com";
  } catch {
    return false;
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const tweetUrl = (searchParams.get("url") ?? "").trim();

  if (!tweetUrl) {
    return NextResponse.json({ error: "Missing ?url parameter" }, { status: 400 });
  }

  if (!isSafePublicUrl(tweetUrl) || !isTwitterHost(tweetUrl)) {
    return NextResponse.json({
      valid: false,
      error:
        "Invalid Twitter/X URL. Paste a public x.com or twitter.com status link.",
    });
  }

  const tweetId = extractTweetId(tweetUrl);
  if (!tweetId) {
    return NextResponse.json({
      valid: false,
      error:
        "Invalid Twitter/X URL. Paste the full link to your tweet — e.g. https://x.com/you/status/1234567890",
    });
  }

  // ── 1. Free public oEmbed first (no paid API key required) ────────────────
  try {
    const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(tweetUrl)}`;
    const oembedRes = await fetch(oembedUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6_000),
    });

    if (oembedRes.ok) {
      const data = (await oembedRes.json()) as {
        html?: string;
        author_name?: string;
        author_url?: string;
      };
      const text = data.html ? stripHtml(data.html) : "";
      const authorHandleMatch = data.author_url?.match(
        /(?:twitter\.com|x\.com)\/([A-Za-z0-9_]+)/i,
      );

      return NextResponse.json({
        valid: true,
        source: "oembed",
        tweet: {
          id: tweetId,
          text,
          author_name: data.author_name ?? null,
          author_handle: authorHandleMatch?.[1] ?? null,
          author_url: data.author_url ?? null,
        },
      });
    }

    if (oembedRes.status === 404 || oembedRes.status === 403) {
      // Only return not-found immediately if no Twitter v2 fallback token is configured
      if (!process.env.TWITTER_BEARER_TOKEN) {
        return NextResponse.json({
          valid: false,
          error:
            "Tweet not found or private. Make sure your X account is public and the post exists.",
        });
      }
    }
  } catch {
    // Fall through to optional Twitter API v2 fallback
  }

  // ── 2. Optional Twitter API v2 fallback when TWITTER_BEARER_TOKEN is set ──
  const bearerToken = process.env.TWITTER_BEARER_TOKEN?.trim();
  if (bearerToken) {
    try {
      const apiRes = await fetch(
        `https://api.twitter.com/2/tweets/${tweetId}?tweet.fields=text,author_id,created_at`,
        {
          headers: { Authorization: `Bearer ${bearerToken}` },
          signal: AbortSignal.timeout(6_000),
        },
      );

      if (apiRes.status === 404) {
        return NextResponse.json({
          valid: false,
          error:
            "Tweet not found. Make sure your account is public and the post hasn't been deleted.",
        });
      }

      if (apiRes.ok) {
        const body = (await apiRes.json()) as {
          data?: {
            id: string;
            text: string;
            author_id: string;
            created_at: string;
          };
          errors?: { detail: string }[];
        };
        if (body.data) {
          return NextResponse.json({
            valid: true,
            source: "twitter_api_v2",
            tweet: body.data,
          });
        }
        return NextResponse.json({
          valid: false,
          error: body.errors?.[0]?.detail ?? "No tweet data returned",
        });
      }
    } catch {
      // Fall through to URL-format fallback
    }
  }

  // ── 3. Graceful URL-format fallback if oEmbed was rate-limited ────────────
  return NextResponse.json({
    valid: true,
    source: "url_format",
    tweet: null,
    note: "URL format verified — live tweet preview unavailable right now",
  });
}
