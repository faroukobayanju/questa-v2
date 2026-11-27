import { NextResponse } from "next/server";
import { isAppError, toastMessage } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import { ensureAccountActivated } from "@/lib/stellar-sponsor";
import { getSupabaseServer, type ProfileRow } from "@/lib/supabase";

export const runtime = "nodejs";

const log = createRouteLogger("/api/stellar/activate");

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
    if (err.code === "WALLET_NOT_FOUND") {
      return 400;
    }
  }
  return 500;
}

export async function POST(req: Request) {
  const startedAt = log.start();
  try {
    const user = await verifyPrivyRequest(req);
    if (!user.stellarAddress) {
      return NextResponse.json(
        {
          error:
            "Privy embedded Stellar wallet is not provisioned yet. Please retry shortly.",
          code: "WALLET_NOT_FOUND",
        },
        { status: 400 },
      );
    }

    const address = user.stellarAddress;
    const activation = await ensureAccountActivated(address);

    // Upsert profile row without clobbering existing display_name / avatar_url
    let profile: ProfileRow | null = null;
    try {
      const supabase = getSupabaseServer();
      const { data: existing } = await supabase
        .from("profiles")
        .select("*")
        .eq("wallet_address", address)
        .maybeSingle();

      const now = new Date().toISOString();
      const upsertRow: Record<string, unknown> = {
        wallet_address: address,
        privy_user_id: user.privyUserId,
        email: user.email ?? existing?.email ?? null,
        updated_at: now,
      };
      if (user.twitter) {
        upsertRow.twitter = user.twitter.replace(/^@/, "");
      } else if (existing?.twitter) {
        upsertRow.twitter = existing.twitter;
      }

      const { data: upserted, error: upsertErr } = await supabase
        .from("profiles")
        .upsert(upsertRow, { onConflict: "wallet_address" })
        .select("*")
        .single();

      if (upsertErr) {
        log.warn("Profile upsert returned error", {
          wallet: address,
          errorMessage: upsertErr.message,
        });
        profile = (existing as ProfileRow | null) ?? null;
      } else {
        profile = upserted as ProfileRow;
      }
    } catch (dbErr) {
      log.warn("Supabase profile upsert skipped", {
        wallet: address,
        errorMessage: dbErr instanceof Error ? dbErr.message : String(dbErr),
      });
    }

    log.end("Account activation completed", startedAt, {
      wallet: address,
      alreadyExisted: activation.alreadyExisted,
      balanceXlm: activation.balanceXlm,
    });

    return NextResponse.json({
      address,
      activated: true,
      balanceXlm: activation.balanceXlm,
      profile,
    });
  } catch (err) {
    const status = authStatusForError(err);
    log.error("Account activation failed", err);
    return NextResponse.json(
      {
        error: toastMessage(err),
        code: isAppError(err) ? err.code : "BROADCAST_FAILED",
      },
      { status },
    );
  }
}
