import { NextResponse } from "next/server";
import { isAppError, toastMessage } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import { getSupabaseServer, type ProfileRow } from "@/lib/supabase";

export const runtime = "nodejs";

const log = createRouteLogger("/api/profile");

const MAX_DISPLAY_NAME_LEN = 60;
const MAX_AVATAR_BYTES = 300 * 1024; // 300 KB
const MAX_AVATAR_URL_LEN = 2048;
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i;
const TWITTER_HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

function authStatusForError(err: unknown): number {
  if (isAppError(err)) {
    if (
      err.code === "UNAUTHORIZED" ||
      err.code === "PRIVY_AUTH_FAILED" ||
      err.code === "NOT_AUTHENTICATED" ||
      err.code === "SESSION_EXPIRED"
    ) {
      return 401;
    }
    if (err.code === "WALLET_NOT_FOUND") return 400;
  }
  return 500;
}

function validateAvatarUrl(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === null || raw === "") {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "avatar_url must be a string or null." };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }

  if (trimmed.startsWith("data:")) {
    const match = trimmed.match(DATA_IMAGE_RE);
    if (!match) {
      return {
        ok: false,
        error: "Avatar data URI must be a base64 PNG, JPEG, WebP, or GIF image.",
      };
    }
    const base64Body = match[2];
    const decodedBytes = Math.floor((base64Body.length * 3) / 4);
    if (decodedBytes > MAX_AVATAR_BYTES || Buffer.byteLength(trimmed, "utf8") > MAX_AVATAR_BYTES * 1.4) {
      return {
        ok: false,
        error: "Avatar image must be 300 KB or smaller.",
      };
    }
    return { ok: true, value: trimmed };
  }

  if (trimmed.length > MAX_AVATAR_URL_LEN) {
    return { ok: false, error: "avatar_url is too long." };
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return { ok: false, error: "avatar_url must use https:// or a data:image/ URI." };
    }
    return { ok: true, value: parsed.toString() };
  } catch {
    return { ok: false, error: "avatar_url is not a valid URL." };
  }
}

function normalizeTwitterHandle(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === null || raw === "") {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "twitter must be a string or null." };
  }
  const cleaned = raw.trim().replace(/^@/, "");
  if (!cleaned) {
    return { ok: true, value: null };
  }
  if (!TWITTER_HANDLE_RE.test(cleaned)) {
    return {
      ok: false,
      error: "Invalid X/Twitter handle format (1-15 letters, numbers, or underscores).",
    };
  }
  return { ok: true, value: cleaned };
}

export async function GET(req: Request) {
  const startedAt = log.start();
  try {
    const user = await verifyPrivyRequest(req);
    if (!user.stellarAddress) {
      return NextResponse.json(
        {
          error: "Privy embedded Stellar wallet is not provisioned yet.",
          code: "WALLET_NOT_FOUND",
        },
        { status: 400 },
      );
    }

    const supabase = getSupabaseServer();
    const { data: existing, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("wallet_address", user.stellarAddress)
      .maybeSingle();

    if (error) {
      log.error("Failed to fetch profile", error, { wallet: user.stellarAddress });
      return NextResponse.json(
        { error: "Failed to load profile." },
        { status: 500 },
      );
    }

    let profile = existing as ProfileRow | null;
    const privyTwitter = user.twitter ? user.twitter.replace(/^@/, "") : null;

    // Sync Privy-linked Twitter or bootstrap row if missing
    if (!profile || (privyTwitter && profile.twitter !== privyTwitter)) {
      const now = new Date().toISOString();
      const upsertPayload: Record<string, unknown> = {
        wallet_address: user.stellarAddress,
        privy_user_id: user.privyUserId,
        email: user.email ?? profile?.email ?? null,
        display_name: profile?.display_name ?? null,
        avatar_url: profile?.avatar_url ?? null,
        twitter: privyTwitter ?? profile?.twitter ?? null,
        updated_at: now,
      };

      const { data: synced, error: syncErr } = await supabase
        .from("profiles")
        .upsert(upsertPayload, { onConflict: "wallet_address" })
        .select("*")
        .single();

      if (!syncErr && synced) {
        profile = synced as ProfileRow;
      }
    }

    log.end("Loaded profile", startedAt, { wallet: user.stellarAddress });
    return NextResponse.json({ profile });
  } catch (err) {
    const status = authStatusForError(err);
    log.error("GET /api/profile failed", err);
    return NextResponse.json(
      {
        error: toastMessage(err),
        code: isAppError(err) ? err.code : "QUERY_FAILED",
      },
      { status },
    );
  }
}

export async function PATCH(req: Request) {
  const startedAt = log.start();
  try {
    const user = await verifyPrivyRequest(req);
    if (!user.stellarAddress) {
      return NextResponse.json(
        {
          error: "Privy embedded Stellar wallet is not provisioned yet.",
          code: "WALLET_NOT_FOUND",
        },
        { status: 400 },
      );
    }

    let body: {
      display_name?: unknown;
      avatar_url?: unknown;
      twitter?: unknown;
    };
    try {
      body = (await req.json()) as {
        display_name?: unknown;
        avatar_url?: unknown;
        twitter?: unknown;
      };
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 },
      );
    }

    const supabase = getSupabaseServer();
    const { data: existing } = await supabase
      .from("profiles")
      .select("*")
      .eq("wallet_address", user.stellarAddress)
      .maybeSingle();

    const current = existing as ProfileRow | null;
    let displayName = current?.display_name ?? null;
    let avatarUrl = current?.avatar_url ?? null;
    let twitter = current?.twitter ?? null;

    if (body.display_name !== undefined) {
      if (body.display_name === null) {
        displayName = null;
      } else if (typeof body.display_name === "string") {
        const trimmed = body.display_name.trim();
        if (trimmed.length > MAX_DISPLAY_NAME_LEN) {
          return NextResponse.json(
            {
              error: `display_name must be at most ${MAX_DISPLAY_NAME_LEN} characters.`,
            },
            { status: 400 },
          );
        }
        displayName = trimmed.length > 0 ? trimmed : null;
      } else {
        return NextResponse.json(
          { error: "display_name must be a string or null." },
          { status: 400 },
        );
      }
    }

    if (body.avatar_url !== undefined) {
      const checked = validateAvatarUrl(body.avatar_url);
      if (!checked.ok) {
        return NextResponse.json({ error: checked.error }, { status: 400 });
      }
      avatarUrl = checked.value;
    }

    // Always sync Twitter from Privy linked accounts when present
    if (user.twitter) {
      twitter = user.twitter.replace(/^@/, "");
    } else if (body.twitter !== undefined) {
      const checked = normalizeTwitterHandle(body.twitter);
      if (!checked.ok) {
        return NextResponse.json({ error: checked.error }, { status: 400 });
      }
      twitter = checked.value;
    }

    const now = new Date().toISOString();
    const { data: updated, error: upsertErr } = await supabase
      .from("profiles")
      .upsert(
        {
          wallet_address: user.stellarAddress,
          privy_user_id: user.privyUserId,
          email: user.email ?? current?.email ?? null,
          display_name: displayName,
          avatar_url: avatarUrl,
          twitter,
          updated_at: now,
        },
        { onConflict: "wallet_address" },
      )
      .select("*")
      .single();

    if (upsertErr) {
      if (upsertErr.code === "23505") {
        return NextResponse.json(
          { error: "That X handle is already linked to another wallet." },
          { status: 409 },
        );
      }
      log.error("Profile upsert failed", upsertErr, {
        wallet: user.stellarAddress,
      });
      return NextResponse.json(
        { error: "Failed to update profile." },
        { status: 500 },
      );
    }

    log.end("Updated profile", startedAt, { wallet: user.stellarAddress });
    return NextResponse.json({ profile: updated as ProfileRow });
  } catch (err) {
    const status = authStatusForError(err);
    log.error("PATCH /api/profile failed", err);
    return NextResponse.json(
      {
        error: toastMessage(err),
        code: isAppError(err) ? err.code : "QUERY_FAILED",
      },
      { status },
    );
  }
}
