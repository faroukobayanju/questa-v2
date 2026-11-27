/**
 * QUESTA v2 — Stellar & Soroban SDK Core (Browser-safe)
 *
 * Pure @stellar/stellar-sdk + Uint8Array/hex helpers.
 * Never import Node-only modules (fs, crypto) in this file.
 */

import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Memo,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { AppError, parseStellarError } from "@/lib/errors";

// ── Constants & Configuration ─────────────────────────────────────────────────

export const STROOPS_PER_XLM = BigInt(10_000_000);
const ZERO_BIGINT = BigInt(0);
const STROOP_DECIMALS = 7;

export const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
export const DEFAULT_HORIZON_URL = "https://horizon-testnet.stellar.org";
export const DEFAULT_VAULT_CONTRACT_ID =
  "CDUWNR6CI52US5GRPEXCXF7NHNN2LGAIXGLWRUJIUVKPKQD456NFSXXC";
export const DEFAULT_XLM_SAC_ID =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

/** Valid Ed25519 all-zero StrKey public key used strictly for read-only simulations. */
const READ_ONLY_SOURCE_ACCOUNT =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export function getStellarNetwork(): "testnet" | "public" {
  const net = (process.env.NEXT_PUBLIC_STELLAR_NETWORK || "testnet").toLowerCase();
  return net === "mainnet" || net === "public" ? "public" : "testnet";
}

export function getNetworkPassphrase(): string {
  return getStellarNetwork() === "public" ? Networks.PUBLIC : Networks.TESTNET;
}

export function getRpcUrl(): string {
  return process.env.NEXT_PUBLIC_STELLAR_RPC_URL || DEFAULT_RPC_URL;
}

export function getHorizonUrl(): string {
  return process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL || DEFAULT_HORIZON_URL;
}

export function getVaultContractId(): string {
  return process.env.NEXT_PUBLIC_STELLAR_CONTRACT_ID || DEFAULT_VAULT_CONTRACT_ID;
}

export function getXlmSacId(): string {
  return process.env.NEXT_PUBLIC_STELLAR_XLM_SAC_ID || DEFAULT_XLM_SAC_ID;
}

export function getSorobanServer(): rpc.Server {
  return new rpc.Server(getRpcUrl());
}

export function getHorizonServer(): Horizon.Server {
  return new Horizon.Server(getHorizonUrl());
}

// ── Pure Byte / Hex Helpers (Browser-safe) ────────────────────────────────────

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "");
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Invalid hexadecimal byte string.",
      retryable: false,
    });
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

// ── Exact Stroop Conversion (Zero Floating-Point Drift) ───────────────────────

/**
 * Convert an XLM amount to stroops (1 XLM = 10^7 stroops) using exact decimal
 * string scaling. Rejects negative, NaN, infinite, or >7-decimal inputs.
 */
export function xlmToStroops(xlm: number | string): bigint {
  let normalized: string;

  if (typeof xlm === "number") {
    if (!Number.isFinite(xlm) || xlm < 0) {
      throw new AppError({
        code: "TX_FAILED",
        userMessage: "XLM amount must be a non-negative finite number.",
        retryable: false,
      });
    }
    normalized = xlm.toFixed(STROOP_DECIMALS);
  } else if (typeof xlm === "string") {
    normalized = xlm.trim();
    if (!normalized || normalized.startsWith("-")) {
      throw new AppError({
        code: "TX_FAILED",
        userMessage: "XLM amount must be a non-negative decimal value.",
        retryable: false,
      });
    }
  } else {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Invalid XLM amount.",
      retryable: false,
    });
  }

  if (!/^\d+(?:\.\d+)?$/.test(normalized)) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: `Invalid XLM amount: "${xlm}".`,
      retryable: false,
    });
  }

  const [wholePart, rawFrac = ""] = normalized.split(".");
  const trimmedFrac = rawFrac.replace(/0+$/, "");
  if (trimmedFrac.length > STROOP_DECIMALS) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "XLM supports at most 7 decimal places (stroops).",
      retryable: false,
    });
  }

  const paddedFrac = trimmedFrac.padEnd(STROOP_DECIMALS, "0");
  return BigInt(wholePart) * STROOPS_PER_XLM + BigInt(paddedFrac || "0");
}

/**
 * Convert stroops (bigint | string | number) to a numeric XLM value.
 * Rejects negative or non-integer/NaN inputs.
 */
export function stroopsToXlm(stroops: bigint | string | number): number {
  let value: bigint;

  if (typeof stroops === "bigint") {
    value = stroops;
  } else if (typeof stroops === "number") {
    if (!Number.isFinite(stroops) || !Number.isInteger(stroops)) {
      throw new AppError({
        code: "TX_FAILED",
        userMessage: "Stroops must be a finite integer.",
        retryable: false,
      });
    }
    value = BigInt(stroops);
  } else if (typeof stroops === "string") {
    const trimmed = stroops.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new AppError({
        code: "TX_FAILED",
        userMessage: `Invalid stroops value: "${stroops}".`,
        retryable: false,
      });
    }
    value = BigInt(trimmed);
  } else {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Invalid stroops value.",
      retryable: false,
    });
  }

  if (value < ZERO_BIGINT) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Stroops amount cannot be negative.",
      retryable: false,
    });
  }

  const whole = value / STROOPS_PER_XLM;
  const frac = value % STROOPS_PER_XLM;
  return Number(`${whole.toString()}.${frac.toString().padStart(STROOP_DECIMALS, "0")}`);
}

function formatStroopsAsStellarAmount(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_XLM;
  const frac = stroops % STROOPS_PER_XLM;
  return `${whole.toString()}.${frac.toString().padStart(STROOP_DECIMALS, "0")}`;
}

// ── Explorer URLs ─────────────────────────────────────────────────────────────

export function stellarTxUrl(txHash: string): string {
  const net = getStellarNetwork();
  return `https://stellar.expert/explorer/${net}/tx/${txHash}`;
}

export function stellarAccountUrl(addr: string): string {
  const net = getStellarNetwork();
  return `https://stellar.expert/explorer/${net}/account/${addr}`;
}

// ── Horizon Native Balance ────────────────────────────────────────────────────

interface HorizonBalanceEntry {
  asset_type: string;
  balance: string;
}

interface HorizonAccountPayload {
  balances?: HorizonBalanceEntry[];
}

/**
 * Fetch native XLM balance for a Stellar account via Horizon.
 * Returns `0` cleanly for unfunded (404) accounts.
 */
export async function fetchXlmBalance(address: string): Promise<number> {
  if (!StrKey.isValidEd25519PublicKey(address)) {
    throw new AppError({
      code: "QUERY_FAILED",
      userMessage: "Invalid Stellar account address.",
      retryable: false,
    });
  }

  try {
    const url = `${getHorizonUrl().replace(/\/$/, "")}/accounts/${encodeURIComponent(address)}`;
    const res = await fetch(url, { headers: { Accept: "application/json" } });

    if (res.status === 404) {
      return 0;
    }
    if (!res.ok) {
      throw new Error(`Horizon balance request failed (${res.status})`);
    }

    const data = (await res.json()) as HorizonAccountPayload;
    const native = data.balances?.find((b) => b.asset_type === "native");
    return native ? Number(native.balance) : 0;
  } catch (err) {
    throw parseStellarError(err, { action: "fetchXlmBalance", address });
  }
}

// ── On-Chain Vault Types (match contracts/questa_vault/src/types.rs) ──────────

export type OnChainCampaignStatus = "Active" | "Distributed" | "Cancelled";

export interface OnChainCampaign {
  id: number;
  creator: string;
  operator: string;
  title: string;
  category: string;
  token: string;
  reward_pool: bigint;
  max_participants: number;
  created_at: number;
  ends_at: number;
  status: OnChainCampaignStatus;
  payout_reasoning_hash: string | null;
}

export interface OnChainPayoutRecord {
  recipient: string;
  amount: bigint;
}

export interface OnChainGlobalStats {
  total_campaigns: number;
  total_winners_paid: number;
  total_rewards_distributed: bigint;
}

export interface CreateCampaignTxParams {
  creator: string;
  operator: string;
  title: string;
  category: string;
  token?: string;
  rewardPoolXlm: number | string;
  durationSecs: number;
  maxParticipants: number;
}

export interface PolledTxResult {
  status: "SUCCESS" | "FAILED";
  hash: string;
  ledger?: number;
  resultXdr?: string;
}

// ── Soroban Read-Only Simulation Helpers ──────────────────────────────────────

function parseStatus(raw: unknown): OnChainCampaignStatus {
  const tag = Array.isArray(raw) ? String(raw[0] ?? "") : String(raw ?? "");
  if (tag === "Distributed" || tag === "Cancelled") return tag;
  return "Active";
}

function parseOptionalHash(raw: unknown): string | null {
  if (raw == null) return null;
  if (raw instanceof Uint8Array) {
    return bytesToHex(raw);
  }
  if (typeof raw === "string" && raw.length > 0) {
    return raw.replace(/^0x/i, "").toLowerCase();
  }
  return null;
}

function normalizeCampaign(raw: Record<string, unknown>): OnChainCampaign {
  return {
    id: Number(raw.id ?? 0),
    creator: String(raw.creator ?? ""),
    operator: String(raw.operator ?? ""),
    title: String(raw.title ?? ""),
    category: String(raw.category ?? ""),
    token: String(raw.token ?? ""),
    reward_pool: BigInt((raw.reward_pool as bigint | number | string) ?? 0),
    max_participants: Number(raw.max_participants ?? 0),
    created_at: Number(raw.created_at ?? 0),
    ends_at: Number(raw.ends_at ?? 0),
    status: parseStatus(raw.status),
    payout_reasoning_hash: parseOptionalHash(raw.payout_reasoning_hash),
  };
}

async function simulateReadOnly<T>(
  method: string,
  args: xdr.ScVal[] = [],
): Promise<T> {
  const server = getSorobanServer();
  const contract = new Contract(getVaultContractId());
  const sourceAccount = new Account(READ_ONLY_SOURCE_ACCOUNT, "0");

  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: getNetworkPassphrase(),
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw parseStellarError(new Error(sim.error), { method });
  }
  if (!sim.result?.retval) {
    throw new AppError({
      code: "QUERY_FAILED",
      userMessage: `Soroban read query "${method}" returned no value.`,
      retryable: true,
    });
  }

  return scValToNative(sim.result.retval) as T;
}

export async function queryVaultCampaign(
  id: number,
): Promise<OnChainCampaign | null> {
  try {
    const raw = await simulateReadOnly<Record<string, unknown>>(
      "get_campaign",
      [nativeToScVal(BigInt(id), { type: "u64" })],
    );
    return normalizeCampaign(raw);
  } catch (err) {
    const parsed = parseStellarError(err, { action: "queryVaultCampaign", id });
    if (parsed.context?.vaultErrorCode === 5) {
      return null;
    }
    throw parsed;
  }
}

export async function queryVaultCampaigns(
  limit = 50,
  startAfter = 0,
): Promise<OnChainCampaign[]> {
  try {
    const rawList = await simulateReadOnly<Record<string, unknown>[]>(
      "list_campaigns",
      [
        nativeToScVal(BigInt(startAfter), { type: "u64" }),
        nativeToScVal(limit, { type: "u32" }),
      ],
    );
    if (!Array.isArray(rawList)) return [];
    return rawList.map(normalizeCampaign);
  } catch (err) {
    throw parseStellarError(err, {
      action: "queryVaultCampaigns",
      limit,
      startAfter,
    });
  }
}

export async function queryVaultPayouts(
  id: number,
): Promise<OnChainPayoutRecord[]> {
  try {
    const rawList = await simulateReadOnly<Record<string, unknown>[]>(
      "get_payouts",
      [nativeToScVal(BigInt(id), { type: "u64" })],
    );
    if (!Array.isArray(rawList)) return [];
    return rawList.map((row) => ({
      recipient: String(row.recipient ?? ""),
      amount: BigInt((row.amount as bigint | number | string) ?? 0),
    }));
  } catch (err) {
    throw parseStellarError(err, { action: "queryVaultPayouts", id });
  }
}

export async function queryVaultStats(): Promise<OnChainGlobalStats> {
  try {
    const raw = await simulateReadOnly<Record<string, unknown>>("get_stats");
    return {
      total_campaigns: Number(raw.total_campaigns ?? 0),
      total_winners_paid: Number(raw.total_winners_paid ?? 0),
      total_rewards_distributed: BigInt(
        (raw.total_rewards_distributed as bigint | number | string) ?? 0,
      ),
    };
  } catch (err) {
    throw parseStellarError(err, { action: "queryVaultStats" });
  }
}

// ── Unsigned Transaction Builders ─────────────────────────────────────────────

/**
 * Simulate and assemble an unsigned `create_campaign` Soroban transaction.
 * Returns the assembled XDR and its `0x`-prefixed 32-byte transaction hash
 * ready for Privy `signRawHash`.
 */
export async function buildCreateCampaignTx(
  params: CreateCampaignTxParams,
): Promise<{ xdr: string; txHashHex: string }> {
  if (!StrKey.isValidEd25519PublicKey(params.creator)) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Invalid creator Stellar address.",
      retryable: false,
    });
  }
  if (!StrKey.isValidEd25519PublicKey(params.operator)) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Invalid operator Stellar address.",
      retryable: false,
    });
  }

  const rewardPoolStroops = xlmToStroops(params.rewardPoolXlm);
  if (rewardPoolStroops <= ZERO_BIGINT) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Reward pool must be greater than zero.",
      retryable: false,
    });
  }

  try {
    const server = getSorobanServer();
    const account = await server.getAccount(params.creator);
    const contract = new Contract(getVaultContractId());
    const tokenId = params.token || getXlmSacId();

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: getNetworkPassphrase(),
    })
      .addOperation(
        contract.call(
          "create_campaign",
          Address.fromString(params.creator).toScVal(),
          Address.fromString(params.operator).toScVal(),
          nativeToScVal(params.title, { type: "string" }),
          nativeToScVal(params.category, { type: "string" }),
          Address.fromString(tokenId).toScVal(),
          nativeToScVal(rewardPoolStroops, { type: "i128" }),
          nativeToScVal(BigInt(params.durationSecs), { type: "u64" }),
          nativeToScVal(params.maxParticipants, { type: "u32" }),
        ),
      )
      .setTimeout(300)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(sim.error);
    }

    const assembled = rpc.assembleTransaction(tx, sim).build();
    const txHashHex = `0x${bytesToHex(assembled.hash())}`;
    return { xdr: assembled.toXDR(), txHashHex };
  } catch (err) {
    throw parseStellarError(err, { action: "buildCreateCampaignTx" });
  }
}

/**
 * Build an unsigned classic native XLM `Operation.payment` transaction using
 * Horizon account sequence.
 */
export async function buildSendXlmTx(params: {
  from: string;
  to: string;
  amountXlm: string;
  memo?: string;
}): Promise<{ xdr: string; txHashHex: string }> {
  if (!StrKey.isValidEd25519PublicKey(params.from)) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Invalid sender Stellar address.",
      retryable: false,
    });
  }
  if (!StrKey.isValidEd25519PublicKey(params.to)) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Invalid recipient Stellar address.",
      retryable: false,
    });
  }

  const stroops = xlmToStroops(params.amountXlm);
  if (stroops <= ZERO_BIGINT) {
    throw new AppError({
      code: "TX_FAILED",
      userMessage: "Transfer amount must be greater than zero.",
      retryable: false,
    });
  }

  try {
    const horizon = getHorizonServer();
    const account = await horizon.loadAccount(params.from);

    const builder = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: getNetworkPassphrase(),
    }).addOperation(
      Operation.payment({
        destination: params.to,
        asset: Asset.native(),
        amount: formatStroopsAsStellarAmount(stroops),
      }),
    );

    if (params.memo && params.memo.trim().length > 0) {
      builder.addMemo(Memo.text(params.memo.trim().slice(0, 28)));
    }

    const tx = builder.setTimeout(300).build();
    const txHashHex = `0x${bytesToHex(tx.hash())}`;
    return { xdr: tx.toXDR(), txHashHex };
  } catch (err) {
    throw parseStellarError(err, { action: "buildSendXlmTx" });
  }
}

// ── Transaction Confirmation Polling ──────────────────────────────────────────

/**
 * Poll Soroban RPC `getTransaction` (falling back to Horizon `/transactions/{hash}`)
 * until the transaction reaches SUCCESS or FAILED, or times out.
 */
export async function pollStellarTx(
  txHash: string,
  opts?: { timeoutMs?: number; intervalMs?: number },
): Promise<PolledTxResult> {
  const timeoutMs = opts?.timeoutMs ?? 30_000;
  const intervalMs = opts?.intervalMs ?? 1_500;
  const deadline = Date.now() + timeoutMs;
  const server = getSorobanServer();
  const horizonBase = getHorizonUrl().replace(/\/$/, "");

  while (Date.now() < deadline) {
    try {
      const rpcRes = await server.getTransaction(txHash);
      if (rpcRes.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return {
          status: "SUCCESS",
          hash: txHash,
          ledger: rpcRes.ledger,
          resultXdr: rpcRes.resultXdr?.toXDR("base64"),
        };
      }
      if (rpcRes.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new AppError({
          code: "TX_FAILED",
          userMessage: "Stellar transaction failed on-chain.",
          retryable: false,
          context: { txHash, ledger: rpcRes.ledger },
        });
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      // Fall through to Horizon check on transient RPC error
    }

    try {
      const hRes = await fetch(
        `${horizonBase}/transactions/${encodeURIComponent(txHash)}`,
        { headers: { Accept: "application/json" } },
      );
      if (hRes.ok) {
        const data = (await hRes.json()) as {
          successful?: boolean;
          ledger?: number;
          result_xdr?: string;
        };
        if (data.successful === true) {
          return {
            status: "SUCCESS",
            hash: txHash,
            ledger: data.ledger,
            resultXdr: data.result_xdr,
          };
        }
        if (data.successful === false) {
          throw new AppError({
            code: "TX_FAILED",
            userMessage: "Stellar transaction failed on-chain.",
            retryable: false,
            context: { txHash, ledger: data.ledger },
          });
        }
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new AppError({
    code: "TX_TIMEOUT",
    userMessage:
      "Transaction confirmation timed out. Check Stellar Expert before retrying.",
    retryable: false,
    context: { txHash, explorerUrl: stellarTxUrl(txHash) },
  });
}
