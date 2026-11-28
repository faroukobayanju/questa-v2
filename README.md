# Questa

**AI-verified quests, hackathons, creative contests, and IRL check-ins with automatic XLM payouts on Stellar.**

Questa lets brands, event hosts, and hackathon organizers lock an XLM reward pool in a Soroban smart contract, verify participant proof automatically with AI and anti-sybil checks, and pay every verified winner in one atomic transaction. Participants sign in with email or social login via Privy — no wallet extensions, no seed phrases, and zero gas fees.

---

## Project Information

| Field | Value |
|---|---|
| **Project Name** | Questa |
| **Network** | Stellar Testnet (`Test SDF Network ; September 2015`) |
| **Soroban Contract (`questa_vault`)** | `CDUWNR6CI52US5GRPEXCXF7NHNN2LGAIXGLWRUJIUVKPKQD456NFSXXC` |
| **Native XLM SAC** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| **Operator Account** | `GBAESPE6OV6TKDBENLTQU3BIICKA2O4QIM4R3XI5MNGU7ICASQFKIIX5` |
| **Fee-Bump Sponsor Account** | `GDIGNIVPKHWDGEZOT6JUEQSR7XEQVMN4XDCKAXVSDLNBS6VYPQECYM6Q` |
| **Platform Fee** | `0%` (`fee_bps = 0`, capped at `MAX_FEE_BPS = 1000` in contract) |
| **Stack** | Rust (Soroban SDK), Next.js 16, TypeScript, Tailwind CSS v4, Privy Embedded Stellar Wallets, Supabase, DeepSeek |

---

## The Problem

Running reward campaigns, hackathons, creative contests, or in-person event check-ins with crypto payouts usually breaks in four places:

1. **Wallet onboarding kills participation.** Asking meetup attendees, designers, or social followers to install a browser extension, write down a 12-word seed phrase, and buy native gas tokens before they can claim a reward drops most non-crypto users at step one.
2. **Manual verification does not scale.** Organizers end up reading hundreds of tweets, GitHub repos, and event photos in spreadsheets while bots and multi-account farmers recycle the same posts and images to drain reward pools.
3. **Payouts are slow and error-prone.** Copying wallet addresses out of forms and sending individual transfers takes hours, creates rounding mistakes, and leaves participants wondering if rewards will ever arrive.
4. **Judging is opaque.** Participants rarely see why an entry was approved, rejected, or ranked, and there is no on-chain proof tying the payout back to the judging record.

---

## How Questa Solves It

Questa combines gasless onboarding, proof-fetching AI verification, and on-chain escrow in one workflow:

- **One-click onboarding:** Users sign in with email or social login via Privy. Questa provisions and activates an embedded Stellar `G...` wallet automatically and sponsors transaction fees via Stellar Fee-Bump transactions.
- **Four campaign formats:** Supports **Social Quests** (original posts, quote posts, likes/reposts, follows), **Hackathons** (GitHub repo + live demo + weighted rubric), **Creative Contests** (image/link proof + rubric), and **IRL Check-Ins** (venue QR code + secret check-in code + booth photo).
- **Evidence-first AI verification:** Before scoring, the Verifier fetches real proof server-side (Twitter oEmbed, GitHub API repo metadata + README, SHA-256 check-in code match, and SHA-256 photo hash deduplication) and runs 4-vector cross-wallet sybil checks. Creators can override any verdict or rank before releasing funds.
- **Exact, auditable payouts:** Payout math uses pure `BigInt` stroops (no floating-point drift) across three modes (`equal_verified`, `ranked_tiers`, `lucky_draw`) and anchors a 32-byte SHA-256 `reasoning_hash` on-chain with the payout transaction.

---

## How Questa Uses Stellar

Questa is built around primitives native to Stellar and Soroban rather than bolting them on afterward:

| Stellar Capability | How Questa Uses It |
|---|---|
| **Soroban Smart Contract (`questa_vault`)** | Holds escrowed XLM per campaign (`create_campaign`), enforces deadlines and authorization, distributes multi-recipient payouts in one atomic call (`distribute_payouts`), records a 32-byte `reasoning_hash` on-chain, and lets creators reclaim unused funds (`cancel_campaign`). |
| **Native XLM SAC (Stellar Asset Contract)** | All escrow deposits, winner payouts, and cancellations move native XLM through the Stellar Asset Contract without wrapped tokens. |
| **Fee-Bump Transactions (Zero User Gas)** | Creators funding a vault or participants withdrawing XLM sign an inner transaction with their Privy Ed25519 key; `/api/stellar/sponsor` validates the inner operation against a strict allowlist (`questa_vault` calls or XLM transfers) and wraps it in a Fee-Bump transaction paid by the sponsor account. |
| **~5-Second Finality & Sub-Cent Fees** | IRL meetup attendees can scan a Live Event QR code, submit booth proof, get verified, and see XLM settle in their Profile wallet in seconds while still standing at the booth. |
| **Embedded Ed25519 Wallets + Friendbot** | Privy Extended Chains creates a native Ed25519 Stellar keypair per user. On Testnet, `/api/stellar/activate` and `/api/stellar/faucet` fund new accounts idempotently via Friendbot. |

---

## Architecture

![Questa System Architecture](docs/diagrams/questa-architecture.svg)

Source diagram: [`docs/diagrams/questa-architecture.html`](docs/diagrams/questa-architecture.html)

### End-to-End Flow

1. **Create & Escrow:** A creator defines a campaign (manually or with Campaign Copilot), signs `create_campaign` with their Privy embedded Stellar wallet, and `/api/stellar/sponsor` relays the Fee-Bump transaction to lock XLM in `questa_vault`.
2. **Submit Proof:** Participants enter from `/quests/[id]` or by scanning the Live Event QR Studio (`/campaigns/[id]/live`, which auto-fills `?checkin=CODE`). Proof photos upload to Supabase Storage (`quest-proofs`) with their SHA-256 hash stored for duplicate detection.
3. **Verify & Anti-Sybil:** The Verifier Agent fetches external proof (oEmbed, GitHub API, check-in hash, photo hash), runs 4-vector sybil detection, and scores entries with DeepSeek against the campaign's rubric and knowledge base.
4. **Settle On-Chain:** The Operator wallet calls `distribute_payouts` on `questa_vault` with the `BigInt` stroop allocation and SHA-256 `reasoning_hash`, settling XLM directly to every verified winner's Stellar address.

---

## Campaign Types & Payout Modes

| Category | Proof Submitted | Verification Checks |
|---|---|---|
| **Social Quest** | Original/quote post URL, or Follow / Like & Repost confirmation | Twitter oEmbed fetch, hashtag & handle checks, duplicate-text and shared-author sybil detection |
| **Hackathon** | Public GitHub repository URL, demo link, and pitch | GitHub API repo metadata + README fetch, weighted rubric scoring |
| **Creative Contest** | Image upload or work link + description | `quest-proofs` SHA-256 duplicate photo detection + optional Vision inspection + rubric scoring |
| **IRL Task & Live QR** | Venue check-in code (`?checkin=`) + booth photo | Constant-time SHA-256 check-in code check (`campaign_secrets`), photo SHA-256 dedupe, Live Event QR Studio |

**Payout modes** (`frontend/src/lib/agent/payout-math.ts`):
- `equal_verified`: Splits the escrowed XLM pool equally across all verified winners (deterministic remainder allocation in stroops).
- `ranked_tiers`: Splits the pool by percentage tiers (for example 50% / 30% / 20%) ordered by AI score or creator rank override.
- `lucky_draw`: Selects `N` verified winners deterministically and splits the pool equally among them.

---

## AI Agents

| Agent | Route | Purpose |
|---|---|---|
| **Verifier** | `POST /api/agent/verify` | Fetches live proof evidence, runs sybil checks, scores entries against the rubric, and triggers `distribute_payouts` when `auto_distribute` is enabled (or on creator confirmation). |
| **Copilot** | `POST /api/agent/copilot` | `compose` drafts a campaign configuration, rubric, and prize split from a short brief; `insights` analyzes participation pace and submission quality for creators. |
| **Concierge** | `POST /api/agent/concierge` | Helps participants on `/quests` find open quests, check their XLM balance eligibility, and understand submission requirements. |
| **Personal Activity** | `GET /api/agent/actions` | Authenticated per-user activity feed on `/agents` showing only agent checks on your own submissions and campaigns you run. |

---

## Reference

### Soroban Contract Entrypoints (`contracts/questa_vault`)

| Method | Access | Behavior |
|---|---|---|
| `init(admin, treasury, fee_bps)` | One-time | Sets contract admin, treasury, and fee rate (`0`–`1000` bps). |
| `create_campaign(...)` | Creator | Locks XLM SAC reward pool in escrow and registers creator + operator. |
| `distribute_payouts(campaign_id, recipients, amounts, reasoning_hash)` | Creator or Operator | Transfers XLM to all winners atomically and stores the 32-byte `reasoning_hash`. |
| `cancel_campaign(campaign_id)` | Creator | Cancels an active campaign and refunds escrowed XLM to the creator. |
| `get_campaign(campaign_id)` | Read-only | Returns a single on-chain campaign record. |
| `list_campaigns(start_after, limit)` | Read-only | Paginated read of vault campaigns. |
| `get_payouts(campaign_id)` | Read-only | Returns payout records for a distributed campaign. |
| `get_stats()` | Read-only | Returns global counters (`total_campaigns`, `total_winners_paid`, `total_rewards_distributed`). |

### Environment Variables

Copy `frontend/.env.local.example` to `frontend/.env.local`:

```env
# Stellar Network & Soroban Vault
NEXT_PUBLIC_STELLAR_NETWORK=testnet
NEXT_PUBLIC_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
NEXT_PUBLIC_STELLAR_HORIZON_URL=https://horizon-testnet.stellar.org
NEXT_PUBLIC_STELLAR_CONTRACT_ID=CDUWNR6CI52US5GRPEXCXF7NHNN2LGAIXGLWRUJIUVKPKQD456NFSXXC
NEXT_PUBLIC_STELLAR_XLM_SAC_ID=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC

# Server-only Stellar secret seeds (never prefix with NEXT_PUBLIC_)
STELLAR_SPONSOR_SECRET=
STELLAR_OPERATOR_SECRET=

# Privy Auth & Embedded Stellar Wallets
NEXT_PUBLIC_PRIVY_APP_ID=
PRIVY_APP_SECRET=

# Supabase (Postgres + quest-proofs Storage)
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# AI Agents
DEEPSEEK_API_KEY=
AGENT_SECRET=
GEMINI_API_KEY=
OPENAI_API_KEY=

# App URL (used for QR links and OpenGraph metadata)
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

---

## Local Setup

### Prerequisites
- Node.js `>= 20` and `npm`
- A [Privy](https://dashboard.privy.io) app with Extended Chains (Stellar) and your chosen login methods (Email, Google, X/Twitter) enabled
- A [Supabase](https://supabase.com) project
- A [DeepSeek](https://platform.deepseek.com) API key
- *(Optional, for contract development)* Rust + `cargo` + `stellar-cli`

### Steps

1. **Install dependencies and configure env:**
   ```bash
   git clone https://github.com/faroukobayanju/questa-v2
   cd questa-v2/frontend
   npm install
   cp .env.local.example .env.local
   ```
   Fill in `NEXT_PUBLIC_PRIVY_APP_ID`, `PRIVY_APP_SECRET`, `NEXT_PUBLIC_SUPABASE_*`, `SUPABASE_SERVICE_ROLE_KEY`, `STELLAR_SPONSOR_SECRET`, `STELLAR_OPERATOR_SECRET`, `DEEPSEEK_API_KEY`, and `AGENT_SECRET`.

2. **Initialize the Supabase schema:**
   Open Supabase Dashboard → **SQL Editor** → paste [`supabase/v2_schema.sql`](supabase/v2_schema.sql) → **Run**.

3. **Seed demo campaigns on Stellar Testnet and start the app:**
   ```bash
   npm run seed:demo
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

---

## Verification Suite

```bash
# Soroban smart contract unit tests (9 tests)
cargo test --manifest-path contracts/questa_vault/Cargo.toml

# Frontend unit tests (50 tests: Privy signing, Fee-Bump allowlist, proof fetchers, payout math, sybil checks)
cd frontend && npm test

# Lint and production build
cd frontend && npm run lint && npm run build
```

---

## Repository Layout

```text
questa-v2/
├── contracts/questa_vault/         # Rust Soroban escrow & multi-payout contract
├── docs/
│   ├── designs/questa-v2.md        # Architecture and product design doc
│   └── diagrams/                   # System architecture diagram (HTML + SVG)
├── supabase/
│   └── v2_schema.sql               # Postgres tables, RLS policies, quest-proofs bucket
├── frontend/
│   ├── scripts/seed-demo.ts        # Stellar Testnet + Supabase demo seeder
│   └── src/
│       ├── app/                    # Landing, /quests, /campaigns, /profile, /agents, API routes
│       ├── components/             # Nav, Privy provider, Wallet & QR components
│       └── lib/                    # Stellar SDK, Privy signing, Fee-Bump guard, AI agents
└── README.md
```

---

## Links

- **Live Vault on Stellar Expert (Testnet):** https://stellar.expert/explorer/testnet/contract/CDUWNR6CI52US5GRPEXCXF7NHNN2LGAIXGLWRUJIUVKPKQD456NFSXXC
- **Stellar Friendbot:** https://friendbot.stellar.org
- **Privy Dashboard:** https://dashboard.privy.io
- **Supabase:** https://supabase.com
