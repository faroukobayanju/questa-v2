/**
 * QUESTA v2 — Server-Side Soroban Operator Wallet
 *
 * Signs and submits `distribute_payouts` transactions on Stellar Soroban using
 * `STELLAR_OPERATOR_SECRET`.
 *
 * SECURITY: STELLAR_OPERATOR_SECRET must NEVER be referenced client-side,
 * logged, or included in error messages/context.
 */
import crypto from "crypto";
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { AppError, parseStellarError } from "../errors";
import { createRouteLogger } from "../logger";
import {
  getNetworkPassphrase,
  getSorobanServer,
  getVaultContractId,
  pollStellarTx,
} from "../stellar";

const log = createRouteLogger("agent/wallet");

let _cachedSecret: string | null = null;
let _cachedKeypair: Keypair | null = null;

function getOperatorKeypair(): Keypair {
  if (typeof window !== "undefined") {
    throw new AppError({
      code: "AGENT_WALLET_MISSING",
      userMessage: "Operator wallet can only be accessed on the server.",
      retryable: false,
    });
  }

  const secret = process.env.STELLAR_OPERATOR_SECRET?.trim();
  if (!secret) {
    throw new AppError({
      code: "AGENT_WALLET_MISSING",
      userMessage: "Stellar operator key is not configured.",
      retryable: false,
    });
  }

  if (_cachedKeypair && _cachedSecret === secret) {
    return _cachedKeypair;
  }

  try {
    const kp = Keypair.fromSecret(secret);
    _cachedSecret = secret;
    _cachedKeypair = kp;
    return kp;
  } catch {
    throw new AppError({
      code: "AGENT_WALLET_MISSING",
      userMessage: "Stellar operator secret key is invalid.",
      retryable: false,
    });
  }
}

/** Returns the Stellar G… public key of the server-side operator wallet. */
export function getOperatorAddress(): string {
  return getOperatorKeypair().publicKey();
}

/** SHA-256 hex digest (32 bytes = 64 lowercase hex chars) for on-chain reasoning_hash. */
export function hashReasoning(reasoning: string): string {
  return crypto.createHash("sha256").update(reasoning, "utf8").digest("hex");
}

export interface OperatorDistributeParams {
  campaignId: number;
  recipients: { recipient: string; amountStroops: bigint }[];
  reasoningHashHex: string;
}

/**
 * Build, simulate, sign, submit, and confirm `distribute_payouts` on the
 * deployed `questa_vault` Soroban contract using the operator keypair.
 */
export async function operatorDistributePayouts(
  params: OperatorDistributeParams,
): Promise<string> {
  const keypair = getOperatorKeypair();
  const operatorAddress = keypair.publicKey();

  const cleanHash = params.reasoningHashHex.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(cleanHash)) {
    throw new AppError({
      code: "AGENT_TX_FAILED",
      userMessage: "Invalid reasoning hash (expected 32-byte hex string).",
      retryable: false,
    });
  }

  for (const r of params.recipients) {
    if (!StrKey.isValidEd25519PublicKey(r.recipient)) {
      throw new AppError({
        code: "AGENT_TX_FAILED",
        userMessage: `Invalid recipient Stellar address: ${r.recipient}`,
        retryable: false,
      });
    }
    if (r.amountStroops <= BigInt(0)) {
      throw new AppError({
        code: "AGENT_TX_FAILED",
        userMessage: "Payout amount must be greater than zero.",
        retryable: false,
      });
    }
  }

  try {
    const server = getSorobanServer();
    const account = await server.getAccount(operatorAddress);
    const contract = new Contract(getVaultContractId());

    const recipientsScVal = xdr.ScVal.scvVec(
      params.recipients.map((r) =>
        xdr.ScVal.scvVec([
          Address.fromString(r.recipient).toScVal(),
          nativeToScVal(r.amountStroops, { type: "i128" }),
        ]),
      ),
    );
    const reasoningHashScVal = xdr.ScVal.scvBytes(Buffer.from(cleanHash, "hex"));

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: getNetworkPassphrase(),
    })
      .addOperation(
        contract.call(
          "distribute_payouts",
          Address.fromString(operatorAddress).toScVal(),
          nativeToScVal(BigInt(params.campaignId), { type: "u64" }),
          recipientsScVal,
          reasoningHashScVal,
        ),
      )
      .setTimeout(300)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw parseStellarError(new Error(sim.error), {
        action: "operatorDistributePayouts",
        campaignId: params.campaignId,
      });
    }

    const assembled = rpc.assembleTransaction(tx, sim).build();
    assembled.sign(keypair);

    const sendRes = await server.sendTransaction(assembled);
    if (sendRes.status === "ERROR") {
      const errDetail = sendRes.errorResult
        ? sendRes.errorResult.toXDR("base64")
        : "Soroban sendTransaction returned ERROR";
      throw new AppError({
        code: "AGENT_TX_FAILED",
        userMessage: "Operator payout transaction was rejected by Soroban RPC.",
        retryable: false,
        context: {
          campaignId: params.campaignId,
          hash: sendRes.hash,
          detail: errDetail,
        },
      });
    }

    if (sendRes.status === "TRY_AGAIN_LATER") {
      throw new AppError({
        code: "BROADCAST_FAILED",
        userMessage: "Soroban RPC is busy — please retry distribution shortly.",
        retryable: true,
        context: { campaignId: params.campaignId, hash: sendRes.hash },
      });
    }

    const polled = await pollStellarTx(sendRes.hash);
    log.info("Operator distribute_payouts confirmed", {
      campaignId: params.campaignId,
      txHash: polled.hash,
      recipientsCount: params.recipients.length,
      ledger: polled.ledger,
    });

    return polled.hash;
  } catch (err) {
    if (err instanceof AppError) throw err;
    log.error("Operator distribute_payouts threw", err, {
      campaignId: params.campaignId,
      operatorAddress,
    });
    throw parseStellarError(err, {
      action: "operatorDistributePayouts",
      campaignId: params.campaignId,
    });
  }
}
