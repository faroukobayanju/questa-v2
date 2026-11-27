/**
 * QUESTA v2 — Privy Extended-Chain Stellar Signing Helpers (Browser-safe)
 *
 * Bridges Privy's `useSignRawHash()` (raw 64-byte Ed25519 signature) with
 * Stellar's XDR `DecoratedSignature` envelope and Fee-Bump sponsorship flow.
 * Never import Node-only modules (fs, crypto) in this file.
 */

import { StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { AppError, parseStellarError } from "@/lib/errors";
import {
  getNetworkPassphrase,
  hexToBytes,
  stellarTxUrl,
} from "@/lib/stellar";

const ED25519_SIG_BYTES = 64;

export interface ExtractedStellarWallet {
  address: string;
  walletId?: string;
}

export type SignRawHashFn = (input: {
  address: string;
  chainType: "stellar";
  hash: `0x${string}`;
}) => Promise<{ signature: string }>;

export type GetAccessTokenFn = () => Promise<string | null>;

export interface SponsoredTxResult {
  txHash: string;
  status: string;
  explorerUrl: string;
  sponsored?: boolean;
}

/**
 * Attach a raw 64-byte Ed25519 signature (returned by Privy `signRawHash`)
 * to an unsigned Stellar transaction XDR as a `DecoratedSignature`.
 */
export function attachPrivySignature(
  txXdr: string,
  publicKey: string,
  rawSignatureHex: string,
): string {
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    throw new AppError({
      code: "WALLET_NOT_FOUND",
      userMessage: "Invalid Stellar Ed25519 public key.",
      retryable: false,
    });
  }

  const signature = hexToBytes(rawSignatureHex);
  if (signature.length !== ED25519_SIG_BYTES) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: `Expected 64-byte Ed25519 signature, received ${signature.length} bytes.`,
      retryable: false,
    });
  }

  const rawPubKey = StrKey.decodeEd25519PublicKey(publicKey);
  const hint = new Uint8Array(rawPubKey.subarray(-4));

  const tx = TransactionBuilder.fromXDR(txXdr, getNetworkPassphrase());
  const decorated = new xdr.DecoratedSignature({ hint, signature });
  tx.signatures.push(decorated);

  return tx.toXDR();
}

/**
 * Extract the user's Privy embedded Stellar wallet from `user.linkedAccounts`.
 * Supports both camelCase (`chainType`, client SDK) and snake_case (`chain_type`,
 * server SDK) shapes, while ignoring EVM, Solana, and non-wallet accounts.
 */
export function extractStellarWallet(
  linkedAccounts: unknown[],
): ExtractedStellarWallet | null {
  if (!Array.isArray(linkedAccounts)) return null;

  for (const item of linkedAccounts) {
    if (!item || typeof item !== "object") continue;
    const acc = item as Record<string, unknown>;
    const type = typeof acc.type === "string" ? acc.type.toLowerCase() : "";
    const chainType =
      typeof acc.chainType === "string"
        ? acc.chainType.toLowerCase()
        : typeof acc.chain_type === "string"
          ? acc.chain_type.toLowerCase()
          : "";

    if (type !== "wallet" || chainType !== "stellar") continue;

    const address = typeof acc.address === "string" ? acc.address.trim() : "";
    if (!address.startsWith("G")) continue;

    const walletId =
      typeof acc.id === "string" && acc.id.length > 0 ? acc.id : undefined;

    return walletId ? { address, walletId } : { address };
  }

  return null;
}

/**
 * Client-side helper: sign an unsigned Stellar tx hash via Privy `signRawHash`,
 * attach the Ed25519 `DecoratedSignature`, and submit the signed XDR to
 * `/api/stellar/sponsor` for Fee-Bump sponsorship & broadcast.
 */
export async function signAndSponsorTx(
  unsignedXdr: string,
  txHashHex: string,
  address: string,
  signRawHash: SignRawHashFn,
  getAccessToken: GetAccessTokenFn,
): Promise<SponsoredTxResult> {
  const normalizedHash = (
    txHashHex.startsWith("0x") ? txHashHex : `0x${txHashHex}`
  ) as `0x${string}`;

  let rawSignature: string;
  try {
    const res = await signRawHash({
      address,
      chainType: "stellar",
      hash: normalizedHash,
    });
    rawSignature = res.signature;
  } catch (err) {
    throw parseStellarError(err, { action: "signRawHash", address });
  }

  const signedXdr = attachPrivySignature(unsignedXdr, address, rawSignature);

  const token = await getAccessToken();
  if (!token) {
    throw new AppError({
      code: "NOT_AUTHENTICATED",
      userMessage: "Please sign in again before submitting this transaction.",
      retryable: false,
    });
  }

  const sponsorRes = await fetch("/api/stellar/sponsor", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ signedXdr }),
  });

  const payload = (await sponsorRes.json().catch(() => ({}))) as {
    txHash?: string;
    status?: string;
    sponsored?: boolean;
    error?: string;
    code?: string;
  };

  if (!sponsorRes.ok || !payload.txHash) {
    throw new AppError({
      code: sponsorRes.status === 401 ? "UNAUTHORIZED" : "SPONSOR_REJECTED",
      userMessage:
        payload.error || "Fee-Bump sponsor rejected this transaction.",
      retryable: sponsorRes.status >= 500,
      context: { status: sponsorRes.status, code: payload.code },
    });
  }

  return {
    txHash: payload.txHash,
    status: payload.status || "SUBMITTED",
    explorerUrl: stellarTxUrl(payload.txHash),
    sponsored: payload.sponsored,
  };
}
