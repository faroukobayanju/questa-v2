/**
 * QUESTA v2 — Pure BigInt Stroop Payout Allocator
 *
 * Computes exact, zero-float-drift stroop payouts across all 3 campaign payout
 * modes (`equal_verified`, `ranked_tiers`, `lucky_draw`).
 *
 * Guarantees:
 * - sum(amountStroops) <= poolStroops (floor division, never overflows pool)
 * - Every recipient is unique and has amountStroops > 0
 * - Remainder stroops (if any) are automatically refunded to the campaign
 *   creator by the Soroban `questa_vault` contract.
 */
import crypto from "crypto";
import type { PayoutMode, PrizeTier } from "../supabase";

const ZERO = BigInt(0);
const BPS_DENOM = BigInt(10_000);

export interface ApprovedEntry {
  wallet: string;
  score?: number | null;
  override_rank?: number | null;
  submitted_at?: string | null;
}

export interface PayoutAllocation {
  recipient: string;
  amountStroops: bigint;
}

export interface ComputePayoutParams {
  poolStroops: bigint;
  payoutMode: PayoutMode;
  approved: ApprovedEntry[];
  prizeTiers?: PrizeTier[] | null;
  numWinners?: number | null;
  seedHex?: string;
}

/** Deduplicate approved entries by wallet address (first occurrence wins). */
function dedupeByWallet(entries: ApprovedEntry[]): ApprovedEntry[] {
  const seen = new Set<string>();
  const out: ApprovedEntry[] = [];
  for (const entry of entries) {
    const key = entry.wallet.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...entry, wallet: key });
  }
  return out;
}

/**
 * Deterministic Fisher-Yates shuffle seeded via SHA-256 of `seedHex`.
 * Reproducible and auditable from the on-chain campaign parameters + seed.
 */
function deterministicShuffle<T>(items: T[], seedHex: string): T[] {
  const arr = [...items];
  const baseHash = crypto
    .createHash("sha256")
    .update(seedHex, "utf8")
    .digest("hex");

  let round = 0;
  for (let i = arr.length - 1; i > 0; i--) {
    const digest = crypto
      .createHash("sha256")
      .update(`${baseHash}:${round}`, "utf8")
      .digest();
    round += 1;

    const randUint32 = digest.readUInt32BE(0);
    const j = randUint32 % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }

  return arr;
}

/**
 * Sort approved entries for `ranked_tiers`:
 * 1. Explicit `override_rank` ascending (1st before 2nd before 3rd)
 * 2. AI `score` descending
 * 3. `submitted_at` ascending (earlier submission wins ties)
 * 4. `wallet` ascending (final deterministic tie-breaker)
 */
function rankApprovedEntries(entries: ApprovedEntry[]): ApprovedEntry[] {
  return [...entries].sort((a, b) => {
    const aHasRank = a.override_rank != null && Number.isFinite(a.override_rank);
    const bHasRank = b.override_rank != null && Number.isFinite(b.override_rank);

    if (aHasRank && bHasRank) {
      if (a.override_rank! !== b.override_rank!) {
        return a.override_rank! - b.override_rank!;
      }
    } else if (aHasRank) {
      return -1;
    } else if (bHasRank) {
      return 1;
    }

    const aScore = a.score ?? 0;
    const bScore = b.score ?? 0;
    if (aScore !== bScore) {
      return bScore - aScore;
    }

    if (a.submitted_at && b.submitted_at && a.submitted_at !== b.submitted_at) {
      return a.submitted_at.localeCompare(b.submitted_at);
    }

    return a.wallet.localeCompare(b.wallet);
  });
}

export function computePayoutAllocations(
  params: ComputePayoutParams,
): PayoutAllocation[] {
  const { poolStroops, payoutMode } = params;
  if (poolStroops <= ZERO) return [];

  const unique = dedupeByWallet(params.approved);
  if (unique.length === 0) return [];

  if (payoutMode === "equal_verified") {
    const share = poolStroops / BigInt(unique.length);
    if (share <= ZERO) return [];
    return unique.map((entry) => ({
      recipient: entry.wallet,
      amountStroops: share,
    }));
  }

  if (payoutMode === "ranked_tiers") {
    const ranked = rankApprovedEntries(unique);
    const tiers =
      params.prizeTiers && params.prizeTiers.length > 0
        ? [...params.prizeTiers].sort((a, b) => a.rank - b.rank)
        : [{ rank: 1, label: "1st", pct: 100 }];

    const allocations: PayoutAllocation[] = [];
    let allocated = ZERO;
    const count = Math.min(ranked.length, tiers.length);

    for (let i = 0; i < count; i++) {
      const pct = tiers[i].pct;
      if (!Number.isFinite(pct) || pct <= 0) continue;

      const bps = BigInt(Math.round(pct * 100));
      let amount = (poolStroops * bps) / BPS_DENOM;

      // Hard cap so sum can never exceed poolStroops even if tiers sum > 100%
      const remaining = poolStroops - allocated;
      if (amount > remaining) {
        amount = remaining;
      }

      if (amount <= ZERO) continue;

      allocated += amount;
      allocations.push({
        recipient: ranked[i].wallet,
        amountStroops: amount,
      });
    }

    return allocations;
  }

  // payoutMode === "lucky_draw"
  const requestedWinners =
    params.numWinners != null && params.numWinners > 0
      ? Math.floor(params.numWinners)
      : unique.length;
  const winnerCount = Math.min(requestedWinners, unique.length);
  if (winnerCount <= 0) return [];

  const seed = params.seedHex ?? "questa-lucky-draw-seed";
  const shuffled = deterministicShuffle(unique, seed);
  const winners = shuffled.slice(0, winnerCount);
  const share = poolStroops / BigInt(winners.length);
  if (share <= ZERO) return [];

  return winners.map((entry) => ({
    recipient: entry.wallet,
    amountStroops: share,
  }));
}
