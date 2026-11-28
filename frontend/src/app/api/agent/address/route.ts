/**
 * GET /api/agent/address — returns the Stellar Soroban operator wallet address (G...).
 *
 * The campaign-create flow sets this as the on-chain `operator` so the Verifier
 * agent can autonomously execute `distribute_payouts`. Returns `{ address: null }`
 * when `STELLAR_OPERATOR_SECRET` is not configured.
 */
import { NextResponse } from "next/server";
import { getOperatorAddress } from "@/lib/agent/wallet";

export const runtime = "nodejs";

export async function GET() {
  try {
    return NextResponse.json({ address: getOperatorAddress() });
  } catch {
    return NextResponse.json({ address: null });
  }
}
