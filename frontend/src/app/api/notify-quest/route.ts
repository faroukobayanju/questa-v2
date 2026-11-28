import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isAppError, toastMessage } from "@/lib/errors";
import { verifyPrivyRequest } from "@/lib/privy-server";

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
  }
  return 500;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function POST(req: NextRequest) {
  try {
    await verifyPrivyRequest(req);
  } catch (err) {
    return NextResponse.json(
      { error: toastMessage(err) },
      { status: authStatusForError(err) },
    );
  }

  const RESEND_API_KEY = process.env.RESEND_API_KEY;
  if (!RESEND_API_KEY) {
    // Email sending not configured — silently succeed so campaign creation isn't blocked
    return NextResponse.json({ ok: true, sent: 0 });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    "";
  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json({ ok: true, sent: 0 });
  }
  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let title = "New Quest";
  let platform = "Social Quest";
  let rewardXlm = "0";
  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (typeof body.title === "string" && body.title.trim()) {
      title = body.title.trim().slice(0, 200);
    }
    if (typeof body.platform === "string" && body.platform.trim()) {
      platform = body.platform.trim().slice(0, 100);
    }
    if (
      (typeof body.rewardXlm === "string" ||
        typeof body.rewardXlm === "number") &&
      String(body.rewardXlm).trim()
    ) {
      rewardXlm = String(body.rewardXlm).trim().slice(0, 40);
    }
  } catch {}

  const safeTitle = escapeHtml(title);
  const safePlatform = escapeHtml(platform);
  const safeRewardXlm = escapeHtml(rewardXlm);

  // Fetch all subscribers
  const { data: subscribers, error } = await supabase
    .from("email_subscribers")
    .select("email");

  if (error || !subscribers || subscribers.length === 0) {
    return NextResponse.json({ ok: true, sent: 0 });
  }

  const html = `
    <div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#0D0A07;color:#F0EAE0;border-radius:12px">
      <p style="font-size:22px;font-weight:600;margin:0 0 8px;letter-spacing:-0.02em">🎯 New Quest on Questa</p>
      <p style="color:#B8A990;font-size:14px;margin:0 0 24px">A new quest has just been published on Stellar.</p>
      <div style="background:#1A1510;border:1px solid #2A2018;border-radius:10px;padding:16px;margin-bottom:24px">
        <p style="margin:0 0 4px;font-weight:600;font-size:15px">${safeTitle}</p>
        <p style="margin:0;color:#7A6855;font-size:13px">${safePlatform} · ${safeRewardXlm} XLM reward pool</p>
      </div>
      <a href="${process.env.NEXT_PUBLIC_APP_URL ?? "https://questa.xyz"}/quests"
         style="display:inline-block;background:#B9752B;color:#FFF8F0;text-decoration:none;padding:12px 24px;border-radius:999px;font-size:14px;font-weight:500">
        View Quest →
      </a>
      <p style="margin:24px 0 0;font-size:11px;color:#7A6855">
        You're receiving this because you subscribed on Questa.
      </p>
    </div>
  `;

  let sent = 0;
  await Promise.allSettled(
    subscribers.map(async (row: { email: string }) => {
      const res = await fetch("https://api.resend.com/emails", {
        method:  "POST",
        headers: {
          "Authorization": `Bearer ${RESEND_API_KEY}`,
          "Content-Type":  "application/json",
        },
        body: JSON.stringify({
          from:    "Questa <quests@questa.xyz>",
          to:      row.email,
          subject: `New Quest: ${title}`,
          html,
        }),
      });
      if (res.ok) sent++;
    })
  );

  return NextResponse.json({ ok: true, sent });
}
