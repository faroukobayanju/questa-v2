# QUESTA v2 — AI-Powered Quests, Hackathons & IRL Check-Ins on Stellar

**QUESTA v2** is a full-stack Web3 campaign & rewards platform built on **Stellar (Soroban)** with **Privy embedded wallets** and **gasless Fee-Bump sponsorship**. Brands, hackathon organizers, and community hosts fund trustless XLM reward vaults on Soroban, while participants sign in with email or Google — zero wallet extensions, zero seed phrases, zero gas friction — and receive instant, AI-verified XLM payouts directly to their Stellar address.

---

## Architecture

```mermaid
graph TB
    subgraph Browser["Browser (Next.js 16 App Router)"]
        UI["QUESTA v2 UI<br/>Social · Hackathon · Contest · IRL · Live QR"]
        PRV["Privy Auth + Embedded Stellar Wallet<br/>(Ed25519 signRawHash)"]
    end

    subgraph Server["Next.js Server Routes (Privy JWT Verified)"]
        SPN["/api/stellar/sponsor<br/>Allowlisted Fee-Bump Relayer"]
        FCT["/api/stellar/faucet<br/>Friendbot + Activation"]
        VER["/api/agent/verify<br/>Verifier Agent + Proof Fetchers"]
        COP["/api/agent/copilot<br/>Campaign Copilot"]
        CON["/api/agent/concierge<br/>Quest Concierge"]
        GEN["/api/generate<br/>KB-Backed Post Generator"]
        ACT["/api/agent/actions<br/>Audit & Reasoning Feed"]
    end

    subgraph Chain["Stellar Testnet (Soroban)"]
        VLT["questa_vault Contract<br/>0% Fee · Multi-Recipient Payouts<br/>On-Chain reasoning_hash"]
        SAC["Native XLM SAC"]
        OP["Operator Wallet<br/>GBAES…IIX5"]
    end

    subgraph AI["AI / LLM"]
        DS["DeepSeek API (deepseek-chat)<br/>+ Optional Vision LLM"]
    end

    subgraph DB["Supabase v2 (Postgres + Storage)"]
        TB["profiles · campaigns · campaign_secrets<br/>submissions · agent_actions · agent_config"]
        ST["quest-proofs Storage Bucket"]
    end

    UI --> PRV
    PRV -->|"signed inner XDR"| SPN
    PRV -->|"activate / fund"| FCT
    SPN -->|"fee-bump broadcast"| VLT
    UI --> VER & COP & CON & GEN & ACT
    VER & COP & CON & GEN -->|"structured Zod JSON"| DS
    VER -->|"distribute_payouts + reasoning_hash"| OP
    OP -->|"Soroban invoke"| VLT
    VLT <-->|"XLM escrow & payouts"| SAC
    VER & COP & CON & ACT -->|"service role R/W"| TB
    UI -->|"IRL / contest photos"| ST
```

---

## Live Stellar Testnet Deployment

| Resource | Address / Value |
|---|---|
| **Network** | Stellar Testnet (`Test SDF Network ; September 2015`) |
| **Vault Contract (`questa_vault`)** | `CDUWNR6CI52US5GRPEXCXF7NHNN2LGAIXGLWRUJIUVKPKQD456NFSXXC` |
| **Native XLM SAC** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| **Operator Public Key** | `GBAESPE6OV6TKDBENLTQU3BIICKA2O4QIM4R3XI5MNGU7ICASQFKIIX5` |
| **Fee-Bump Sponsor Public Key** | `GDIGNIVPKHWDGEZOT6JUEQSR7XEQVMN4XDCKAXVSDLNBS6VYPQECYM6Q` |
| **Platform Fee** | `0%` default (`fee_bps = 0`, set at initialization via `init` up to the 10% `MAX_FEE_BPS` cap) |

### Soroban Vault Entrypoints (`contracts/questa_vault`)

| Method | Description |
|---|---|
| `init` | Initializes `admin`, `treasury`, and `fee_bps` (default `0`, capped at `MAX_FEE_BPS = 1000` / 10%) |
| `create_campaign` | Escrows XLM SAC reward pool and registers creator + AI operator |
| `distribute_payouts` | Creator or operator pays verified winners in one atomic tx and anchors 32-byte `reasoning_hash` |
| `cancel_campaign` | Creator cancels an active campaign and reclaims escrowed XLM |
| `get_campaign` | Read-only query for a single campaign by `u64` ID |
| `list_campaigns` | Paginated read-only query of vault campaigns |
| `get_payouts` | Read-only query for recorded payout distributions on a campaign |
| `get_stats` | Read-only global vault counters (`total_campaigns`, `total_winners_paid`, `total_rewards_distributed`) |

---

## 4 Campaign Categories & Payout Modes

| Category | Proof Submitted | Verification & Anti-Sybil |
|---|---|---|
| **Social Quest** | X/Twitter post URL + text | Twitter oEmbed fetch, hashtag & handle checks, duplicate-text & shared-handle sybil flags |
| **Hackathon** | Public GitHub repo + live demo + pitch | GitHub API metadata & README fetch, weighted rubric scoring |
| **Creative Contest** | Image/design upload + description | `quest-proofs` SHA-256 photo hash dedupe + optional Vision LLM inspection |
| **IRL Task & Live QR** | Booth check-in code (`?checkin=`) + live photo | Server-side SHA-256 check-in code match (`campaign_secrets`), photo SHA-256 dedupe, Live Event QR Studio (`/campaigns/[id]/live`) |

**Payout Modes** (deterministic BigInt stroop math, zero float drift):
- **`equal_verified`** — splits the XLM pool equally across all verified winners (remainder stroops allocated deterministically)
- **`ranked_tiers`** — distributes percentage tiers (e.g., 50% / 30% / 20% for 1st / 2nd / 3rd) by AI score or creator rank override
- **`lucky_draw`** — selects `N` verified winners fairly and splits the pool equally

---

## AI Agents

| Agent | Route | Responsibility |
|---|---|---|
| **Verifier** | `POST /api/agent/verify` | Fetches live proof evidence (oEmbed / GitHub / IRL code + photo SHA-256), scores submissions with DeepSeek + sybil checks, and triggers `distribute_payouts` when `auto_distribute=true` (or on creator click) |
| **Copilot** | `POST /api/agent/copilot` | `mode=compose` converts a plain-English brief into a full campaign config, rubric, and prize tiers; `mode=insights` summarizes submission quality and velocity |
| **Concierge** | `POST /api/agent/concierge` | Read-only participant assistant on `/quests`: checks Stellar XLM balance, ranks eligible quests, explains requirements, and logs interactions to `agent_actions` |
| **Action Feed** | `GET /api/agent/actions` | Public transparency ledger showing every agent decision, confidence score, full reasoning, and Stellar Expert tx link |

---

## Environment Variables

Copy `frontend/.env.local.example` to `frontend/.env.local`:

```env
# ── Stellar Network & Soroban Vault ─────────────────────────
NEXT_PUBLIC_STELLAR_NETWORK=testnet
NEXT_PUBLIC_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
NEXT_PUBLIC_STELLAR_HORIZON_URL=https://horizon-testnet.stellar.org
NEXT_PUBLIC_STELLAR_CONTRACT_ID=CDUWNR6CI52US5GRPEXCXF7NHNN2LGAIXGLWRUJIUVKPKQD456NFSXXC
NEXT_PUBLIC_STELLAR_XLM_SAC_ID=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC

# Server-only Stellar secret seeds (S... — NEVER prefix with NEXT_PUBLIC_)
STELLAR_SPONSOR_SECRET=
STELLAR_OPERATOR_SECRET=

# ── Privy Auth + Embedded Stellar Wallets ───────────────────
NEXT_PUBLIC_PRIVY_APP_ID=
PRIVY_APP_SECRET=

# ── Supabase (v2 Postgres + quest-proofs Storage) ───────────
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# ── AI Agents (DeepSeek primary + optional Vision LLM) ──────
DEEPSEEK_API_KEY=
AGENT_SECRET=
GEMINI_API_KEY=
OPENAI_API_KEY=

# ── App URL (for QR codes & links) ──────────────────────────
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

> **Security:** `STELLAR_SPONSOR_SECRET`, `STELLAR_OPERATOR_SECRET`, `PRIVY_APP_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `DEEPSEEK_API_KEY`, and `AGENT_SECRET` are strictly server-only.

---

## 5-Minute Local Setup

### Prerequisites
- Node.js `>= 20` and `npm`
- A [Privy](https://dashboard.privy.io) app with Extended Chains (Stellar) enabled
- A [Supabase](https://supabase.com) project
- A [DeepSeek](https://platform.deepseek.com) API key
- *(Optional, for rebuilding/testing the Soroban contract)* Rust + `cargo`

### Steps

```bash
# 1. Clone and install frontend dependencies
git clone https://github.com/faroukobayanju/questa-v2
cd questa-v2/frontend
npm install

# 2. Configure environment
cp .env.local.example .env.local
# Fill in PRIVY_*, SUPABASE_*, STELLAR_SPONSOR_SECRET, STELLAR_OPERATOR_SECRET, DEEPSEEK_API_KEY

# 3. Apply the Supabase v2 schema (once)
# Open Supabase Dashboard → SQL Editor → New query → paste `supabase/v2_schema.sql` → Run

# 4. Seed 3 live demo campaigns on Stellar Testnet + Supabase
npm run seed:demo

# 5. Start the dev server
npm run dev
```

Open **http://localhost:3000**.

---

## 3-Minute Live QR & AI Demo Script

### Before stepping on stage
1. Run `npm run seed:demo` in `frontend/` — creates 3 live campaigns on Soroban Testnet:
   - **Hackathon:** *"Web3Nova x Stellar Soroban Buildathon"* (100 XLM, Ranked 50/30/20%)
   - **IRL Task:** *"Stellar Lagos Meetup Booth Check-In"* (30 XLM, Equal Split, `auto_distribute=true`, code `STELLAR26`)
   - **Social Quest:** *"QUESTA v2 Launch Buzz on Stellar"* (50 XLM, Equal Split, `auto_distribute=true`)
2. Open the printed **IRL Live QR Studio** URL (`/campaigns/<irl_id>/live`) in a fullscreen tab.

### Live walkthrough (3 minutes)
1. **Zero-Friction Onboarding (30s):** Audience scans the projected QR code (or clicks Sign In on `/quests`). They sign in with Email/Google via Privy → an embedded Stellar `G...` wallet is provisioned and activated automatically. In **Profile → Stellar Wallet Hub**, show the 1-click **Testnet Faucet** and **Send / Withdraw XLM** flow (zero browser extensions).
2. **Live IRL Check-In (45s):** Scanning the QR opens `/campaigns/<irl_id>?checkin=STELLAR26` with the check-in code pre-filled. Snap a booth photo and submit — the image is uploaded to `quest-proofs` with its SHA-256 hash recorded.
3. **AI Verifier + Instant Soroban Payout (60s):** On `/campaigns/<irl_id>` (or `/campaigns/<social_id>`), click **Run Verifier Agent**. Watch DeepSeek approve legit attendees/posts and reject spam, invalid check-in codes, duplicate photo hashes, and duplicate-text sybils in real time. Because `auto_distribute=true`, the Operator immediately calls `distribute_payouts` on `questa_vault` with the SHA-256 `reasoning_hash` — click the Stellar Expert link to show live XLM arriving in winners' wallets.
4. **Transparency & Copilot (45s):** Open `/agents` to inspect the full reasoning audit log and tx hashes. Optionally open `/campaigns/create` and type a 1-sentence brief into **Campaign Copilot** to watch it generate a full Hackathon rubric and prize tiers.

---

## Verification Suite

```bash
# 1. Soroban smart contract unit tests
cargo test --manifest-path contracts/questa_vault/Cargo.toml

# 2. Frontend unit tests (Privy Stellar signing, Fee-Bump allowlist, proof fetchers, payout math)
cd frontend && npm test

# 3. ESLint + Production build
cd frontend && npm run lint && npm run build
```

---

## Project Structure

```
questa-v2/
├── contracts/questa_vault/         # Soroban smart contract (Rust)
│   └── src/
│       ├── lib.rs                  # Vault entrypoints (0% fee, verified multi-payouts)
│       ├── types.rs                # Campaign, PayoutRecord, GlobalStats, VaultError
│       └── test.rs                 # Soroban SDK unit tests
├── supabase/
│   └── v2_schema.sql               # Fresh v2 Postgres tables, RLS, quest-proofs bucket
├── frontend/
│   ├── scripts/
│   │   └── seed-demo.ts            # Stellar Testnet + Supabase 3-campaign demo seeder
│   └── src/
│       ├── app/
│       │   ├── quests/             # 4-category quest directory + Concierge FAB
│       │   ├── profile/            # Stellar Wallet Hub (Send/Withdraw, Faucet, X link)
│       │   ├── campaigns/
│       │   │   ├── create/         # 4-category creator + Campaign Copilot
│       │   │   └── [id]/
│       │   │       ├── page.tsx    # Participant submit + Creator Verifier & Payouts
│       │   │       └── live/       # Live Event QR Studio (?checkin= auto-fill)
│       │   ├── agents/             # AI Agent transparency & reasoning feed
│       │   └── api/
│       │       ├── stellar/        # Fee-Bump sponsor + Friendbot faucet
│       │       ├── agent/          # Verifier, Copilot, Concierge, Actions
│       │       ├── campaigns/      # Campaign metadata & secret check-in code API
│       │       ├── submissions/    # Proof intake, photo upload, creator overrides
│       │       └── generate/       # KB-backed AI draft post generator
│       ├── lib/
│       │   ├── stellar.ts          # Soroban & Horizon helpers, exact stroops math
│       │   ├── privy-stellar.ts    # Privy extended-chain Stellar Ed25519 signing
│       │   ├── stellar-sponsor.ts  # Allowlisted Fee-Bump sponsorship guard
│       │   └── agent/              # Proof fetchers, BigInt payout math, operator wallet, LLM
│       └── components/             # Header, Wallet Hub, Proof forms, Concierge, Toast
└── README.md
```

---

## Links

- **Stellar Expert (Testnet):** https://stellar.expert/explorer/testnet
- **Stellar Friendbot:** https://friendbot.stellar.org
- **Privy Dashboard:** https://dashboard.privy.io
- **DeepSeek API:** https://platform.deepseek.com
- **Supabase:** https://supabase.com
