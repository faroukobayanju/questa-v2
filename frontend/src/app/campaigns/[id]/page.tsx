"use client";

import { useState, useEffect, use, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { usePrivy } from "@privy-io/react-auth";
import {
  ArrowLeft,
  Copy,
  Check,
  ExternalLink,
  Users,
  Coins,
  Clock,
  Calendar,
  Trophy,
  Loader2,
  CheckCircle2,
  Ban,
  BarChart2,
  FileText,
  Zap,
  Bot,
  Sparkles,
  RefreshCw,
  TrendingUp,
  ThumbsUp,
  ThumbsDown,
  Flag,
  Radio,
  QrCode,
  GitBranch,
  Globe,
  Camera,
  ShieldAlert,
  Send,
  X,
  Code2,
  Palette,
  MapPin,
} from "lucide-react";
import AppNav from "@/components/AppNav";
import QrCodeCard from "@/components/QrCodeCard";
import { isPrivyConfigured } from "@/components/Providers";
import { useToast } from "@/components/Toast";
import { useAuthStore } from "@/store/auth";
import { useTheme } from "@/store/theme";
import { toastMessage } from "@/lib/errors";
import {
  getVaultContractId,
  queryVaultCampaign,
  queryVaultPayouts,
  stellarAccountUrl,
  stellarTxUrl,
  stroopsToXlm,
  type OnChainCampaign,
  type OnChainPayoutRecord,
} from "@/lib/stellar";
import {
  getCampaign,
  getCampaignSubmissions,
  getDisplayNames,
  type CampaignCategory,
  type CampaignRow,
  type PayoutMode,
  type PrizeTier,
  type SubmissionWithVerdict,
} from "@/lib/supabase";

// ── Types ─────────────────────────────────────────────────────────────────────

type CopilotInsights = {
  participation_rate: number;
  velocity: "fast" | "steady" | "slow";
  projected_fill: "full" | "partial" | "low";
  content_diversity_hint: string;
  sentiment: "strong" | "good" | "weak";
  sentiment_label: string;
  urgency: "high" | "medium" | "low";
  urgency_message: string;
  top_recommendation: string;
  additional_tips: string[];
};

type Pal = {
  page: string;
  card: string;
  sectionHd: string;
  border: string;
  text: string;
  textMed: string;
  textMuted: string;
  amber: string;
  amberBg: string;
  amberBorder: string;
  greenBg: string;
  greenText: string;
  greenBorder: string;
  error: string;
  errorBg: string;
  errorBorder: string;
};

interface PayoutPreviewRow {
  wallet: string;
  displayName: string | null;
  score: number | null;
  rankLabel: string;
  amountXlm: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const SHORT = (s: string) =>
  s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-5)}` : s;

const DATE = (unix: number) =>
  unix > 0
    ? new Date(unix * 1000).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "—";

const CATEGORY_META: Record<
  CampaignCategory,
  { label: string; icon: React.ReactNode }
> = {
  social: { label: "Social Quest", icon: <Zap size={12} /> },
  hackathon: { label: "Hackathon", icon: <Code2 size={12} /> },
  contest: { label: "Creative Contest", icon: <Palette size={12} /> },
  irl: { label: "IRL Event", icon: <MapPin size={12} /> },
};

const PAYOUT_LABELS: Record<PayoutMode, string> = {
  equal_verified: "Verified Equal Split",
  ranked_tiers: "Ranked Prize Tiers",
  lucky_draw: "Verified Lucky Draw",
};

const STATUS_CFG: Record<
  string,
  { label: string; bg: string; color: string; icon: React.ReactNode }
> = {
  active: {
    label: "Active",
    bg: "#ADC6A322",
    color: "#5A7A52",
    icon: <CheckCircle2 size={13} />,
  },
  filled: {
    label: "Filled",
    bg: "#B9752B22",
    color: "#B9752B",
    icon: <Users size={13} />,
  },
  ended: {
    label: "Ended",
    bg: "#B9752B22",
    color: "#B9752B",
    icon: <Clock size={13} />,
  },
  cancelled: {
    label: "Cancelled",
    bg: "#DC262618",
    color: "#DC2626",
    icon: <Ban size={13} />,
  },
  distributed: {
    label: "Settled on Stellar",
    bg: "#3B82F618",
    color: "#3B82F6",
    icon: <Coins size={13} />,
  },
};

function isEffectivelyApproved(sub: SubmissionWithVerdict): boolean {
  if (sub.creator_override === "approved") return true;
  if (sub.creator_override === "rejected") return false;
  return sub.agent_verdict === "approve" || sub.verified;
}

function sortSubmissionsForJudge(
  subs: SubmissionWithVerdict[],
  isRankedCategory: boolean,
): SubmissionWithVerdict[] {
  return [...subs].sort((a, b) => {
    // 1. Explicit creator override rank ascending
    const aRank = a.override_rank ?? null;
    const bRank = b.override_rank ?? null;
    if (aRank !== null && bRank !== null && aRank !== bRank) {
      return aRank - bRank;
    }
    if (aRank !== null && bRank === null) return -1;
    if (aRank === null && bRank !== null) return 1;

    // 2. AI score descending (always for hackathons/contests, or when scores exist)
    const aScore = a.agent_score ?? -1;
    const bScore = b.agent_score ?? -1;
    if (isRankedCategory && aScore !== bScore) {
      return bScore - aScore;
    }
    if (aScore !== bScore) {
      return bScore - aScore;
    }

    // 3. Earliest submission first
    return a.submitted_at.localeCompare(b.submitted_at);
  });
}

/** Browser-safe BigInt stroop preview matching `lib/agent/payout-math.ts`. */
function computePayoutPreview(
  poolStroops: bigint,
  payoutMode: PayoutMode,
  subs: SubmissionWithVerdict[],
  displayNames: Record<string, string | null>,
  prizeTiers?: PrizeTier[] | null,
  numWinners?: number | null,
): PayoutPreviewRow[] {
  const zero = BigInt(0);
  if (poolStroops <= zero) return [];

  // Deduplicate approved wallets
  const seen = new Set<string>();
  const approved: SubmissionWithVerdict[] = [];
  for (const s of sortSubmissionsForJudge(subs, true)) {
    if (!isEffectivelyApproved(s)) continue;
    if (seen.has(s.wallet_address)) continue;
    seen.add(s.wallet_address);
    approved.push(s);
  }
  if (approved.length === 0) return [];

  if (payoutMode === "equal_verified") {
    const share = poolStroops / BigInt(approved.length);
    if (share <= zero) return [];
    const xlm = stroopsToXlm(share);
    return approved.map((s, idx) => ({
      wallet: s.wallet_address,
      displayName: displayNames[s.wallet_address] ?? null,
      score: s.agent_score,
      rankLabel: `Verified #${idx + 1}`,
      amountXlm: xlm,
    }));
  }

  if (payoutMode === "ranked_tiers") {
    const tiers =
      prizeTiers && prizeTiers.length > 0
        ? [...prizeTiers].sort((a, b) => a.rank - b.rank)
        : [{ rank: 1, label: "1st Place", pct: 100 }];

    const bpsDenom = BigInt(10_000);
    let allocated = zero;
    const rows: PayoutPreviewRow[] = [];
    const count = Math.min(approved.length, tiers.length);

    for (let i = 0; i < count; i++) {
      const tier = tiers[i];
      const bps = BigInt(Math.round(tier.pct * 100));
      let amt = (poolStroops * bps) / bpsDenom;
      const rem = poolStroops - allocated;
      if (amt > rem) amt = rem;
      if (amt <= zero) continue;
      allocated += amt;
      rows.push({
        wallet: approved[i].wallet_address,
        displayName: displayNames[approved[i].wallet_address] ?? null,
        score: approved[i].agent_score,
        rankLabel: `${tier.label} (${tier.pct}%)`,
        amountXlm: stroopsToXlm(amt),
      });
    }
    return rows;
  }

  // lucky_draw preview (deterministic server-side draw; show estimated share)
  const winnerCount = Math.min(
    numWinners && numWinners > 0 ? Math.floor(numWinners) : approved.length,
    approved.length,
  );
  if (winnerCount <= 0) return [];
  const share = poolStroops / BigInt(winnerCount);
  if (share <= zero) return [];
  const xlm = stroopsToXlm(share);
  return approved.slice(0, winnerCount).map((s, idx) => ({
    wallet: s.wallet_address,
    displayName: displayNames[s.wallet_address] ?? null,
    score: s.agent_score,
    rankLabel: `Draw Slot #${idx + 1}`,
    amountXlm: xlm,
  }));
}

function StatusPill({ status }: { status: string }) {
  const cfg = STATUS_CFG[status.toLowerCase()] ?? STATUS_CFG.active;
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full font-semibold"
      style={{ background: cfg.bg, color: cfg.color }}
    >
      {cfg.icon} {cfg.label}
    </span>
  );
}

function CopyButton({ text, C }: { text: string; C: Pal }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <button
      type="button"
      onClick={copy}
      className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg transition-opacity hover:opacity-75 cursor-pointer"
      style={{
        background: copied ? C.greenBg : C.sectionHd,
        border: `1px solid ${copied ? C.greenBorder : C.border}`,
        color: copied ? C.greenText : C.textMuted,
      }}
    >
      {copied ? <Check size={11} /> : <Copy size={11} />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

// ── Main Admin Dashboard Content ──────────────────────────────────────────────

function CampaignAdminContent({
  campaignId,
  onSignIn,
  getAccessToken,
}: {
  campaignId: number;
  onSignIn: () => void;
  getAccessToken: () => Promise<string | null>;
}) {
  const { dark } = useTheme();
  const { toast } = useToast();
  const { authenticated, stellarAddress } = useAuthStore();
  const router = useRouter();

  const [onChain, setOnChain] = useState<OnChainCampaign | null>(null);
  const [meta, setMeta] = useState<CampaignRow | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionWithVerdict[]>([]);
  const [payouts, setPayouts] = useState<OnChainPayoutRecord[]>([]);
  const [displayNames, setDisplayNames] = useState<
    Record<string, string | null>
  >({});
  const [loadingPage, setLoadingPage] = useState(true);
  const [pageError, setPageError] = useState("");

  // Creator tools state
  const [checkinCode, setCheckinCode] = useState<string | null>(null);
  const [showQrPreview, setShowQrPreview] = useState(false);
  const [agentRunning, setAgentRunning] = useState(false);
  const [overridingId, setOverridingId] = useState<number | null>(null);
  const [distributing, setDistributing] = useState(false);
  const [showDistributeModal, setShowDistributeModal] = useState(false);
  const [distributeTx, setDistributeTx] = useState<string | null>(null);
  const [insights, setInsights] = useState<CopilotInsights | null>(null);
  const [loadingInsights, setLoadingInsights] = useState(false);

  const loadAll = useCallback(async () => {
    if (!campaignId || Number.isNaN(campaignId)) {
      setPageError("Invalid campaign ID.");
      setLoadingPage(false);
      return;
    }

    try {
      const [oc, dbMeta, subs, ocPayouts] = await Promise.all([
        queryVaultCampaign(campaignId).catch(() => null),
        getCampaign(campaignId).catch(() => null),
        getCampaignSubmissions(campaignId).catch(
          () => [] as SubmissionWithVerdict[],
        ),
        queryVaultPayouts(campaignId).catch(() => [] as OnChainPayoutRecord[]),
      ]);

      if (!oc && !dbMeta) {
        setPageError("Campaign not found on Stellar or in Questa database.");
        return;
      }

      setOnChain(oc);
      setMeta(dbMeta);
      setSubmissions(subs);
      setPayouts(ocPayouts);
      if (dbMeta?.distribute_tx_hash) {
        setDistributeTx(dbMeta.distribute_tx_hash);
      }

      const wallets = Array.from(new Set(subs.map((s) => s.wallet_address)));
      if (wallets.length > 0) {
        const names = await getDisplayNames(wallets);
        setDisplayNames(names);
      }
    } catch (e: unknown) {
      setPageError(toastMessage(e));
    } finally {
      setLoadingPage(false);
    }
  }, [campaignId]);

  const [nowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(id);
  }, [loadAll]);

  const creatorAddress = onChain?.creator || meta?.creator_wallet || "";
  const isCreator = Boolean(
    stellarAddress &&
      creatorAddress &&
      stellarAddress === creatorAddress,
  );

  // Redirect signed-in non-creators to /quests
  useEffect(() => {
    if (!loadingPage && creatorAddress && stellarAddress && !isCreator) {
      router.replace("/quests");
    }
  }, [loadingPage, creatorAddress, stellarAddress, isCreator, router]);

  // Fetch IRL check-in code strictly for the authenticated creator
  useEffect(() => {
    if (!isCreator || meta?.category !== "irl") return;
    let cancelled = false;
    (async () => {
      try {
        const token = await getAccessToken();
        if (!token || cancelled) return;
        const res = await fetch(`/api/campaigns/${campaignId}/checkin-code`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = (await res.json()) as { checkinCode?: string | null };
        if (!cancelled && data.checkinCode) {
          setCheckinCode(data.checkinCode);
        }
      } catch {
        // Non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isCreator, meta?.category, campaignId, getAccessToken]);

  // Run Verifier Agent on demand
  const handleRunVerifier = async () => {
    if (agentRunning) return;
    setAgentRunning(true);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Please sign in again.");
      const res = await fetch("/api/agent/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ campaign_id: campaignId }),
      });
      const json = (await res.json()) as {
        processed?: number;
        approved?: number;
        rejected?: number;
        flagged?: number;
        distribute_tx?: string | null;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || "Verifier Agent failed.");
      }
      toast.success(
        `AI Judge done: ${json.approved ?? 0} approved, ${json.rejected ?? 0} rejected, ${json.flagged ?? 0} flagged`,
      );
      if (json.distribute_tx) {
        setDistributeTx(json.distribute_tx);
      }
      await loadAll();
    } catch (e: unknown) {
      toast.error(toastMessage(e));
    } finally {
      setAgentRunning(false);
    }
  };

  // Creator Override verdict / rank
  const handleOverride = async (
    submissionId: number,
    creatorOverride: "approved" | "rejected" | null,
    overrideRank?: number | null,
  ) => {
    setOverridingId(submissionId);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Please sign in again.");
      const body: {
        creator_override: "approved" | "rejected" | null;
        override_rank?: number | null;
      } = { creator_override: creatorOverride };
      if (overrideRank !== undefined) {
        body.override_rank = overrideRank;
      }

      const res = await fetch(`/api/submissions/${submissionId}/override`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as {
        submission?: SubmissionWithVerdict;
        error?: string;
      };
      if (!res.ok || !json.submission) {
        throw new Error(json.error || "Failed to update override.");
      }
      setSubmissions((prev) =>
        prev.map((s) => (s.id === submissionId ? json.submission! : s)),
      );
      toast.success("Creator override saved.");
    } catch (e: unknown) {
      toast.error(toastMessage(e));
    } finally {
      setOverridingId(null);
    }
  };

  // Confirm & Distribute Prizes on Soroban
  const handleForceDistribute = async () => {
    if (distributing) return;
    setDistributing(true);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Please sign in again.");
      const res = await fetch("/api/agent/distribute", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ campaign_id: campaignId, force: true }),
      });
      const json = (await res.json()) as {
        distributed?: boolean;
        txHash?: string | null;
        reason?: string;
        error?: string;
      };
      if (!res.ok || !json.distributed) {
        throw new Error(
          json.error ||
            json.reason ||
            "Distribution could not be completed yet.",
        );
      }
      if (json.txHash) {
        setDistributeTx(json.txHash);
      }
      setShowDistributeModal(false);
      toast.success("Prizes settled on Stellar Soroban!");
      await loadAll();
    } catch (e: unknown) {
      toast.error(toastMessage(e), 0);
    } finally {
      setDistributing(false);
    }
  };

  // Copilot Insights
  const handleLoadInsights = async () => {
    if (loadingInsights) return;
    setLoadingInsights(true);
    try {
      const poolXlm = onChain ? stroopsToXlm(onChain.reward_pool) : 0;
      const res = await fetch("/api/agent/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "insights",
          campaign_id: campaignId,
          title: meta?.title || onChain?.title || `Campaign #${campaignId}`,
          description: meta?.description || "",
          category: meta?.category || "social",
          participant_count: submissions.length,
          max_participants: Math.max(1, onChain?.max_participants ?? 100),
          created_at: onChain?.created_at ?? Math.floor(Date.now() / 1000),
          ends_at: onChain?.ends_at ?? Math.floor(Date.now() / 1000) + 86400,
          status: onChain?.status ?? "Active",
          reward_pool_xlm: poolXlm,
          submissions: submissions.map((s) => ({
            post_url: s.post_url || s.repo_url || s.demo_url || null,
            joined_at: Math.floor(new Date(s.submitted_at).getTime() / 1000),
          })),
        }),
      });
      const json = (await res.json()) as CopilotInsights & { error?: string };
      if (!res.ok || json.error) {
        throw new Error(json.error || "Insights failed.");
      }
      setInsights(json);
    } catch (e: unknown) {
      toast.error(toastMessage(e));
    } finally {
      setLoadingInsights(false);
    }
  };

  const category: CampaignCategory =
    meta?.category ??
    (["social", "hackathon", "contest", "irl"].includes(
      onChain?.category ?? "",
    )
      ? (onChain!.category as CampaignCategory)
      : "social");

  const payoutMode: PayoutMode = meta?.payout_mode ?? "equal_verified";
  const poolStroops = onChain?.reward_pool ?? BigInt(0);
  const poolXlm = stroopsToXlm(poolStroops);
  const isDistributed =
    onChain?.status === "Distributed" || Boolean(distributeTx);
  const isCancelled = onChain?.status === "Cancelled";
  const isRankedCategory =
    category === "hackathon" ||
    category === "contest" ||
    payoutMode === "ranked_tiers";

  const sortedSubmissions = useMemo(
    () => sortSubmissionsForJudge(submissions, isRankedCategory),
    [submissions, isRankedCategory],
  );

  const payoutByWallet = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of payouts) {
      map.set(p.recipient, stroopsToXlm(p.amount));
    }
    return map;
  }, [payouts]);

  const previewRows = useMemo(
    () =>
      computePayoutPreview(
        poolStroops,
        payoutMode,
        submissions,
        displayNames,
        meta?.prize_tiers,
        meta?.num_winners,
      ),
    [
      poolStroops,
      payoutMode,
      submissions,
      displayNames,
      meta?.prize_tiers,
      meta?.num_winners,
    ],
  );

  const appOrigin =
    typeof window !== "undefined"
      ? window.location.origin
      : process.env.NEXT_PUBLIC_APP_URL || "https://questa.xyz";
  const qrUrl = checkinCode
    ? `${appOrigin}/quests/${campaignId}?checkin=${encodeURIComponent(checkinCode)}`
    : `${appOrigin}/quests/${campaignId}`;

  // Palette
  const C: Pal = {
    page: dark ? "#0D0A07" : "#F5F0E8",
    card: dark ? "#1A1510" : "#FFFFFF",
    sectionHd: dark ? "#1C1510" : "#EDE8DF",
    border: dark ? "#2A2018" : "#E2DAC8",
    text: dark ? "#F0EAE0" : "#180E02",
    textMed: dark ? "#D5CABD" : "#4A3520",
    textMuted: dark ? "#7A6855" : "#8C6A3A",
    amber: "#B9752B",
    amberBg: dark ? "#B9752B1C" : "#B9752B14",
    amberBorder: dark ? "#B9752B4A" : "#B9752B40",
    greenBg: dark ? "#ADC6A31F" : "#ADC6A322",
    greenText: dark ? "#7DB573" : "#5A7A52",
    greenBorder: dark ? "#ADC6A350" : "#ADC6A355",
    error: dark ? "#F87171" : "#DC2626",
    errorBg: dark ? "#7F1D1D20" : "#FEE2E220",
    errorBorder: dark ? "#F8717140" : "#FCA5A540",
  };

  const card2 = {
    background: C.card,
    border: `1px solid ${C.border}`,
    borderRadius: "16px",
    overflow: "hidden" as const,
  };
  const hd = {
    background: C.sectionHd,
    borderBottom: `1px solid ${C.border}`,
  };

  if (loadingPage) {
    return (
      <div style={{ background: C.page, minHeight: "100vh" }}>
        <AppNav />
        <div className="flex justify-center items-center py-32">
          <Loader2
            size={24}
            className="animate-spin"
            style={{ color: C.amber }}
          />
        </div>
      </div>
    );
  }

  if (pageError || (!onChain && !meta)) {
    return (
      <div style={{ background: C.page, minHeight: "100vh" }}>
        <AppNav />
        <div className="max-w-3xl mx-auto px-4 py-16 text-center">
          <p className="text-sm" style={{ color: C.error }}>
            {pageError || "Campaign not found."}
          </p>
          <Link
            href="/campaigns"
            className="text-sm mt-4 inline-block"
            style={{ color: C.amber }}
          >
            ← Back to My Campaigns
          </Link>
        </div>
      </div>
    );
  }

  if (!isCreator) {
    return (
      <div style={{ background: C.page, minHeight: "100vh" }}>
        <AppNav />
        <div className="max-w-md mx-auto px-4 py-24 text-center">
          <div
            className="w-12 h-12 rounded-full mx-auto mb-4 flex items-center justify-center"
            style={{ background: C.amberBg }}
          >
            <Ban size={22} style={{ color: C.amber }} />
          </div>
          <h2 className="text-base font-bold mb-2" style={{ color: C.text }}>
            Creator access only
          </h2>
          <p className="text-sm mb-6" style={{ color: C.textMuted }}>
            {authenticated
              ? "This AI Judge dashboard is only accessible to the creator account that launched this campaign."
              : "Sign in with the creator account that launched this campaign to manage AI judging and payouts."}
          </p>
          {!authenticated ? (
            <button
              type="button"
              onClick={onSignIn}
              className="text-sm px-6 py-2.5 rounded-full font-semibold cursor-pointer"
              style={{ background: C.amber, color: "#FFF8F0" }}
            >
              Sign In
            </button>
          ) : (
            <Link
              href="/quests"
              className="text-sm px-5 py-2.5 rounded-full inline-block font-semibold"
              style={{ background: C.amber, color: "#FFF8F0" }}
            >
              Browse Quests
            </Link>
          )}
        </div>
      </div>
    );
  }

  const maxParticipants = onChain?.max_participants ?? 100;
  const fillPct =
    maxParticipants > 0
      ? Math.min(100, Math.round((submissions.length / maxParticipants) * 100))
      : 0;
  const approvedCount = submissions.filter(isEffectivelyApproved).length;

  const displayStatus = isDistributed
    ? "distributed"
    : isCancelled
      ? "cancelled"
      : onChain && nowSec > onChain.ends_at
        ? "ended"
        : submissions.length >= maxParticipants
          ? "filled"
          : "active";

  const catMeta = CATEGORY_META[category];
  const createTx = meta?.create_tx_hash ?? null;

  return (
    <div style={{ background: C.page, minHeight: "100vh" }}>
      <AppNav />

      <div className="max-w-5xl mx-auto px-4 py-8">
        {/* Top bar */}
        <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
          <Link
            href="/campaigns"
            className="flex items-center gap-1.5 text-sm transition-opacity hover:opacity-70"
            style={{ color: C.textMuted }}
          >
            <ArrowLeft size={14} /> My Campaigns
          </Link>

          <div className="flex items-center gap-2 flex-wrap">
            <Link
              href={`/campaigns/${campaignId}/live`}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-full transition-opacity hover:opacity-85"
              style={{
                background: C.sectionHd,
                border: `1px solid ${C.border}`,
                color: C.text,
              }}
            >
              <Radio size={13} style={{ color: C.amber }} /> Launch Live QR
              Studio
            </Link>
            <button
              type="button"
              onClick={handleRunVerifier}
              disabled={agentRunning || isDistributed}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-full transition-opacity hover:opacity-85 disabled:opacity-40 cursor-pointer"
              style={{
                background: C.greenBg,
                color: C.greenText,
                border: `1px solid ${C.greenBorder}`,
              }}
            >
              {agentRunning ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Bot size={13} />
              )}
              {agentRunning ? "Running AI Judge…" : "Run Verifier Agent"}
            </button>
            {!isDistributed && !isCancelled && (
              <button
                type="button"
                onClick={() => setShowDistributeModal(true)}
                disabled={approvedCount === 0}
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-full transition-opacity hover:opacity-85 disabled:opacity-40 cursor-pointer"
                style={{ background: C.amber, color: "#FFF8F0" }}
              >
                <Send size={12} /> Confirm &amp; Distribute Prizes
              </button>
            )}
          </div>
        </div>

        {/* Title + status */}
        <div className="flex items-start gap-3 mb-2 flex-wrap">
          <h1
            className="flex-1"
            style={{
              fontSize: "clamp(20px, 3vw, 28px)",
              fontWeight: 700,
              color: C.text,
              letterSpacing: "-0.02em",
            }}
          >
            {meta?.title || onChain?.title}
          </h1>
          <StatusPill status={displayStatus} />
        </div>
        <div className="flex items-center gap-2 mb-6 flex-wrap text-xs" style={{ color: C.textMuted }}>
          <span
            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full font-semibold"
            style={{
              background: C.amberBg,
              color: C.amber,
              border: `1px solid ${C.amberBorder}`,
            }}
          >
            {catMeta.icon} {catMeta.label}
          </span>
          <span>Campaign #{campaignId}</span>
          {meta?.org_name && <span>· {meta.org_name}</span>}
          <span>· {PAYOUT_LABELS[payoutMode]}</span>
          {onChain && <span>· created {DATE(onChain.created_at)}</span>}
        </div>

        {/* Settled banner */}
        {isDistributed && (
          <div
            className="mb-6 rounded-2xl p-4 flex items-center justify-between gap-3 flex-wrap"
            style={{
              background: C.greenBg,
              border: `1px solid ${C.greenBorder}`,
            }}
          >
            <div className="flex items-center gap-2.5">
              <CheckCircle2 size={18} style={{ color: C.greenText }} />
              <div>
                <p
                  className="text-sm font-semibold"
                  style={{ color: C.greenText }}
                >
                  Payouts Settled on Stellar Soroban
                </p>
                <p className="text-xs" style={{ color: C.textMed }}>
                  Verified winners have received their XLM payouts on-chain.
                </p>
              </div>
            </div>
            {distributeTx && (
              <a
                href={stellarTxUrl(distributeTx)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg"
                style={{ background: C.amber, color: "#FFF8F0" }}
              >
                <ExternalLink size={12} /> View Settlement Tx
              </a>
            )}
          </div>
        )}

        {/* IRL Check-in Code Card */}
        {category === "irl" && (
          <div className="mb-6" style={card2}>
            <div
              className="px-5 py-3.5 flex items-center justify-between gap-3"
              style={hd}
            >
              <div className="flex items-center gap-2">
                <QrCode size={14} style={{ color: C.amber }} />
                <p
                  className="text-xs font-bold uppercase tracking-wider"
                  style={{ color: C.textMuted }}
                >
                  IRL Event Check-In Code &amp; QR
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowQrPreview((v) => !v)}
                className="text-xs font-semibold px-2.5 py-1 rounded-lg cursor-pointer"
                style={{
                  background: C.amberBg,
                  color: C.amber,
                  border: `1px solid ${C.amberBorder}`,
                }}
              >
                {showQrPreview ? "Hide QR" : "Preview QR"}
              </button>
            </div>
            <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="text-xs mb-1" style={{ color: C.textMuted }}>
                  Venue: {meta?.irl_location || "Live Event"}
                </p>
                <div className="flex items-center gap-3">
                  <span
                    className="text-xl font-mono font-bold tracking-widest"
                    style={{ color: C.text }}
                  >
                    {checkinCode || "Loading…"}
                  </span>
                  {checkinCode && <CopyButton text={checkinCode} C={C} />}
                </div>
                <p className="text-xs mt-1" style={{ color: C.textMuted }}>
                  Opening{" "}
                  <Link
                    href={`/campaigns/${campaignId}/live`}
                    className="underline"
                    style={{ color: C.amber }}
                  >
                    Live QR Studio
                  </Link>{" "}
                  automatically embeds this code in the scannable QR.
                </p>
              </div>
              {showQrPreview && (
                <div className="shrink-0">
                  <QrCodeCard
                    url={qrUrl}
                    size={160}
                    dark={dark}
                    filename={`questa-campaign-${campaignId}-qr.png`}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {/* Stats Row */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
          {[
            {
              icon: <Coins size={15} />,
              label: "Escrow Pool",
              val: `${poolXlm.toFixed(2)} XLM`,
            },
            {
              icon: <Users size={15} />,
              label: "Submissions",
              val: `${submissions.length} / ${maxParticipants}`,
            },
            {
              icon: <CheckCircle2 size={15} />,
              label: "Verified Winners",
              val: `${approvedCount} approved`,
            },
            {
              icon: <Clock size={15} />,
              label: "Ends",
              val: onChain ? DATE(onChain.ends_at) : "—",
            },
          ].map(({ icon, label, val }) => (
            <div key={label} className="rounded-2xl p-4" style={card2}>
              <div
                className="flex items-center gap-1.5 mb-2"
                style={{ color: C.textMuted }}
              >
                {icon}
                <span className="text-xs">{label}</span>
              </div>
              <p className="text-sm font-bold" style={{ color: C.text }}>
                {val}
              </p>
            </div>
          ))}
        </div>

        {/* Campaign Info + Escrow Status */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
          <div style={card2}>
            <div className="px-5 py-3.5 flex items-center gap-2" style={hd}>
              <FileText size={13} style={{ color: C.textMuted }} />
              <p
                className="text-xs font-bold uppercase tracking-wider"
                style={{ color: C.textMuted }}
              >
                Campaign Info
              </p>
            </div>
            <div className="px-5 py-4 space-y-3">
              <p
                className="text-sm leading-relaxed whitespace-pre-line"
                style={{ color: C.text }}
              >
                {meta?.description || "No description provided."}
              </p>
              <div className="grid grid-cols-2 gap-3 pt-2">
                <div>
                  <p className="text-xs mb-0.5" style={{ color: C.textMuted }}>
                    Creator
                  </p>
                  <a
                    href={stellarAccountUrl(creatorAddress)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-mono hover:underline"
                    style={{ color: C.amber }}
                  >
                    {SHORT(creatorAddress)}
                  </a>
                </div>
                <div>
                  <p className="text-xs mb-0.5" style={{ color: C.textMuted }}>
                    Vault Contract
                  </p>
                  <a
                    href={stellarAccountUrl(getVaultContractId())}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-mono hover:underline"
                    style={{ color: C.amber }}
                  >
                    {SHORT(getVaultContractId())}
                  </a>
                </div>
              </div>
              {createTx && (
                <div className="flex items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: C.border }}>
                  <span className="text-xs" style={{ color: C.textMuted }}>
                    Escrow Tx
                  </span>
                  <a
                    href={stellarTxUrl(createTx)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold"
                    style={{ color: C.amber }}
                  >
                    {SHORT(createTx)} <ExternalLink size={11} />
                  </a>
                </div>
              )}
            </div>
          </div>

          <div style={card2}>
            <div className="px-5 py-3.5 flex items-center gap-2" style={hd}>
              <BarChart2 size={13} style={{ color: C.textMuted }} />
              <p
                className="text-xs font-bold uppercase tracking-wider"
                style={{ color: C.textMuted }}
              >
                Soroban Escrow Status
              </p>
            </div>
            <div className="px-5 py-4 space-y-3">
              {[
                {
                  label: "Reward Pool Escrowed",
                  val: `${poolXlm.toFixed(2)} XLM`,
                  highlight: true,
                },
                {
                  label: "Platform Fee",
                  val: "0 XLM (0%)",
                  highlight: false,
                },
                {
                  label: "Payout Mode",
                  val: PAYOUT_LABELS[payoutMode],
                  highlight: false,
                },
              ].map(({ label, val, highlight }) => (
                <div key={label} className="flex items-center justify-between">
                  <span className="text-xs" style={{ color: C.textMuted }}>
                    {label}
                  </span>
                  <span
                    className="text-xs font-semibold"
                    style={{ color: highlight ? C.amber : C.textMed }}
                  >
                    {val}
                  </span>
                </div>
              ))}

              <div
                className="pt-2 border-t"
                style={{ borderColor: C.border }}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs" style={{ color: C.textMuted }}>
                    Participant fill
                  </span>
                  <span
                    className="text-xs font-semibold"
                    style={{ color: C.amber }}
                  >
                    {fillPct}%
                  </span>
                </div>
                <div
                  className="h-1.5 rounded-full"
                  style={{ background: C.border }}
                >
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${fillPct}%`, background: C.amber }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Copilot Insights */}
        <div className="mb-6" style={card2}>
          <div
            className="px-5 py-3.5 flex items-center justify-between"
            style={hd}
          >
            <div className="flex items-center gap-2">
              <Sparkles size={13} style={{ color: "#8B5CF6" }} />
              <p
                className="text-xs font-bold uppercase tracking-wider"
                style={{ color: C.textMuted }}
              >
                Copilot Insights (Stellar XLM)
              </p>
            </div>
            <button
              type="button"
              onClick={handleLoadInsights}
              disabled={loadingInsights}
              className="text-xs flex items-center gap-1.5 px-3 py-1 rounded-lg transition-opacity hover:opacity-75 disabled:opacity-40 cursor-pointer"
              style={{
                background: "#8B5CF620",
                color: "#8B5CF6",
                border: "1px solid #8B5CF640",
              }}
            >
              {loadingInsights ? (
                <Loader2 size={10} className="animate-spin" />
              ) : (
                <RefreshCw size={10} />
              )}
              {insights ? "Refresh" : "Analyze"}
            </button>
          </div>

          {insights ? (
            <div className="px-5 py-4 space-y-4">
              <div className="flex flex-wrap gap-3">
                <div
                  className="rounded-xl px-3 py-2 flex items-center gap-2"
                  style={{
                    background:
                      insights.sentiment === "strong"
                        ? "#4ADE8018"
                        : insights.sentiment === "weak"
                          ? "#F8717118"
                          : "#FCD34D18",
                    border: `1px solid ${
                      insights.sentiment === "strong"
                        ? "#4ADE8040"
                        : insights.sentiment === "weak"
                          ? "#F8717140"
                          : "#FCD34D40"
                    }`,
                    color:
                      insights.sentiment === "strong"
                        ? "#4ADE80"
                        : insights.sentiment === "weak"
                          ? "#F87171"
                          : "#FCD34D",
                  }}
                >
                  <TrendingUp size={12} />
                  <span className="text-xs font-semibold">
                    {insights.sentiment_label}
                  </span>
                </div>
                <div
                  className="rounded-xl px-3 py-2 flex items-center gap-2"
                  style={{
                    background: "#60A5FA18",
                    border: "1px solid #60A5FA40",
                    color: "#60A5FA",
                  }}
                >
                  <span className="text-xs">
                    {insights.participation_rate}% filled · {insights.velocity}{" "}
                    velocity
                  </span>
                </div>
              </div>
              <div
                className="rounded-xl p-3"
                style={{ background: C.sectionHd }}
              >
                <p
                  className="text-xs font-semibold mb-1"
                  style={{ color: C.text }}
                >
                  Top recommendation
                </p>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: C.textMuted }}
                >
                  {insights.top_recommendation}
                </p>
              </div>
              {insights.additional_tips?.length > 0 && (
                <div className="space-y-1.5">
                  {insights.additional_tips.map((tip, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <span style={{ color: C.amber }}>·</span>
                      <p
                        className="text-xs leading-relaxed"
                        style={{ color: C.textMuted }}
                      >
                        {tip}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="px-5 py-6 text-center">
              <Sparkles
                size={18}
                className="mx-auto mb-2 opacity-40"
                style={{ color: "#8B5CF6" }}
              />
              <p className="text-xs" style={{ color: C.textMuted }}>
                Click Analyze for AI insights on participation velocity,
                diversity, and XLM pool efficiency.
              </p>
            </div>
          )}
        </div>

        {/* Participants / AI Judge Submissions Table */}
        <div style={card2}>
          <div
            className="px-5 py-3.5 flex items-center justify-between gap-2 flex-wrap"
            style={hd}
          >
            <div className="flex items-center gap-2">
              <Trophy size={14} style={{ color: C.amber }} />
              <p
                className="text-xs font-bold uppercase tracking-wider"
                style={{ color: C.textMuted }}
              >
                {isRankedCategory
                  ? "AI Judge Leaderboard & Submissions"
                  : "Submissions & AI Verification"}
              </p>
            </div>
            <span
              className="text-xs px-2.5 py-0.5 rounded-full font-semibold"
              style={{
                background: C.amberBg,
                color: C.amber,
                border: `1px solid ${C.amberBorder}`,
              }}
            >
              {submissions.length} submitted · {approvedCount} verified
            </span>
          </div>

          {sortedSubmissions.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <Users
                size={24}
                className="mx-auto mb-3"
                style={{ color: C.textMuted }}
              />
              <p
                className="text-sm font-medium mb-1"
                style={{ color: C.text }}
              >
                No submissions yet
              </p>
              <p className="text-xs" style={{ color: C.textMuted }}>
                Share the quest link or open the Live QR Studio so participants
                can submit proof.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                    {[
                      ...(isRankedCategory ? ["#"] : []),
                      "Participant",
                      "Proof",
                      "AI Verdict & Rubric",
                      "Creator Override",
                      "XLM Payout",
                    ].map((h) => (
                      <th
                        key={h}
                        className="px-4 py-3 text-left text-xs font-semibold whitespace-nowrap"
                        style={{ color: C.textMuted, background: C.sectionHd }}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sortedSubmissions.map((sub, idx) => {
                    const effectiveVerdict =
                      sub.creator_override === "approved"
                        ? "approve"
                        : sub.creator_override === "rejected"
                          ? "reject"
                          : sub.agent_verdict || "pending";

                    const vColor =
                      effectiveVerdict === "approve"
                        ? "#4ADE80"
                        : effectiveVerdict === "reject"
                          ? "#F87171"
                          : "#FCD34D";

                    const settledXlm =
                      sub.payout_stroops != null
                        ? stroopsToXlm(sub.payout_stroops)
                        : payoutByWallet.get(sub.wallet_address) ?? null;

                    const previewMatch = previewRows.find(
                      (r) => r.wallet === sub.wallet_address,
                    );

                    const rubricEntries = sub.rubric_scores
                      ? Object.entries(sub.rubric_scores)
                      : [];

                    return (
                      <tr
                        key={sub.id}
                        style={{ borderBottom: `1px solid ${C.border}` }}
                      >
                        {isRankedCategory && (
                          <td className="px-4 py-3.5 align-top">
                            <span
                              className="inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold"
                              style={{
                                background:
                                  idx === 0
                                    ? "#B9752B"
                                    : idx === 1
                                      ? "#B9752B44"
                                      : C.sectionHd,
                                color: idx === 0 ? "#FFF8F0" : C.text,
                              }}
                            >
                              {sub.override_rank ?? idx + 1}
                            </span>
                          </td>
                        )}

                        {/* Participant */}
                        <td className="px-4 py-3.5 align-top">
                          {displayNames[sub.wallet_address] && (
                            <p
                              className="text-xs font-semibold mb-0.5"
                              style={{ color: C.text }}
                            >
                              {displayNames[sub.wallet_address]}
                            </p>
                          )}
                          <a
                            href={stellarAccountUrl(sub.wallet_address)}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs font-mono hover:underline"
                            style={{ color: C.textMuted }}
                          >
                            {SHORT(sub.wallet_address)}
                          </a>
                          <p
                            className="text-[10px] mt-0.5"
                            style={{ color: C.textMuted }}
                          >
                            {new Date(sub.submitted_at).toLocaleString()}
                          </p>
                        </td>

                        {/* Proof */}
                        <td className="px-4 py-3.5 align-top">
                          <div className="space-y-1.5 max-w-[200px]">
                            {sub.post_url && (
                              <a
                                href={sub.post_url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium hover:opacity-75"
                                style={{ color: C.amber }}
                              >
                                <ExternalLink size={11} /> View Post / Entry
                              </a>
                            )}
                            {sub.repo_url && (
                              <a
                                href={sub.repo_url}
                                target="_blank"
                                rel="noreferrer"
                                className="flex items-center gap-1 text-xs font-medium hover:opacity-75"
                                style={{ color: C.amber }}
                              >
                                <GitBranch size={11} /> GitHub Repo
                              </a>
                            )}
                            {sub.demo_url && (
                              <a
                                href={sub.demo_url}
                                target="_blank"
                                rel="noreferrer"
                                className="flex items-center gap-1 text-xs font-medium hover:opacity-75"
                                style={{ color: C.greenText }}
                              >
                                <Globe size={11} /> Live Demo
                              </a>
                            )}
                            {sub.pitch_text && (
                              <p
                                className="text-[11px] line-clamp-2"
                                style={{ color: C.textMuted }}
                              >
                                {sub.pitch_text}
                              </p>
                            )}
                            {sub.checkin_verified && (
                              <span
                                className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-semibold"
                                style={{
                                  background: C.greenBg,
                                  color: C.greenText,
                                }}
                              >
                                <CheckCircle2 size={10} /> Check-in ✓
                              </span>
                            )}
                            {sub.photo_url && (
                              <a
                                href={sub.photo_url}
                                target="_blank"
                                rel="noreferrer"
                                className="block"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={sub.photo_url}
                                  alt="IRL photo proof"
                                  className="w-16 h-12 object-cover rounded-lg border"
                                  style={{ borderColor: C.border }}
                                />
                              </a>
                            )}
                            {!sub.post_url &&
                              !sub.repo_url &&
                              !sub.demo_url &&
                              !sub.photo_url &&
                              !sub.checkin_verified && (
                                <span
                                  className="text-xs flex items-center gap-1"
                                  style={{ color: C.textMuted }}
                                >
                                  <Camera size={11} /> {sub.proof_type}
                                </span>
                              )}
                          </div>
                        </td>

                        {/* AI Verdict & Rubric */}
                        <td className="px-4 py-3.5 align-top">
                          <div className="space-y-1.5 max-w-[260px]">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {effectiveVerdict === "approve" ? (
                                <ThumbsUp size={11} style={{ color: vColor }} />
                              ) : effectiveVerdict === "reject" ? (
                                <ThumbsDown
                                  size={11}
                                  style={{ color: vColor }}
                                />
                              ) : (
                                <Flag size={11} style={{ color: vColor }} />
                              )}
                              <span
                                className="text-xs font-semibold capitalize"
                                style={{ color: vColor }}
                              >
                                {effectiveVerdict.replace("_", " ")}
                              </span>
                              {sub.agent_score !== null &&
                                sub.agent_score !== undefined && (
                                  <span
                                    className="text-[11px] font-bold px-1.5 py-0.5 rounded"
                                    style={{
                                      background: C.sectionHd,
                                      color: C.text,
                                    }}
                                  >
                                    {Math.round(sub.agent_score)}/100
                                  </span>
                                )}
                              {sub.creator_override && (
                                <span
                                  className="text-[10px] px-1.5 py-0.5 rounded"
                                  style={{
                                    background: C.amberBg,
                                    color: C.amber,
                                  }}
                                >
                                  override
                                </span>
                              )}
                            </div>

                            {/* Rubric scores breakdown */}
                            {rubricEntries.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {rubricEntries.map(([name, val]) => (
                                  <span
                                    key={name}
                                    className="text-[10px] px-1.5 py-0.5 rounded"
                                    style={{
                                      background: C.sectionHd,
                                      color: C.textMed,
                                    }}
                                    title={`${name}: ${val}/100`}
                                  >
                                    {name}: <strong>{val}</strong>
                                  </span>
                                ))}
                              </div>
                            )}

                            {/* Sybil / risk flags */}
                            {sub.agent_flags && sub.agent_flags.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {sub.agent_flags.map((flag) => (
                                  <span
                                    key={flag}
                                    className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded"
                                    style={{
                                      background: C.errorBg,
                                      color: C.error,
                                    }}
                                  >
                                    <ShieldAlert size={9} /> {flag}
                                  </span>
                                ))}
                              </div>
                            )}

                            {/* Full reasoning */}
                            {sub.agent_reasoning && (
                              <p
                                className="text-[11px] leading-snug"
                                style={{ color: C.textMuted }}
                              >
                                {sub.agent_reasoning}
                              </p>
                            )}
                          </div>
                        </td>

                        {/* Creator Override & Rank */}
                        <td className="px-4 py-3.5 align-top">
                          {isDistributed ? (
                            <span
                              className="text-xs"
                              style={{ color: C.textMuted }}
                            >
                              Locked
                            </span>
                          ) : (
                            <div className="flex flex-col gap-1.5">
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={overridingId === sub.id}
                                  onClick={() =>
                                    handleOverride(
                                      sub.id,
                                      "approved",
                                      sub.override_rank,
                                    )
                                  }
                                  className="text-[10px] font-semibold px-2 py-1 rounded transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
                                  style={{
                                    background:
                                      sub.creator_override === "approved"
                                        ? "#4ADE80"
                                        : "#4ADE8020",
                                    color:
                                      sub.creator_override === "approved"
                                        ? "#0D0A07"
                                        : "#4ADE80",
                                  }}
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={overridingId === sub.id}
                                  onClick={() =>
                                    handleOverride(sub.id, "rejected", null)
                                  }
                                  className="text-[10px] font-semibold px-2 py-1 rounded transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
                                  style={{
                                    background:
                                      sub.creator_override === "rejected"
                                        ? "#F87171"
                                        : "#F8717120",
                                    color:
                                      sub.creator_override === "rejected"
                                        ? "#0D0A07"
                                        : "#F87171",
                                  }}
                                >
                                  Reject
                                </button>
                              </div>

                              {payoutMode === "ranked_tiers" && (
                                <select
                                  aria-label="Override rank"
                                  disabled={overridingId === sub.id}
                                  value={sub.override_rank ?? ""}
                                  onChange={(e) => {
                                    const val = e.target.value
                                      ? Number(e.target.value)
                                      : null;
                                    handleOverride(
                                      sub.id,
                                      val ? "approved" : sub.creator_override as "approved" | "rejected" | null,
                                      val,
                                    );
                                  }}
                                  className="text-[11px] rounded px-2 py-1 focus:outline-none"
                                  style={{
                                    background: C.sectionHd,
                                    border: `1px solid ${C.border}`,
                                    color: C.text,
                                  }}
                                >
                                  <option value="">Auto Rank</option>
                                  {(meta?.prize_tiers ?? [
                                    { rank: 1, label: "1st Place", pct: 50 },
                                    { rank: 2, label: "2nd Place", pct: 30 },
                                    { rank: 3, label: "3rd Place", pct: 20 },
                                  ]).map((t) => (
                                    <option key={t.rank} value={t.rank}>
                                      #{t.rank} ({t.label})
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Final XLM Payout */}
                        <td className="px-4 py-3.5 align-top whitespace-nowrap">
                          {settledXlm !== null && settledXlm > 0 ? (
                            <span
                              className="text-xs font-bold"
                              style={{ color: C.greenText }}
                            >
                              {settledXlm.toFixed(2)} XLM ✓
                            </span>
                          ) : previewMatch ? (
                            <span
                              className="text-xs font-semibold"
                              style={{ color: C.amber }}
                            >
                              ~{previewMatch.amountXlm.toFixed(2)} XLM
                            </span>
                          ) : (
                            <span
                              className="text-xs"
                              style={{ color: C.textMuted }}
                            >
                              —
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Confirm & Distribute Prizes Modal */}
      {showDistributeModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(6px)" }}
        >
          <div
            className="rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl"
            style={{ background: C.card, border: `1px solid ${C.border}` }}
          >
            <div
              className="px-5 py-4 flex items-center justify-between"
              style={hd}
            >
              <div className="flex items-center gap-2">
                <Trophy size={16} style={{ color: C.amber }} />
                <p className="text-sm font-bold" style={{ color: C.text }}>
                  Confirm &amp; Distribute Prizes on Stellar
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowDistributeModal(false)}
                className="p-1 rounded-lg hover:opacity-70 cursor-pointer"
                style={{ color: C.textMuted }}
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-xs leading-relaxed" style={{ color: C.textMuted }}>
                Review the exact XLM payouts below. Clicking confirm triggers the
                Soroban <code className="font-mono">distribute_payouts</code>{" "}
                settlement and sends XLM directly to each winner&apos;s wallet
                in ~5 seconds.
              </p>

              <div
                className="rounded-xl overflow-hidden max-h-60 overflow-y-auto"
                style={{ border: `1px solid ${C.border}` }}
              >
                {previewRows.length === 0 ? (
                  <p
                    className="p-4 text-xs text-center"
                    style={{ color: C.error }}
                  >
                    No verified winners available to distribute.
                  </p>
                ) : (
                  previewRows.map((row) => (
                    <div
                      key={row.wallet}
                      className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                      style={{ borderBottom: `1px solid ${C.border}` }}
                    >
                      <div className="min-w-0">
                        <p
                          className="font-semibold truncate"
                          style={{ color: C.text }}
                        >
                          {row.displayName || SHORT(row.wallet)}
                        </p>
                        <p
                          className="text-[10px]"
                          style={{ color: C.textMuted }}
                        >
                          {row.rankLabel}
                          {row.score != null ? ` · AI ${Math.round(row.score)}/100` : ""}
                        </p>
                      </div>
                      <span
                        className="font-bold shrink-0"
                        style={{ color: C.amber }}
                      >
                        {row.amountXlm.toFixed(2)} XLM
                      </span>
                    </div>
                  ))
                )}
              </div>

              <div className="flex items-center justify-between text-xs pt-1">
                <span style={{ color: C.textMuted }}>
                  Total Payout ({previewRows.length} winner
                  {previewRows.length === 1 ? "" : "s"})
                </span>
                <span className="font-bold" style={{ color: C.text }}>
                  {previewRows
                    .reduce((acc, r) => acc + r.amountXlm, 0)
                    .toFixed(2)}{" "}
                  / {poolXlm.toFixed(2)} XLM
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDistributeModal(false)}
                  disabled={distributing}
                  className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
                  style={{
                    background: C.sectionHd,
                    color: C.textMed,
                    border: `1px solid ${C.border}`,
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleForceDistribute}
                  disabled={distributing || previewRows.length === 0}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full text-xs font-semibold transition-opacity hover:opacity-85 disabled:opacity-40 cursor-pointer"
                  style={{ background: C.amber, color: "#FFF8F0" }}
                >
                  {distributing ? (
                    <>
                      <Loader2 size={13} className="animate-spin" /> Settling on
                      Stellar…
                    </>
                  ) : (
                    <>
                      <Send size={12} /> Settle {previewRows.length} Payout
                      {previewRows.length === 1 ? "" : "s"}
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CampaignAdminWithPrivy({ campaignId }: { campaignId: number }) {
  const { login, getAccessToken } = usePrivy();
  return (
    <CampaignAdminContent
      campaignId={campaignId}
      onSignIn={() => login()}
      getAccessToken={getAccessToken}
    />
  );
}

export default function CampaignDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const campaignId = Number(id);

  if (!isPrivyConfigured) {
    return (
      <CampaignAdminContent
        campaignId={campaignId}
        onSignIn={() => {}}
        getAccessToken={async () => null}
      />
    );
  }
  return <CampaignAdminWithPrivy campaignId={campaignId} />;
}
