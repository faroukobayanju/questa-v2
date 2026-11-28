/**
 * QUESTA v2 — Proof Evidence Fetchers & SSRF Guard
 *
 * Server-side helpers that fetch verifiable external evidence for each campaign
 * category (social, hackathon, contest, irl) while blocking SSRF targets.
 */
import crypto from "crypto";
import type { CampaignCategory } from "../supabase";
import { visionInspectImage } from "./llm";

const FETCH_TIMEOUT_MS = 6_000;
const MAX_README_CHARS = 4_000;

export interface SubmissionProofInput {
  post_url?: string | null;
  post_text?: string | null;
  repo_url?: string | null;
  demo_url?: string | null;
  pitch_text?: string | null;
  photo_url?: string | null;
  checkin_code?: string | null;
}

export interface CampaignProofContext {
  title?: string;
  description?: string | null;
  checkin_code_hash?: string | null;
  irl_location?: string | null;
  require_photo?: boolean;
}

export interface FetchedEvidence {
  category: CampaignCategory;
  summary: string;
  flags: string[];
  checkin_verified?: boolean;
  data: Record<string, unknown>;
}

/**
 * Canonical IRL check-in code normalization + SHA-256 hex digest.
 * Shared between campaign creation, submission intake, and verifier evidence fetching.
 */
export function hashCheckinCode(code: string): string {
  return crypto
    .createHash("sha256")
    .update(code.trim().toUpperCase(), "utf8")
    .digest("hex");
}

// ── SSRF Protection ───────────────────────────────────────────────────────────

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;

  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    octets.push(n);
  }

  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a >= 224) return true; // multicast / reserved

  return false;
}

function isPrivateOrReservedIpv6(host: string): boolean {
  const lc = host.toLowerCase();
  if (lc === "::1" || lc === "::" || lc === "0:0:0:0:0:0:0:1" || lc === "0:0:0:0:0:0:0:0") {
    return true;
  }

  // Link-local fe80::/10 (fe80..febf)
  if (/^fe[89ab][0-9a-f]:/i.test(lc)) return true;

  // Unique Local Address fc00::/7 (fc.. or fd..)
  if (/^f[cd][0-9a-f]{2}:/i.test(lc)) return true;

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (lc.startsWith("::ffff:")) {
    const rest = lc.slice("::ffff:".length);
    if (rest.includes(".")) {
      return isPrivateOrReservedIpv4(rest);
    }
    const hexParts = rest.split(":");
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIpv4(ipv4);
      }
    }
    return true;
  }

  return false;
}

/**
 * Returns true iff `rawUrl` is a valid http(s) URL pointing to a public host.
 * Rejects localhost, loopback, RFC1918, link-local, `.local`/`.internal`,
 * IPv6 local ranges, and non-HTTP(S) protocols.
 */
export function isSafePublicUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost) return false;

  const host =
    rawHost.startsWith("[") && rawHost.endsWith("]")
      ? rawHost.slice(1, -1)
      : rawHost;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return false;
  }

  if (host.includes(":")) {
    return !isPrivateOrReservedIpv6(host);
  }

  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return !isPrivateOrReservedIpv4(host);
  }

  // Must look like a public domain name with at least one dot
  if (!host.includes(".")) {
    return false;
  }

  return true;
}

export class SsrfBlockedError extends Error {
  constructor(message = "URL blocked by SSRF protection") {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

/**
 * Fetch a user-supplied public URL while enforcing `isSafePublicUrl` on the
 * initial URL and every HTTP redirect hop (`redirect: "manual"`).
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  maxRedirects = 3,
): Promise<Response> {
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isSafePublicUrl(currentUrl)) {
      throw new SsrfBlockedError(`SSRF blocked: ${currentUrl}`);
    }

    const res = await fetch(currentUrl, {
      ...init,
      redirect: "manual",
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location || hop === maxRedirects) {
        throw new SsrfBlockedError("Redirect blocked or exceeded max hops");
      }
      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new SsrfBlockedError("Invalid redirect Location header");
      }
      continue;
    }

    return res;
  }

  throw new SsrfBlockedError("Exceeded maximum redirect hops");
}

// ── HTML & GitHub Helpers ─────────────────────────────────────────────────────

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

function parseGitHubRepo(rawUrl: string): { owner: string; repo: string } | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") {
      return null;
    }
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 2) return null;
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, "");
    if (!owner || !repo) return null;
    return { owner, repo };
  } catch {
    return null;
  }
}

function extractHtmlMeta(html: string): { title: string | null; description: string | null } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripHtml(titleMatch[1]).slice(0, 300) : null;

  const descMatch =
    html.match(
      /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["'][^>]*>/i,
    ) ??
    html.match(
      /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["'][^>]*>/i,
    ) ??
    html.match(
      /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["'][^>]*>/i,
    );
  const description = descMatch ? stripHtml(descMatch[1]).slice(0, 500) : null;

  return { title, description };
}

function safeHashEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex.trim().toLowerCase(), "utf8");
  const b = Buffer.from(bHex.trim().toLowerCase(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ── Category Fetchers ─────────────────────────────────────────────────────────

async function fetchSocialEvidence(
  sub: SubmissionProofInput,
): Promise<FetchedEvidence> {
  const flags: string[] = [];
  const data: Record<string, unknown> = {
    post_url: sub.post_url ?? null,
    submitted_post_text: sub.post_text ?? null,
  };

  if (sub.post_url) {
    if (!isSafePublicUrl(sub.post_url)) {
      flags.push("ssrf_blocked");
      return {
        category: "social",
        summary: "Submitted post URL was blocked by SSRF protection.",
        flags,
        data,
      };
    }

    try {
      const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(sub.post_url)}`;
      const res = await fetch(oembedUrl, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (res.ok) {
        const json = (await res.json()) as {
          html?: string;
          author_name?: string;
          author_url?: string;
        };
        const tweetText = json.html ? stripHtml(json.html) : "";
        data.oembed_author = json.author_name ?? null;
        data.oembed_author_url = json.author_url ?? null;
        data.oembed_text = tweetText || null;

        return {
          category: "social",
          summary: tweetText
            ? `Tweet by ${json.author_name ?? "unknown"}: ${tweetText}`
            : `Tweet verified via oEmbed (author: ${json.author_name ?? "unknown"}).`,
          flags,
          data,
        };
      }
    } catch {
      // Fall through cleanly to post_text fallback
    }
  }

  if (sub.post_text && sub.post_text.trim().length > 0) {
    if (sub.post_url) {
      flags.push("oembed_fallback");
    }
    return {
      category: "social",
      summary: `Submitted post text (oEmbed fallback): ${sub.post_text.trim()}`,
      flags,
      data,
    };
  }

  flags.push("tweet_unreachable");
  return {
    category: "social",
    summary: "Could not fetch tweet via oEmbed and no fallback post text was provided.",
    flags,
    data,
  };
}

async function fetchHackathonEvidence(
  sub: SubmissionProofInput,
): Promise<FetchedEvidence> {
  const flags: string[] = [];
  const data: Record<string, unknown> = {
    repo_url: sub.repo_url ?? null,
    demo_url: sub.demo_url ?? null,
    pitch_text: sub.pitch_text ?? null,
  };
  const summaryParts: string[] = [];

  if (sub.repo_url) {
    if (!isSafePublicUrl(sub.repo_url)) {
      flags.push("ssrf_blocked");
    } else {
      const parsed = parseGitHubRepo(sub.repo_url);
      if (!parsed) {
        flags.push("invalid_repo_url");
      } else {
        const ghHeaders: Record<string, string> = {
          Accept: "application/vnd.github+json",
          "User-Agent": "QUESTA-Verifier/2.0",
        };
        if (process.env.GITHUB_TOKEN) {
          ghHeaders.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
        }

        try {
          const repoRes = await fetch(
            `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`,
            {
              headers: ghHeaders,
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            },
          );

          if (!repoRes.ok) {
            flags.push("repo_unreachable");
            data.repo_status = repoRes.status;
          } else {
            const repoJson = (await repoRes.json()) as {
              full_name?: string;
              description?: string | null;
              stargazers_count?: number;
              language?: string | null;
              pushed_at?: string | null;
              default_branch?: string | null;
              topics?: string[];
            };

            data.full_name = repoJson.full_name ?? `${parsed.owner}/${parsed.repo}`;
            data.description = repoJson.description ?? null;
            data.stars = repoJson.stargazers_count ?? 0;
            data.language = repoJson.language ?? null;
            data.pushed_at = repoJson.pushed_at ?? null;
            data.topics = repoJson.topics ?? [];

            summaryParts.push(
              `Repo ${data.full_name} (${repoJson.language ?? "unknown"}, ${repoJson.stargazers_count ?? 0}★): ${repoJson.description ?? "no description"}`,
            );

            // Fetch README (best-effort)
            try {
              const readmeRes = await fetch(
                `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/readme`,
                {
                  headers: ghHeaders,
                  signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
                },
              );
              if (readmeRes.ok) {
                const readmeJson = (await readmeRes.json()) as {
                  content?: string;
                  encoding?: string;
                };
                if (readmeJson.content) {
                  const decoded =
                    readmeJson.encoding === "base64" || !readmeJson.encoding
                      ? Buffer.from(
                          readmeJson.content.replace(/\n/g, ""),
                          "base64",
                        ).toString("utf8")
                      : readmeJson.content;
                  const snippet = decoded.slice(0, MAX_README_CHARS);
                  data.readme_snippet = snippet;
                  summaryParts.push(`README (${snippet.length} chars) fetched.`);
                }
              }
            } catch {
              // README fetch failure is non-fatal
            }
          }
        } catch {
          flags.push("repo_unreachable");
        }
      }
    }
  } else {
    flags.push("missing_repo_url");
  }

  // Optional live demo URL reachability check
  if (sub.demo_url) {
    if (!isSafePublicUrl(sub.demo_url)) {
      flags.push("ssrf_blocked");
    } else {
      try {
        let demoRes = await safeFetch(sub.demo_url, {
          method: "HEAD",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (demoRes.status === 405) {
          demoRes = await safeFetch(sub.demo_url, {
            method: "GET",
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
        }
        data.demo_reachable = demoRes.ok;
        data.demo_status = demoRes.status;
        summaryParts.push(
          `Demo URL ${demoRes.ok ? "reachable" : "returned " + demoRes.status}.`,
        );
      } catch (err) {
        data.demo_reachable = false;
        flags.push(err instanceof SsrfBlockedError ? "ssrf_blocked" : "demo_unreachable");
      }
    }
  }

  return {
    category: "hackathon",
    summary:
      summaryParts.length > 0
        ? summaryParts.join(" ")
        : "Unable to verify hackathon repository.",
    flags,
    data,
  };
}

async function fetchContestEvidence(
  sub: SubmissionProofInput,
  campaign: CampaignProofContext,
): Promise<FetchedEvidence> {
  const flags: string[] = [];
  const targetUrl = sub.post_url || sub.demo_url || null;
  const data: Record<string, unknown> = {
    entry_url: targetUrl,
    photo_url: sub.photo_url ?? null,
    pitch_text: sub.pitch_text ?? sub.post_text ?? null,
  };
  const summaryParts: string[] = [];

  if (targetUrl) {
    if (!isSafePublicUrl(targetUrl)) {
      flags.push("ssrf_blocked");
    } else {
      try {
        const res = await safeFetch(targetUrl, {
          headers: { Accept: "text/html,*/*" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        data.entry_status = res.status;
        if (res.ok) {
          const html = (await res.text()).slice(0, 64_000);
          const { title, description } = extractHtmlMeta(html);
          data.page_title = title;
          data.page_description = description;
          if (title) summaryParts.push(`Title: ${title}`);
          if (description) summaryParts.push(`Description: ${description}`);
        } else {
          flags.push("entry_url_unreachable");
        }
      } catch (err) {
        flags.push(err instanceof SsrfBlockedError ? "ssrf_blocked" : "entry_url_unreachable");
      }
    }
  }

  if (sub.photo_url) {
    summaryParts.push("Uploaded media photo attached.");
    if (
      isSafePublicUrl(sub.photo_url) &&
      (process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY)
    ) {
      const vision = await visionInspectImage(
        sub.photo_url,
        `Describe this contest entry image concisely for "${campaign.title ?? "a creative contest"}". Note relevance and quality.`,
      );
      if (vision) {
        data.vision_analysis = vision;
        summaryParts.push(`Vision: ${vision}`);
      }
    }
  }

  return {
    category: "contest",
    summary:
      summaryParts.length > 0
        ? summaryParts.join(" ")
        : "Contest submission recorded without external metadata.",
    flags,
    data,
  };
}

async function fetchIrlEvidence(
  sub: SubmissionProofInput,
  campaign: CampaignProofContext,
): Promise<FetchedEvidence> {
  const flags: string[] = [];
  const data: Record<string, unknown> = {
    irl_location: campaign.irl_location ?? null,
    photo_url: sub.photo_url ?? null,
  };
  const summaryParts: string[] = [];

  let checkinVerified = false;
  if (campaign.checkin_code_hash) {
    const submittedCode = sub.checkin_code?.trim();
    if (submittedCode) {
      const computedHash = hashCheckinCode(submittedCode);
      checkinVerified = safeHashEqual(computedHash, campaign.checkin_code_hash);
    }
    if (checkinVerified) {
      summaryParts.push("IRL check-in code verified.");
    } else {
      flags.push("invalid_checkin_code");
      summaryParts.push("IRL check-in code did not match campaign hash.");
    }
  } else {
    checkinVerified = true;
    summaryParts.push("No check-in code required for this IRL event.");
  }

  data.checkin_verified = checkinVerified;

  if (campaign.require_photo && !sub.photo_url) {
    flags.push("missing_photo");
    summaryParts.push("Required attendance photo is missing.");
  } else if (sub.photo_url) {
    summaryParts.push("Attendance photo provided.");
    if (
      isSafePublicUrl(sub.photo_url) &&
      (process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY)
    ) {
      const vision = await visionInspectImage(
        sub.photo_url,
        `Inspect this IRL event check-in photo for "${campaign.title ?? "an event"}"${campaign.irl_location ? ` at ${campaign.irl_location}` : ""}. Does it appear to be a genuine in-person event photo?`,
      );
      if (vision) {
        data.vision_analysis = vision;
        summaryParts.push(`Vision: ${vision}`);
      }
    }
  }

  return {
    category: "irl",
    summary: summaryParts.join(" "),
    flags,
    checkin_verified: checkinVerified,
    data,
  };
}

/**
 * Dispatch evidence fetching for a submission according to its campaign category.
 */
export async function fetchProofEvidence(
  category: CampaignCategory,
  sub: SubmissionProofInput,
  campaign: CampaignProofContext,
): Promise<FetchedEvidence> {
  switch (category) {
    case "social":
      return fetchSocialEvidence(sub);
    case "hackathon":
      return fetchHackathonEvidence(sub);
    case "contest":
      return fetchContestEvidence(sub, campaign);
    case "irl":
      return fetchIrlEvidence(sub, campaign);
  }
}
