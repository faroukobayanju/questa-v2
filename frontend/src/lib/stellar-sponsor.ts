/**
 * QUESTA v2 — Server-Side Stellar Fee-Bump Sponsor & Idempotent Activation
 *
 * Pure inner-transaction allowlist validation, Fee-Bump wrapping, and
 * idempotent Testnet Friendbot activation helper.
 * NEVER import this file in client components.
 */

import {
  Address,
  FeeBumpTransaction,
  Keypair,
  StrKey,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { AppError } from "@/lib/errors";
import { getHorizonUrl, getNetworkPassphrase } from "@/lib/stellar";

/** Maximum inner-transaction fee the sponsor will cover: 1 XLM (10,000,000 stroops). */
export const MAX_SPONSORED_FEE_STROOPS = 10_000_000;
const MIN_FEE_BUMP_STROOPS = BigInt(200_000);
const ZERO_BIGINT = BigInt(0);
export const DEFAULT_FRIENDBOT_URL = "https://friendbot.stellar.org";

export type SponsoredTxKind = "soroban" | "payment";

export interface ValidatedSponsoredTx {
  kind: SponsoredTxKind;
  innerTx: Transaction;
}

export interface ActivationResult {
  activated: boolean;
  alreadyExisted: boolean;
  balanceXlm: number;
}

function rejectSponsor(userMessage: string, context?: Record<string, unknown>): never {
  throw new AppError({
    code: "SPONSOR_REJECTED",
    userMessage,
    retryable: false,
    context,
  });
}

/**
 * Load the server-only Fee-Bump sponsor Keypair from `STELLAR_SPONSOR_SECRET`.
 * Never log or return the secret seed.
 */
export function getSponsorKeypair(): Keypair {
  const secret = process.env.STELLAR_SPONSOR_SECRET?.trim();
  if (!secret || !StrKey.isValidEd25519SecretSeed(secret)) {
    throw new AppError({
      code: "AGENT_WALLET_MISSING",
      userMessage: "Stellar sponsor key is not configured on the server.",
      retryable: false,
    });
  }
  return Keypair.fromSecret(secret);
}

/**
 * Extract the target Soroban contract ID from an `invokeHostFunction` operation.
 * Returns `null` for non-`InvokeContract` host functions (e.g. uploadWasm, createContract).
 */
function extractInvokeContractId(func: xdr.HostFunction): string | null {
  const raw = func as unknown as {
    type?: string;
    invokeContract?: { contractAddress?: xdr.ScAddress };
    switch?: () => { name?: string };
  };

  if (raw.type === "hostFunctionTypeInvokeContract" && raw.invokeContract?.contractAddress) {
    try {
      return Address.fromScAddress(raw.invokeContract.contractAddress).toString();
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Extract raw 64-byte Ed25519 signature bytes from a DecoratedSignature across
 * stellar-sdk XDR representations.
 */
function extractSignatureBytes(sig: xdr.DecoratedSignature): Uint8Array | null {
  const raw = sig as unknown as {
    signature?: Uint8Array | { value?: Uint8Array } | (() => Uint8Array);
  };
  if (typeof raw.signature === "function") {
    return raw.signature();
  }
  if (raw.signature instanceof Uint8Array) {
    return raw.signature;
  }
  if (raw.signature && raw.signature.value instanceof Uint8Array) {
    return raw.signature.value;
  }
  return null;
}

/**
 * Strictly validate an inner Stellar transaction before wrapping it in a
 * server-sponsored Fee-Bump transaction.
 *
 * Enforces:
 * 1. Valid non-FeeBump Transaction XDR on the active Stellar network passphrase.
 * 2. `innerTx.source === expectedSource` (caller's authenticated Privy wallet).
 * 3. Exactly 1 operation (blocks bundled accountMerge / setOptions attacks).
 * 4. Fee within `[1, MAX_SPONSORED_FEE_STROOPS]` stroops (<= 1 XLM).
 * 5. No foreign `op.source` override.
 * 6. Operation allowlist:
 *    - `invokeHostFunction` (`InvokeContract`) targeting `allowedContractId` ONLY, OR
 *    - `payment` for native XLM ONLY.
 * 7. Valid cryptographic Ed25519 signature by `expectedSource` over `innerTx.hash()`.
 */
export function validateSponsoredInnerTx(
  signedXdr: string,
  expectedSource: string,
  allowedContractId: string,
  networkPassphrase: string = getNetworkPassphrase(),
): ValidatedSponsoredTx {
  if (typeof signedXdr !== "string" || signedXdr.trim().length === 0) {
    rejectSponsor("Missing signed transaction XDR.");
  }
  if (!StrKey.isValidEd25519PublicKey(expectedSource)) {
    rejectSponsor("Invalid expected Stellar source address.");
  }
  if (!StrKey.isValidContract(allowedContractId)) {
    rejectSponsor("Invalid allowed Soroban contract ID.");
  }

  let parsed: Transaction | FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(signedXdr.trim(), networkPassphrase);
  } catch {
    rejectSponsor("Malformed Stellar transaction XDR.");
  }

  if (parsed instanceof FeeBumpTransaction) {
    rejectSponsor("Nested Fee-Bump transactions are not permitted.");
  }

  const innerTx = parsed;

  if (innerTx.source !== expectedSource) {
    rejectSponsor("Transaction source does not match authenticated wallet.", {
      source: innerTx.source,
      expectedSource,
    });
  }

  if (innerTx.operations.length !== 1) {
    rejectSponsor("Sponsored transactions must contain exactly one operation.", {
      operationCount: innerTx.operations.length,
    });
  }

  let feeStroops: bigint;
  try {
    feeStroops = BigInt(innerTx.fee);
  } catch {
    rejectSponsor("Invalid transaction fee.");
  }

  if (feeStroops <= ZERO_BIGINT || feeStroops > BigInt(MAX_SPONSORED_FEE_STROOPS)) {
    rejectSponsor(
      `Transaction fee exceeds maximum sponsored limit (${MAX_SPONSORED_FEE_STROOPS} stroops).`,
      { fee: innerTx.fee },
    );
  }

  const op = innerTx.operations[0];

  if (op.source && op.source !== expectedSource) {
    rejectSponsor("Foreign operation source override is not permitted.", {
      opSource: op.source,
    });
  }

  let kind: SponsoredTxKind;

  if (op.type === "payment") {
    if (!op.asset.isNative()) {
      rejectSponsor("Only native XLM payments can be sponsored.", {
        assetCode: op.asset.getCode(),
      });
    }
    kind = "payment";
  } else if (op.type === "invokeHostFunction") {
    const targetContractId = extractInvokeContractId(op.func);
    if (!targetContractId || targetContractId !== allowedContractId) {
      rejectSponsor("Contract invocation is not on the sponsor allowlist.", {
        targetContractId,
        allowedContractId,
      });
    }
    kind = "soroban";
  } else {
    rejectSponsor(`Operation type "${op.type}" is not permitted for sponsorship.`, {
      opType: op.type,
    });
  }

  // Cryptographic signature verification against innerTx.hash()
  if (!innerTx.signatures || innerTx.signatures.length === 0) {
    rejectSponsor("Inner transaction is missing caller signature.");
  }

  const callerKeypair = Keypair.fromPublicKey(expectedSource);
  const txHash = innerTx.hash();
  let validSignature = false;

  for (const decoratedSig of innerTx.signatures) {
    const sigBytes = extractSignatureBytes(decoratedSig);
    if (sigBytes && sigBytes.length === 64) {
      try {
        if (callerKeypair.verify(txHash, sigBytes)) {
          validSignature = true;
          break;
        }
      } catch {
        // Continue checking remaining signatures
      }
    }
  }

  if (!validSignature) {
    rejectSponsor("Inner transaction signature does not match authenticated wallet.");
  }

  return { kind, innerTx };
}

/**
 * Wrap a validated inner transaction in a Fee-Bump transaction paid and signed
 * by `sponsorKeypair`.
 */
export function buildSponsoredFeeBumpTx(
  innerTx: Transaction,
  sponsorKeypair: Keypair,
  networkPassphrase: string = getNetworkPassphrase(),
): FeeBumpTransaction {
  const innerFee = BigInt(innerTx.fee);
  const maxAllowed = BigInt(MAX_SPONSORED_FEE_STROOPS);
  const desiredFee = innerFee > MIN_FEE_BUMP_STROOPS ? innerFee : MIN_FEE_BUMP_STROOPS;
  const feeBumpMaxFee = desiredFee > maxAllowed ? maxAllowed : desiredFee;

  const feeBump = TransactionBuilder.buildFeeBumpTransaction(
    sponsorKeypair,
    feeBumpMaxFee.toString(),
    innerTx,
    networkPassphrase,
  );
  feeBump.sign(sponsorKeypair);
  return feeBump;
}

// ── Idempotent Testnet Account Activation (Review Focus #3) ──────────────────

interface HorizonAccountResponse {
  balances?: Array<{ asset_type: string; balance: string }>;
}

function parseNativeBalance(payload: HorizonAccountResponse): number {
  const native = payload.balances?.find((b) => b.asset_type === "native");
  const parsed = native ? Number(native.balance) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

async function readHorizonAccountBalance(
  address: string,
  horizonBase: string,
  fetchImpl: typeof fetch,
): Promise<{ exists: boolean; balanceXlm: number }> {
  const res = await fetchImpl(
    `${horizonBase}/accounts/${encodeURIComponent(address)}`,
    { headers: { Accept: "application/json" } },
  );

  if (res.status === 404) {
    return { exists: false, balanceXlm: 0 };
  }
  if (!res.ok) {
    throw new AppError({
      code: "BROADCAST_FAILED",
      userMessage: `Could not query Stellar Horizon account (${res.status}).`,
      retryable: true,
    });
  }

  const data = (await res.json()) as HorizonAccountResponse;
  return { exists: true, balanceXlm: parseNativeBalance(data) };
}

/**
 * Idempotently ensure a Stellar Testnet account exists and is funded.
 *
 * 1. Checks Horizon `/accounts/{address}` first (skips Friendbot if already active).
 * 2. If 404, calls Friendbot (`https://friendbot.stellar.org/?addr={address}`).
 * 3. Treats Friendbot HTTP 400 `createAccountAlreadyExist` as idempotent success.
 */
export async function ensureAccountActivated(
  address: string,
  opts?: {
    horizonUrl?: string;
    friendbotUrl?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<ActivationResult> {
  if (!StrKey.isValidEd25519PublicKey(address)) {
    throw new AppError({
      code: "WALLET_NOT_FOUND",
      userMessage: "Invalid Stellar account address.",
      retryable: false,
    });
  }

  const horizonBase = (opts?.horizonUrl || getHorizonUrl()).replace(/\/$/, "");
  const friendbotBase = (opts?.friendbotUrl || DEFAULT_FRIENDBOT_URL).replace(/\/$/, "");
  const fetchImpl = opts?.fetchImpl || fetch;

  const existing = await readHorizonAccountBalance(address, horizonBase, fetchImpl);
  if (existing.exists) {
    return {
      activated: true,
      alreadyExisted: true,
      balanceXlm: existing.balanceXlm,
    };
  }

  const fbRes = await fetchImpl(
    `${friendbotBase}/?addr=${encodeURIComponent(address)}`,
    { headers: { Accept: "application/json" } },
  );

  if (fbRes.ok) {
    const after = await readHorizonAccountBalance(address, horizonBase, fetchImpl);
    return {
      activated: true,
      alreadyExisted: false,
      balanceXlm: after.exists ? after.balanceXlm : 10_000,
    };
  }

  if (fbRes.status === 400) {
    const bodyText = await fbRes.text().catch(() => "");
    if (/createAccountAlreadyExist|already\s*exist/i.test(bodyText)) {
      const after = await readHorizonAccountBalance(address, horizonBase, fetchImpl);
      return {
        activated: true,
        alreadyExisted: true,
        balanceXlm: after.balanceXlm,
      };
    }
  }

  throw new AppError({
    code: "BROADCAST_FAILED",
    userMessage: "Could not activate Stellar Testnet account via Friendbot.",
    retryable: true,
    context: { status: fbRes.status },
  });
}
