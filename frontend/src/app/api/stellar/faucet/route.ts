import { NextResponse } from "next/server";
import {
  Asset,
  BASE_FEE,
  Memo,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { AppError, isAppError, parseStellarError, toastMessage } from "@/lib/errors";
import { createRouteLogger } from "@/lib/logger";
import { verifyPrivyRequest } from "@/lib/privy-server";
import {
  fetchXlmBalance,
  getHorizonServer,
  getNetworkPassphrase,
  getStellarNetwork,
} from "@/lib/stellar";
import {
  DEFAULT_FRIENDBOT_URL,
  getSponsorKeypair,
} from "@/lib/stellar-sponsor";

export const runtime = "nodejs";

const log = createRouteLogger("/api/stellar/faucet");
const TOP_UP_XLM_AMOUNT = "500.0000000";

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
    if (err.code === "WALLET_NOT_FOUND") return 400;
    if (err.code === "WRONG_CHAIN") return 403;
    if (err.code === "INSUFFICIENT_FUNDS") return 503;
  }
  return 500;
}

async function topUpFromSponsor(destination: string): Promise<string | null> {
  const sponsor = getSponsorKeypair();
  if (sponsor.publicKey() === destination) {
    return null;
  }

  try {
    const horizon = getHorizonServer();
    const sponsorAccount = await horizon.loadAccount(sponsor.publicKey());

    const tx = new TransactionBuilder(sponsorAccount, {
      fee: BASE_FEE,
      networkPassphrase: getNetworkPassphrase(),
    })
      .addOperation(
        Operation.payment({
          destination,
          asset: Asset.native(),
          amount: TOP_UP_XLM_AMOUNT,
        }),
      )
      .addMemo(Memo.text("QUESTA Testnet Top-Up"))
      .setTimeout(60)
      .build();

    tx.sign(sponsor);
    const result = await horizon.submitTransaction(tx);
    return result.hash;
  } catch (err) {
    throw parseStellarError(err, { action: "faucetSponsorTopUp", destination });
  }
}

export async function POST(req: Request) {
  const startedAt = log.start();
  try {
    if (getStellarNetwork() !== "testnet") {
      throw new AppError({
        code: "WRONG_CHAIN",
        userMessage: "Testnet faucet is only available on Stellar Testnet.",
        retryable: false,
      });
    }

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

    const address = user.stellarAddress;
    const fbRes = await fetch(
      `${DEFAULT_FRIENDBOT_URL}/?addr=${encodeURIComponent(address)}`,
      { headers: { Accept: "application/json" } },
    );

    let source: "friendbot" | "sponsor_topup" = "friendbot";
    let txHash: string | null = null;

    if (!fbRes.ok) {
      const bodyText = await fbRes.text().catch(() => "");
      const alreadyExists =
        fbRes.status === 400 &&
        /createAccountAlreadyExist|already\s*exist/i.test(bodyText);

      if (alreadyExists) {
        source = "sponsor_topup";
        txHash = await topUpFromSponsor(address);
      } else {
        throw new AppError({
          code: "BROADCAST_FAILED",
          userMessage: "Stellar Testnet Friendbot could not fund this account right now.",
          retryable: true,
          context: { status: fbRes.status },
        });
      }
    }

    const balanceXlm = await fetchXlmBalance(address);
    log.end("Faucet funded account", startedAt, {
      wallet: address,
      source,
      txHash: txHash ?? undefined,
      balanceXlm,
    });

    return NextResponse.json({
      funded: true,
      balanceXlm,
    });
  } catch (err) {
    const status = statusForError(err);
    log.error("Faucet request failed", err);
    return NextResponse.json(
      {
        error: toastMessage(err),
        code: isAppError(err) ? err.code : "BROADCAST_FAILED",
      },
      { status },
    );
  }
}
