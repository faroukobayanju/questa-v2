/**
 * QUESTA v2 — Stellar Testnet Demo Seeder (`scripts/seed-demo.ts`)
 *
 * Generates (or loads cached) real Friendbot-funded Stellar Testnet keypairs
 * for `creator`, `alice`, `bob`, `carol`, `spammer`, and `sybil`, then creates
 * 3 live demo campaigns on Soroban Testnet (`questa_vault`) + Supabase v2:
 *
 *   1. Hackathon    — "Web3Nova x Stellar Soroban Buildathon"
 *                     Ranked tiers (50% / 30% / 20%), 100 XLM pool, rubric,
 *                     3 legit GitHub repo entries + 1 spam entry.
 *   2. IRL Task     — "Stellar Lagos Meetup Booth Check-In"
 *                     auto_distribute=true, Equal Split, 30 XLM pool,
 *                     check-in code `STELLAR26`, 2 legit check-ins +
 *                     1 invalid code + 1 duplicate photo hash.
 *   3. Social Quest — "QUESTA v2 Launch Buzz on Stellar"
 *                     auto_distribute=true, Equal Split, 50 XLM pool,
 *                     3 legit posts + 1 low-effort spam + 1 duplicate-text sybil.
 *
 * Usage (from `frontend/`):
 *   npm run seed:demo
 *   npm run seed:demo -- --skip-chain   # Supabase-only re-seed (IDs 1, 2, 3)
 *
 * Security:
 *   - Cached demo keypairs are stored in `frontend/.demo-wallets.json` (gitignored).
 *   - Uses SUPABASE_SERVICE_ROLE_KEY for RLS-protected writes (including
 *     `campaign_secrets` for the Live Event QR Studio).
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import { createClient } from "@supabase/supabase-js";
import { hashCheckinCode } from "../src/lib/agent/proof-fetchers";
import {
  DEFAULT_VAULT_CONTRACT_ID,
  getHorizonUrl,
  getNetworkPassphrase,
  getSorobanServer,
  getVaultContractId,
  getXlmSacId,
  queryVaultStats,
  stellarTxUrl,
  xlmToStroops,
} from "../src/lib/stellar";
import type {
  CampaignCategory,
  PayoutMode,
  PrizeTier,
  QuestType,
  RubricItem,
} from "../src/lib/supabase";

// ── Load .env.local ───────────────────────────────────────────────────────────

function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvFile(path.join(__dirname, "../.env.local"));
loadEnvFile(path.join(__dirname, "../.env"));

// ── Config & Constants ────────────────────────────────────────────────────────

const SKIP_CHAIN = process.argv.includes("--skip-chain");
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
const WALLETS_CACHE_PATH = path.join(__dirname, "../.demo-wallets.json");
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const DEFAULT_OPERATOR_PUBLIC =
  "GBAESPE6OV6TKDBENLTQU3BIICKA2O4QIM4R3XI5MNGU7ICASQFKIIX5";
const IRL_CHECKIN_CODE = "STELLAR26";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error(
    "❌  NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required in frontend/.env.local.",
  );
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ── Demo Wallet Management ────────────────────────────────────────────────────

type WalletRole = "creator" | "alice" | "bob" | "carol" | "spammer" | "sybil";

interface CachedWallet {
  publicKey: string;
  secret: string;
}

type WalletCache = Record<WalletRole, CachedWallet>;

const WALLET_ROLES: WalletRole[] = [
  "creator",
  "alice",
  "bob",
  "carol",
  "spammer",
  "sybil",
];

function loadOrCreateDemoWallets(): Record<WalletRole, Keypair> {
  if (fs.existsSync(WALLETS_CACHE_PATH)) {
    const raw = JSON.parse(fs.readFileSync(WALLETS_CACHE_PATH, "utf8")) as Partial<WalletCache>;
    const allValid = WALLET_ROLES.every(
      (role) => typeof raw[role]?.secret === "string" && raw[role]!.secret.startsWith("S"),
    );
    if (allValid) {
      console.log(`🔑  Loaded cached Testnet keypairs from ${path.basename(WALLETS_CACHE_PATH)}`);
      return Object.fromEntries(
        WALLET_ROLES.map((role) => [role, Keypair.fromSecret(raw[role]!.secret)]),
      ) as Record<WalletRole, Keypair>;
    }
  }

  const generated = Object.fromEntries(
    WALLET_ROLES.map((role) => [role, Keypair.random()]),
  ) as Record<WalletRole, Keypair>;

  const serialized = Object.fromEntries(
    WALLET_ROLES.map((role) => [
      role,
      {
        publicKey: generated[role].publicKey(),
        secret: generated[role].secret(),
      },
    ]),
  ) as WalletCache;

  fs.writeFileSync(WALLETS_CACHE_PATH, `${JSON.stringify(serialized, null, 2)}\n`, {
    mode: 0o600,
  });
  console.log(`🔑  Generated & cached 6 Stellar Testnet keypairs in ${path.basename(WALLETS_CACHE_PATH)}`);
  return generated;
}

async function ensureFriendbotFunded(label: string, publicKey: string): Promise<void> {
  const horizonBase = getHorizonUrl().replace(/\/$/, "");
  const checkRes = await fetch(`${horizonBase}/accounts/${encodeURIComponent(publicKey)}`, {
    headers: { Accept: "application/json" },
  });
  if (checkRes.ok) {
    console.log(`  ✓ ${label.padEnd(8)} ${publicKey.slice(0, 10)}… already funded`);
    return;
  }

  const fbRes = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
  if (!fbRes.ok) {
    const body = await fbRes.text().catch(() => "");
    throw new Error(`Friendbot failed for ${label} (${publicKey}): ${fbRes.status} ${body}`);
  }
  console.log(`  💧 ${label.padEnd(8)} ${publicKey.slice(0, 10)}… funded via Friendbot (10,000 XLM)`);
}

function resolveOperatorPublicKey(): string {
  const secret = process.env.STELLAR_OPERATOR_SECRET?.trim();
  if (secret) {
    return Keypair.fromSecret(secret).publicKey();
  }
  return DEFAULT_OPERATOR_PUBLIC;
}

// ── On-Chain Soroban Campaign Creation ────────────────────────────────────────

interface CreateOnChainParams {
  creator: Keypair;
  operator: string;
  title: string;
  category: CampaignCategory;
  rewardPoolXlm: number;
  durationSecs: number;
  maxParticipants: number;
}

async function createCampaignOnChain(
  params: CreateOnChainParams,
): Promise<{ campaignId: number; txHash: string }> {
  const server = getSorobanServer();
  const creatorPublic = params.creator.publicKey();
  const account = await server.getAccount(creatorPublic);
  const contract = new Contract(getVaultContractId());
  const rewardPoolStroops = xlmToStroops(params.rewardPoolXlm);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: getNetworkPassphrase(),
  })
    .addOperation(
      contract.call(
        "create_campaign",
        Address.fromString(creatorPublic).toScVal(),
        Address.fromString(params.operator).toScVal(),
        nativeToScVal(params.title, { type: "string" }),
        nativeToScVal(params.category, { type: "string" }),
        Address.fromString(getXlmSacId()).toScVal(),
        nativeToScVal(rewardPoolStroops, { type: "i128" }),
        nativeToScVal(BigInt(params.durationSecs), { type: "u64" }),
        nativeToScVal(params.maxParticipants, { type: "u32" }),
      ),
    )
    .setTimeout(300)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Soroban simulation failed for "${params.title}": ${sim.error}`);
  }

  const assembled = rpc.assembleTransaction(tx, sim).build();
  assembled.sign(params.creator);

  const sendRes = await server.sendTransaction(assembled);
  if (sendRes.status === "ERROR") {
    throw new Error(
      `Soroban sendTransaction ERROR for "${params.title}": ${
        sendRes.errorResult?.toXDR("base64") ?? "unknown"
      }`,
    );
  }

  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const txRes = await server.getTransaction(sendRes.hash);
    if (txRes.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      let campaignId: number | null = null;
      if (txRes.returnValue) {
        const decoded = scValToNative(txRes.returnValue) as bigint | number;
        campaignId = Number(decoded);
      }
      if (!campaignId || Number.isNaN(campaignId)) {
        const stats = await queryVaultStats();
        campaignId = stats.total_campaigns;
      }
      return { campaignId, txHash: sendRes.hash };
    }
    if (txRes.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Soroban tx failed on-chain for "${params.title}" (${sendRes.hash})`);
    }
    await new Promise((r) => setTimeout(r, 1_500));
  }

  throw new Error(`Timed out confirming "${params.title}" (${sendRes.hash})`);
}

// ── Seed Blueprints ───────────────────────────────────────────────────────────

interface CampaignBlueprint {
  key: "hackathon" | "irl" | "social";
  fallbackId: number;
  org_name: string;
  category: CampaignCategory;
  title: string;
  description: string;
  quest_type: QuestType;
  rewardPoolXlm: number;
  durationSecs: number;
  maxParticipants: number;
  payout_mode: PayoutMode;
  prize_tiers: PrizeTier[] | null;
  rubric: RubricItem[] | null;
  required_hashtags: string | null;
  tag_accounts: string | null;
  checkin_code_plain: string | null;
  irl_location: string | null;
  require_photo: boolean;
  knowledge_base: string;
  auto_verify: boolean;
  auto_distribute: boolean;
  quality_threshold: number;
}

const CAMPAIGN_BLUEPRINTS: CampaignBlueprint[] = [
  {
    key: "hackathon",
    fallbackId: 1,
    org_name: "Web3Nova x Stellar",
    category: "hackathon",
    title: "Web3Nova x Stellar Soroban Buildathon",
    description:
      "Build a production-ready Soroban smart contract and gasless UX prototype on Stellar Testnet. Submit your public GitHub repository, live demo link, and architecture pitch.",
    quest_type: "post_original",
    rewardPoolXlm: 100,
    durationSecs: 14 * 24 * 3600,
    maxParticipants: 100,
    payout_mode: "ranked_tiers",
    prize_tiers: [
      { rank: 1, label: "1st Place", pct: 50 },
      { rank: 2, label: "2nd Place", pct: 30 },
      { rank: 3, label: "3rd Place", pct: 20 },
    ],
    rubric: [
      {
        name: "Soroban Contract Quality",
        weight: 35,
        description: "Clean Rust contract structure, auth checks, and passing unit tests.",
      },
      {
        name: "Gasless UX & Onboarding",
        weight: 25,
        description: "Seamless embedded wallet or fee-sponsored Stellar experience.",
      },
      {
        name: "Real-World Utility",
        weight: 25,
        description: "Clear Stellar payments, DeFi, or community utility.",
      },
      {
        name: "Documentation & Demo",
        weight: 15,
        description: "Clear README, architecture notes, and working Testnet deployment.",
      },
    ],
    required_hashtags: null,
    tag_accounts: null,
    checkin_code_plain: null,
    irl_location: null,
    require_photo: false,
    knowledge_base:
      "Web3Nova x Stellar Soroban Buildathon: 100 XLM prize pool split 50%/30%/20% across top 3 builders. Requires public GitHub repo with Soroban contract and README.",
    auto_verify: true,
    auto_distribute: false,
    quality_threshold: 65,
  },
  {
    key: "irl",
    fallbackId: 2,
    org_name: "Stellar Lagos Community",
    category: "irl",
    title: "Stellar Lagos Meetup Booth Check-In",
    description:
      "Scan the QR code at the Stellar x Web3Nova Lagos meetup booth, enter the live check-in code, and snap a quick photo at the booth to claim your instant XLM reward.",
    quest_type: "post_original",
    rewardPoolXlm: 30,
    durationSecs: 7 * 24 * 3600,
    maxParticipants: 150,
    payout_mode: "equal_verified",
    prize_tiers: null,
    rubric: null,
    required_hashtags: null,
    tag_accounts: null,
    checkin_code_plain: IRL_CHECKIN_CODE,
    irl_location: "Web3Nova Hub, Victoria Island, Lagos",
    require_photo: true,
    knowledge_base:
      "Stellar Lagos Meetup Booth Check-In: 30 XLM equal split across verified attendees. Scan the live booth QR code (code: STELLAR26) and upload an original booth photo.",
    auto_verify: true,
    auto_distribute: true,
    quality_threshold: 55,
  },
  {
    key: "social",
    fallbackId: 3,
    org_name: "QUESTA Protocol",
    category: "social",
    title: "QUESTA v2 Launch Buzz on Stellar",
    description:
      "Share an original post on X about QUESTA v2 launching on Stellar with Privy gasless wallets and AI-verified Soroban payouts. Include #Stellar #Soroban #QUESTA.",
    quest_type: "post_original",
    rewardPoolXlm: 50,
    durationSecs: 7 * 24 * 3600,
    maxParticipants: 200,
    payout_mode: "equal_verified",
    prize_tiers: null,
    rubric: null,
    required_hashtags: "Stellar,Soroban,QUESTA",
    tag_accounts: "@StellarOrg",
    checkin_code_plain: null,
    irl_location: null,
    require_photo: false,
    knowledge_base:
      "QUESTA v2 Launch Buzz on Stellar: 50 XLM equal split across verified posts. Must mention QUESTA v2 on Stellar with #Stellar #Soroban #QUESTA. Spam and duplicate posts are automatically rejected.",
    auto_verify: true,
    auto_distribute: true,
    quality_threshold: 55,
  },
];

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

// ── Main Seeder ───────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("\n🌟  QUESTA v2 — Stellar Testnet Demo Seeder\n");
  console.log(`    Contract: ${getVaultContractId() || DEFAULT_VAULT_CONTRACT_ID}`);
  console.log(`    Supabase: ${SUPABASE_URL}`);
  console.log(`    Mode:     ${SKIP_CHAIN ? "Supabase-only (--skip-chain)" : "Soroban Testnet + Supabase"}`);
  console.log();

  const wallets = loadOrCreateDemoWallets();
  const operatorPublic = resolveOperatorPublicKey();
  console.log(`🤖  Operator: ${operatorPublic}`);

  if (!SKIP_CHAIN) {
    console.log("\n💧  Ensuring Testnet accounts are funded via Friendbot...");
    for (const role of WALLET_ROLES) {
      await ensureFriendbotFunded(role, wallets[role].publicKey());
    }
  }

  // ── 1. Seed Profiles ────────────────────────────────────────────────────────
  console.log("\n👤  Seeding demo profiles...");
  interface ProfileSeed {
    wallet_address: string;
    display_name: string;
    email: string;
    twitter: string | null;
  }

  const demoProfiles: ProfileSeed[] = [
    {
      wallet_address: wallets.creator.publicKey(),
      display_name: "Web3Nova Host",
      email: "host@web3nova.demo",
      twitter: "web3nova_stellar",
    },
    {
      wallet_address: wallets.alice.publicKey(),
      display_name: "Alice (Soroban Builder)",
      email: "alice@questa.demo",
      twitter: "alice_stellar",
    },
    {
      wallet_address: wallets.bob.publicKey(),
      display_name: "Bob (Stellar Dev)",
      email: "bob@questa.demo",
      twitter: "bob_soroban",
    },
    {
      wallet_address: wallets.carol.publicKey(),
      display_name: "Carol (DeFi Designer)",
      email: "carol@questa.demo",
      twitter: "carol_xlm",
    },
    {
      wallet_address: wallets.spammer.publicKey(),
      display_name: "QuickClaim99",
      email: "spam@questa.demo",
      twitter: "spammer99_bot",
    },
    {
      wallet_address: wallets.sybil.publicKey(),
      display_name: "Alice Clone",
      email: "sybil@questa.demo",
      twitter: null,
    },
  ];

  for (const profile of demoProfiles) {
    const { error } = await supabase
      .from("profiles")
      .upsert(profile, { onConflict: "wallet_address" });
    if (error) {
      console.error(`  ❌  profile ${profile.display_name}: ${error.message}`);
    } else {
      console.log(`  ✅  ${profile.display_name} (${profile.wallet_address.slice(0, 10)}…)`);
    }
  }

  // ── 2. Create Campaigns on Soroban Testnet + Supabase ───────────────────────
  console.log("\n🚀  Creating 3 live demo campaigns...");
  const createdIds: Record<CampaignBlueprint["key"], number> = {
    hackathon: 1,
    irl: 2,
    social: 3,
  };

  for (const bp of CAMPAIGN_BLUEPRINTS) {
    let campaignId = bp.fallbackId;
    let createTxHash: string | null = null;

    if (!SKIP_CHAIN) {
      const res = await createCampaignOnChain({
        creator: wallets.creator,
        operator: operatorPublic,
        title: bp.title,
        category: bp.category,
        rewardPoolXlm: bp.rewardPoolXlm,
        durationSecs: bp.durationSecs,
        maxParticipants: bp.maxParticipants,
      });
      campaignId = res.campaignId;
      createTxHash = res.txHash;
      console.log(
        `  ⛓️  On-chain #${campaignId} "${bp.title}" (${bp.rewardPoolXlm} XLM) → ${stellarTxUrl(res.txHash)}`,
      );
    }

    createdIds[bp.key] = campaignId;

    const checkinCodeHash = bp.checkin_code_plain
      ? hashCheckinCode(bp.checkin_code_plain)
      : null;

    const { error: campErr } = await supabase.from("campaigns").upsert(
      {
        campaign_id: campaignId,
        creator_wallet: wallets.creator.publicKey(),
        org_name: bp.org_name,
        category: bp.category,
        title: bp.title,
        description: bp.description,
        quest_type: bp.quest_type,
        entry_criteria: "none",
        min_xlm: null,
        required_hashtags: bp.required_hashtags,
        tag_accounts: bp.tag_accounts,
        target_tweet_url: null,
        follow_handle: null,
        rubric: bp.rubric,
        payout_mode: bp.payout_mode,
        prize_tiers: bp.prize_tiers,
        num_winners: bp.prize_tiers ? bp.prize_tiers.length : null,
        checkin_code_hash: checkinCodeHash,
        irl_location: bp.irl_location,
        require_photo: bp.require_photo,
        knowledge_base: bp.knowledge_base,
        create_tx_hash: createTxHash,
      },
      { onConflict: "campaign_id" },
    );

    if (campErr) {
      console.error(`  ❌  campaigns #${campaignId}: ${campErr.message}`);
    } else {
      console.log(`  ✅  Supabase campaigns #${campaignId} (${bp.category} · ${bp.payout_mode})`);
    }

    if (bp.checkin_code_plain) {
      const { error: secErr } = await supabase.from("campaign_secrets").upsert(
        {
          campaign_id: campaignId,
          checkin_code_plain: bp.checkin_code_plain,
        },
        { onConflict: "campaign_id" },
      );
      if (secErr) {
        console.error(`  ❌  campaign_secrets #${campaignId}: ${secErr.message}`);
      } else {
        console.log(`  🔐  campaign_secrets #${campaignId} saved (code: ${bp.checkin_code_plain})`);
      }
    }

    const { error: cfgErr } = await supabase.from("agent_config").upsert(
      {
        campaign_id: campaignId,
        auto_verify: bp.auto_verify,
        auto_distribute: bp.auto_distribute,
        quality_threshold: bp.quality_threshold,
      },
      { onConflict: "campaign_id" },
    );
    if (cfgErr) {
      console.error(`  ❌  agent_config #${campaignId}: ${cfgErr.message}`);
    }
  }

  // ── 3. Seed Submissions Across All 3 Campaigns ──────────────────────────────
  console.log("\n📨  Seeding submissions (legit + spam + sybil + duplicate photo)...");

  const alicePhotoHash = sha256Hex("stellar-lagos-meetup-booth-alice-original-photo-2026");
  const bobPhotoHash = sha256Hex("stellar-lagos-meetup-booth-bob-original-photo-2026");
  const spamPhotoHash = sha256Hex("stellar-lagos-meetup-booth-spam-photo-2026");

  const socialLegitAliceText =
    "Just tried QUESTA v2 on #Stellar! Gasless Privy embedded wallet, Soroban vault escrow, and instant XLM payouts after AI verification. #Soroban #QUESTA @StellarOrg";

  interface SubmissionSeed {
    campaign_id: number;
    wallet_address: string;
    proof_type: CampaignCategory;
    post_url?: string | null;
    post_text?: string | null;
    repo_url?: string | null;
    demo_url?: string | null;
    pitch_text?: string | null;
    photo_url?: string | null;
    photo_hash?: string | null;
    checkin_verified: boolean;
    verified: boolean;
    submitted_at: string;
  }

  const submissions: SubmissionSeed[] = [
    // ── Campaign 1: Hackathon (3 legit GitHub repos + 1 spam entry) ───────────
    {
      campaign_id: createdIds.hackathon,
      wallet_address: wallets.alice.publicKey(),
      proof_type: "hackathon",
      repo_url: "https://github.com/stellar/soroban-examples",
      demo_url: "https://soroban-examples.stellar.org",
      pitch_text:
        "Built a Soroban multi-recipient escrow vault with 0% platform fee, deterministic BigInt stroop payouts, and SHA-256 reasoning hashes anchored on-chain. Includes 14 passing Rust contract tests and fee-sponsored Privy onboarding.",
      checkin_verified: false,
      verified: false,
      submitted_at: new Date(Date.now() - 40 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.hackathon,
      wallet_address: wallets.bob.publicKey(),
      proof_type: "hackathon",
      repo_url: "https://github.com/stellar/js-stellar-sdk",
      demo_url: "https://stellar.expert/explorer/testnet",
      pitch_text:
        "Implemented a fee-bump relayer service for Stellar Testnet with strict allowlist validation, rate limiting, and one-click Friendbot activation so hackathon attendees never touch gas or seed phrases.",
      checkin_verified: false,
      verified: false,
      submitted_at: new Date(Date.now() - 32 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.hackathon,
      wallet_address: wallets.carol.publicKey(),
      proof_type: "hackathon",
      repo_url: "https://github.com/stellar/stellar-docs",
      demo_url: "https://developers.stellar.org",
      pitch_text:
        "Designed an IRL event QR check-in studio paired with Soroban equal-split payouts and duplicate photo SHA-256 sybil protection for Stellar community meetups across Africa.",
      checkin_verified: false,
      verified: false,
      submitted_at: new Date(Date.now() - 25 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.hackathon,
      wallet_address: wallets.spammer.publicKey(),
      proof_type: "hackathon",
      repo_url: "https://github.com/spammer99/empty-test",
      demo_url: null,
      pitch_text: "plz send XLM prize thx",
      checkin_verified: false,
      verified: false,
      submitted_at: new Date(Date.now() - 15 * 60_000).toISOString(),
    },

    // ── Campaign 2: IRL Task (2 legit + 1 invalid code + 1 duplicate photo) ───
    {
      campaign_id: createdIds.irl,
      wallet_address: wallets.alice.publicKey(),
      proof_type: "irl",
      pitch_text: "Checked in live at the Stellar x Web3Nova booth in Victoria Island!",
      photo_url: `${APP_URL}/questa-logo.png`,
      photo_hash: alicePhotoHash,
      checkin_verified: true,
      verified: false,
      submitted_at: new Date(Date.now() - 22 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.irl,
      wallet_address: wallets.bob.publicKey(),
      proof_type: "irl",
      pitch_text: "Great Soroban workshop at Web3Nova Lagos — scanned the QR right at the booth.",
      photo_url: `${APP_URL}/questa-logo.png`,
      photo_hash: bobPhotoHash,
      checkin_verified: true,
      verified: false,
      submitted_at: new Date(Date.now() - 18 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.irl,
      wallet_address: wallets.spammer.publicKey(),
      proof_type: "irl",
      pitch_text: "Entered wrong check-in code from home.",
      photo_url: `${APP_URL}/questa-logo.png`,
      photo_hash: spamPhotoHash,
      checkin_verified: false, // ← invalid check-in code
      verified: false,
      submitted_at: new Date(Date.now() - 12 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.irl,
      wallet_address: wallets.sybil.publicKey(),
      proof_type: "irl",
      pitch_text: "Re-uploading Alice's booth photo from a second wallet.",
      photo_url: `${APP_URL}/questa-logo.png`,
      photo_hash: alicePhotoHash, // ← duplicate photo hash (sybil)
      checkin_verified: true,
      verified: false,
      submitted_at: new Date(Date.now() - 6 * 60_000).toISOString(),
    },

    // ── Campaign 3: Social Quest (3 legit + 1 spam + 1 duplicate-text sybil) ──
    {
      campaign_id: createdIds.social,
      wallet_address: wallets.alice.publicKey(),
      proof_type: "social",
      post_url: "https://x.com/alice_stellar/status/1900000000000000001",
      post_text: socialLegitAliceText,
      checkin_verified: false,
      verified: false,
      submitted_at: new Date(Date.now() - 25 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.social,
      wallet_address: wallets.bob.publicKey(),
      proof_type: "social",
      post_url: "https://x.com/bob_soroban/status/1900000000000000002",
      post_text:
        "Zero wallet popups, zero gas friction: signed in with email via Privy and received XLM straight from the QUESTA Soroban vault. #Stellar #Soroban #QUESTA @StellarOrg",
      checkin_verified: false,
      verified: false,
      submitted_at: new Date(Date.now() - 19 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.social,
      wallet_address: wallets.carol.publicKey(),
      proof_type: "social",
      post_url: "https://x.com/carol_xlm/status/1900000000000000003",
      post_text:
        "QUESTA v2 brings AI-verified hackathons, IRL QR check-ins, and social quests to #Stellar with transparent on-chain reasoning hashes! #Soroban #QUESTA @StellarOrg",
      checkin_verified: false,
      verified: false,
      submitted_at: new Date(Date.now() - 13 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.social,
      wallet_address: wallets.spammer.publicKey(),
      proof_type: "social",
      post_url: "https://x.com/spammer99_bot/status/1900000000000000004",
      post_text: "gm gm follow me #Stellar", // low-effort, missing required hashtags
      checkin_verified: false,
      verified: false,
      submitted_at: new Date(Date.now() - 8 * 60_000).toISOString(),
    },
    {
      campaign_id: createdIds.social,
      wallet_address: wallets.sybil.publicKey(),
      proof_type: "social",
      post_url: "https://x.com/alice_stellar/status/1900000000000000005", // shared handle + duplicate text
      post_text: socialLegitAliceText,
      checkin_verified: false,
      verified: false,
      submitted_at: new Date(Date.now() - 3 * 60_000).toISOString(),
    },
  ];

  for (const sub of submissions) {
    const { error } = await supabase.from("submissions").upsert(sub, {
      onConflict: "campaign_id,wallet_address",
    });
    if (error) {
      console.error(
        `  ❌  campaign #${sub.campaign_id} ${sub.wallet_address.slice(0, 10)}…: ${error.message}`,
      );
    } else {
      const role =
        WALLET_ROLES.find((r) => wallets[r].publicKey() === sub.wallet_address) ?? "user";
      console.log(
        `  ✅  #${sub.campaign_id} [${sub.proof_type}] ${role.padEnd(8)} (${sub.wallet_address.slice(0, 10)}…)`,
      );
    }
  }

  // ── 4. Summary & Demo URLs ──────────────────────────────────────────────────
  console.log(`
╔══════════════════════════════════════════════════════════════════════════╗
║                QUESTA v2 Stellar Testnet Demo Seed Complete              ║
╠══════════════════════════════════════════════════════════════════════════╣
║  Quests Directory:  ${APP_URL}/quests
║  Hackathon (#${createdIds.hackathon}):    ${APP_URL}/campaigns/${createdIds.hackathon}
║  IRL Task  (#${createdIds.irl}):    ${APP_URL}/campaigns/${createdIds.irl}
║  IRL Live QR (#${createdIds.irl}):  ${APP_URL}/campaigns/${createdIds.irl}/live   (code: ${IRL_CHECKIN_CODE})
║  Social    (#${createdIds.social}):    ${APP_URL}/campaigns/${createdIds.social}
║  AI Agent Feed:     ${APP_URL}/agents
╚══════════════════════════════════════════════════════════════════════════╝
`);
}

main().catch((err) => {
  console.error("\n💥  Seed script failed:", err);
  process.exit(1);
});
