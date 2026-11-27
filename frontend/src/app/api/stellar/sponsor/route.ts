import { NextResponse } from "next/server";
import { AppError, isAppError, parseStellarError, toastMessage } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import {
  getHorizonServer,
  getSorobanServer,
  getVaultContractId,
  pollStellarTx,
  stellarTxUrl,
} from "@/lib/stellar";
import {
  buildSponsoredFeeBumpTx,
  getSponsorKeypair,
  validateSponsoredInnerTx,
} from "@/lib/stellar-sponsor";

export const runtime = "nodejs";

const log = createRouteLogger("/api/stellar/sponsor");

function statusForError(err: unknown): number {
  if (isAppError(err)) {
    if (
      err.code === "UNAUTHORIZED" ||
      err.code === "PRIVY_AUTH_FAILED" ||
      err.code === "NOT_AUTHENTICATED" ||
      err.code === "SESSION_EXPIRED"
    ) {
      return 401;
    }
    if (err.code === "SPONSOR_REJECTED") {
      return 403;
    }
    if (
      err.code === "WALLET_NOT_FOUND" ||
      err.code === "INSUFFICIENT_FUNDS" ||
      err.code === "CONTRACT_ERROR"
    ) {
      return 400;
    }
    if (err.code === "SEQUENCE_MISMATCH") {
      return 409;
    }
    if (err.code === "TX_TIMEOUT") {
      return 504;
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
          error: "Privy embedded Stellar wallet is not provisioned yet.",
          code: "WALLET_NOT_FOUND",
        },
        { status: 400 },
      );
    }

    let body: { signedXdr?: unknown };
    try {
      body = (await req.json()) as { signedXdr?: unknown };
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "TX_FAILED" },
        { status: 400 },
      );
    }

    if (typeof body?.signedXdr !== "string" || body.signedXdr.trim().length === 0) {
      return NextResponse.json(
        { error: "Missing required field: signedXdr.", code: "TX_FAILED" },
        { status: 400 },
      );
    }

    const validated = validateSponsoredInnerTx(
      body.signedXdr,
      user.stellarAddress,
      getVaultContractId(),
    );

    const sponsor = getSponsorKeypair();
    const feeBump = buildSponsoredFeeBumpTx(validated.innerTx, sponsor);

    let txHash: string;

    if (validated.kind === "soroban") {
      const server = getSorobanServer();
      let sendRes;
      try {
        sendRes = await server.sendTransaction(feeBump);
      } catch (err) {
        throw parseStellarError(err, { action: "sponsorSendSoroban" });
      }

      if (sendRes.status === "ERROR") {
        throw parseStellarError(
          new Error(
            sendRes.errorResult
              ? String(sendRes.errorResult.toXDR("base64"))
              : "Soroban sendTransaction returned ERROR",
          ),
          { action: "sponsorSendSoroban", status: sendRes.status },
        );
      }

      if (!sendRes.hash) {
        throw new AppError({
          code: "TX_AMBIGUOUS",
          userMessage: "Soroban RPC did not return a transaction hash.",
          retryable: false,
        });
      }

      txHash = sendRes.hash;
      await pollStellarTx(txHash);
    } else {
      const horizon = getHorizonServer();
      try {
        const submitRes = await horizon.submitTransaction(feeBump);
        txHash = submitRes.hash;
      } catch (err) {
        throw parseStellarError(err, { action: "sponsorSubmitPayment" });
      }
    }

    const explorerUrl = stellarTxUrl(txHash);
    log.end("Sponsored transaction confirmed", startedAt, {
      wallet: user.stellarAddress,
      kind: validated.kind,
      txHash,
    });

    return NextResponse.json({
      txHash,
      explorerUrl,
    });
  } catch (err) {
    const status = statusForError(err);
    log.error("Sponsor transaction failed", err);
    return NextResponse.json(
      {
        error: toastMessage(err),
        code: isAppError(err) ? err.code : "TX_FAILED",
      },
      { status },
    );
  }
}
