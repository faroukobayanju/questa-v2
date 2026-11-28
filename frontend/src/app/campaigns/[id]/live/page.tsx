"use client";

import { use, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePrivy } from "@privy-io/react-auth";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Code2,
  Coins,
  ExternalLink,
  MapPin,
  Maximize2,
  Minimize2,
  Palette,
  QrCode,
  Sparkles,
  Trophy,
  Users,
  Zap,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import QrCodeCard from "@/components/QrCodeCard";
import { isPrivyConfigured } from "@/components/Providers";
import { useAuthStore } from "@/store/auth";
import {
  queryVaultCampaign,
  queryVaultPayouts,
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
  type SubmissionWithVerdict,
} from "@/lib/supabase";

const SHORT = (s: string) =>
  s.length > 12 ? `${s.slice(0, 5)}…${s.slice(-4)}` : s;

const CATEGORY_META: Record<
  CampaignCategory,
  { label: string; icon: React.ReactNode }
> = {
  social: { label: "Social Quest", icon: <Zap size={13} /> },
  hackathon: { label: "Hackathon", icon: <Code2 size={13} /> },
  contest: { label: "Creative Contest", icon: <Palette size={13} /> },
  irl: { label: "IRL Event Bounty", icon: <MapPin size={13} /> },
};

function formatCountdown(endsAtSec: number, nowMs: number): string {
  if (!endsAtSec) return "LIVE";
  const diffSec = Math.max(0, endsAtSec - Math.floor(nowMs / 1000));
  if (diffSec === 0) return "ENDED";
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (days > 0) return `${days}d ${pad(hours)}h ${pad(mins)}m`;
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}

function isApproved(sub: SubmissionWithVerdict): boolean {
  if (sub.creator_override === "approved") return true;
  if (sub.creator_override === "rejected") return false;
  return sub.agent_verdict === "approve" || sub.verified;
}

function LiveStudioContent({
  campaignId,
  getAccessToken,
}: {
  campaignId: number;
  getAccessToken: () => Promise<string | null>;
}) {
  const { stellarAddress } = useAuthStore();

  const [onChain, setOnChain] = useState<OnChainCampaign | null>(null);
  const [meta, setMeta] = useState<CampaignRow | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionWithVerdict[]>([]);
  const [payouts, setPayouts] = useState<OnChainPayoutRecord[]>([]);
  const [displayNames, setDisplayNames] = useState<
    Record<string, string | null>
  >({});
  const [checkinCode, setCheckinCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Live 1-second countdown ticker
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Track browser fullscreen state
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen unsupported or blocked
    }
  };

  // Poll live campaign state + submissions every 5 seconds
  const refreshLive = useCallback(async () => {
    if (!campaignId || Number.isNaN(campaignId)) return;
    try {
      const [oc, dbMeta, subs, ocPayouts] = await Promise.all([
        queryVaultCampaign(campaignId).catch(() => null),
        getCampaign(campaignId).catch(() => null),
        getCampaignSubmissions(campaignId).catch(
          () => [] as SubmissionWithVerdict[],
        ),
        queryVaultPayouts(campaignId).catch(() => [] as OnChainPayoutRecord[]),
      ]);
      if (oc) setOnChain(oc);
      if (dbMeta) setMeta(dbMeta);
      setSubmissions(subs);
      setPayouts(ocPayouts);

      const wallets = Array.from(new Set(subs.map((s) => s.wallet_address)));
      if (wallets.length > 0) {
        const names = await getDisplayNames(wallets);
        setDisplayNames(names);
      }
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    refreshLive();
    const timer = setInterval(refreshLive, 5000);
    return () => clearInterval(timer);
  }, [refreshLive]);

  const creatorAddress = onChain?.creator || meta?.creator_wallet || "";
  const isCreator = Boolean(
    stellarAddress && creatorAddress && stellarAddress === creatorAddress,
  );

  // Automatically embed IRL check-in code in QR when viewed by signed-in creator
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

  const appOrigin =
    typeof window !== "undefined"
      ? window.location.origin
      : process.env.NEXT_PUBLIC_APP_URL || "https://questa.xyz";

  const joinUrl = checkinCode
    ? `${appOrigin}/quests/${campaignId}?checkin=${encodeURIComponent(checkinCode)}`
    : `${appOrigin}/quests/${campaignId}`;

  const shortDisplayUrl = `${appOrigin.replace(/^https?:\/\//, "")}/quests/${campaignId}`;

  const category: CampaignCategory =
    meta?.category ??
    (["social", "hackathon", "contest", "irl"].includes(
      onChain?.category ?? "",
    )
      ? (onChain!.category as CampaignCategory)
      : "social");

  const catMeta = CATEGORY_META[category];
  const poolXlm = onChain ? stroopsToXlm(onChain.reward_pool) : 0;
  const isDistributed =
    onChain?.status === "Distributed" || Boolean(meta?.distribute_tx_hash);
  const distributeTx = meta?.distribute_tx_hash ?? null;

  const payoutByWallet = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of payouts) {
      map.set(p.recipient, stroopsToXlm(p.amount));
    }
    return map;
  }, [payouts]);

  const leaderboard = useMemo(() => {
    return [...submissions].sort((a, b) => {
      const aRank = a.override_rank ?? null;
      const bRank = b.override_rank ?? null;
      if (aRank !== null && bRank !== null && aRank !== bRank) {
        return aRank - bRank;
      }
      if (aRank !== null) return -1;
      if (bRank !== null) return 1;
      const aScore = a.agent_score ?? -1;
      const bScore = b.agent_score ?? -1;
      if (aScore !== bScore) return bScore - aScore;
      return b.submitted_at.localeCompare(a.submitted_at);
    });
  }, [submissions]);

  const verifiedCount = submissions.filter(isApproved).length;

  if (loading) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ background: "#0D0A07", color: "#F5F0E8" }}
      >
        <Loader2 size={28} className="animate-spin" style={{ color: "#B9752B" }} />
      </div>
    );
  }

  return (
    <div
      className="min-h-screen relative overflow-x-hidden flex flex-col"
      style={{
        background:
          "radial-gradient(circle at 18% 12%, #2B1A0A 0%, #0D0A07 48%, #090705 100%)",
        color: "#F5F0E8",
        fontFamily: "var(--font-outfit), system-ui, sans-serif",
      }}
    >
      {/* Top Projector Header */}
      <header
        className="px-6 lg:px-10 py-5 flex items-center justify-between gap-4 flex-wrap"
        style={{ borderBottom: "1px solid rgba(245, 240, 232, 0.08)" }}
      >
        <div className="flex items-center gap-3 flex-wrap">
          <Link
            href={isCreator ? `/campaigns/${campaignId}` : `/quests/${campaignId}`}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full transition-opacity hover:opacity-80"
            style={{
              background: "rgba(255,255,255,0.06)",
              border: "1px solid rgba(255,255,255,0.10)",
              color: "#B8A990",
            }}
          >
            <ArrowLeft size={13} /> Exit Studio
          </Link>

          <span
            className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-widest px-3 py-1.5 rounded-full"
            style={{
              background: "#B9752B24",
              border: "1px solid #B9752B55",
              color: "#F0B673",
            }}
          >
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            QUESTA v2 LIVE
          </span>

          <span
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full"
            style={{
              background: "#ADC6A31F",
              border: "1px solid #ADC6A345",
              color: "#ADC6A3",
            }}
          >
            {catMeta.icon} {catMeta.label}
          </span>

          {meta?.irl_location && (
            <span
              className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded-full"
              style={{
                background: "rgba(255,255,255,0.05)",
                color: "#D5CABD",
              }}
            >
              <MapPin size={12} style={{ color: "#B9752B" }} />{" "}
              {meta.irl_location}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={toggleFullscreen}
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full transition-opacity hover:opacity-80 cursor-pointer"
          style={{
            background: "rgba(255,255,255,0.06)",
            border: "1px solid rgba(255,255,255,0.10)",
            color: "#D5CABD",
          }}
        >
          {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          {isFullscreen ? "Exit Fullscreen" : "Projector Fullscreen"}
        </button>
      </header>

      {/* Main Hero Banner */}
      <div className="px-6 lg:px-10 pt-6 pb-4 flex flex-col lg:flex-row lg:items-end justify-between gap-6">
        <div className="max-w-3xl">
          {meta?.org_name && (
            <p
              className="text-xs font-bold uppercase tracking-widest mb-1.5"
              style={{ color: "#B9752B" }}
            >
              Hosted by {meta.org_name}
            </p>
          )}
          <h1
            className="font-bold leading-tight"
            style={{
              fontSize: "clamp(28px, 4vw, 48px)",
              letterSpacing: "-0.03em",
              color: "#F5F0E8",
            }}
          >
            {meta?.title || onChain?.title || `Campaign #${campaignId}`}
          </h1>
        </div>

        {/* Huge Prize Pool & Countdown */}
        <div className="flex items-stretch gap-4 flex-wrap shrink-0">
          <div
            className="rounded-2xl px-6 py-4 flex flex-col justify-center"
            style={{
              background: "linear-gradient(135deg, #B9752B28, #B9752B10)",
              border: "1px solid #B9752B66",
            }}
          >
            <span
              className="text-[11px] font-bold uppercase tracking-widest flex items-center gap-1.5"
              style={{ color: "#F0B673" }}
            >
              <Coins size={13} /> Stellar Escrow Pool
            </span>
            <span
              className="font-bold leading-none mt-1"
              style={{
                fontSize: "clamp(28px, 3.2vw, 42px)",
                color: "#FFF8F0",
                letterSpacing: "-0.02em",
              }}
            >
              {poolXlm.toLocaleString(undefined, {
                maximumFractionDigits: 2,
              })}{" "}
              <span style={{ color: "#B9752B" }}>XLM</span>
            </span>
          </div>

          <div
            className="rounded-2xl px-6 py-4 flex flex-col justify-center"
            style={{
              background: "rgba(255,255,255,0.04)",
              border: "1px solid rgba(255,255,255,0.10)",
            }}
          >
            <span
              className="text-[11px] font-bold uppercase tracking-widest flex items-center gap-1.5"
              style={{ color: "#B8A990" }}
            >
              <Clock size={13} />{" "}
              {isDistributed ? "Status" : "Time Remaining"}
            </span>
            <span
              className="font-mono font-bold leading-none mt-1"
              style={{
                fontSize: "clamp(24px, 2.8vw, 36px)",
                color: isDistributed ? "#7DB573" : "#F5F0E8",
              }}
            >
              {isDistributed
                ? "SETTLED"
                : formatCountdown(onChain?.ends_at ?? 0, nowMs)}
            </span>
          </div>
        </div>
      </div>

      {/* Celebratory Settled Banner */}
      {isDistributed && (
        <div className="px-6 lg:px-10 pb-4">
          <div
            className="rounded-2xl px-6 py-4 flex items-center justify-between gap-4 flex-wrap animate-pulse"
            style={{
              background:
                "linear-gradient(90deg, rgba(173,198,163,0.22), rgba(185,117,43,0.22))",
              border: "1.5px solid #ADC6A388",
              animationDuration: "3.5s",
            }}
          >
            <div className="flex items-center gap-3">
              <div
                className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
                style={{ background: "#ADC6A333", color: "#ADC6A3" }}
              >
                <ShieldCheck size={22} />
              </div>
              <div>
                <p className="text-base font-bold" style={{ color: "#F5F0E8" }}>
                  Payout Settled on Stellar Soroban!
                </p>
                <p className="text-xs" style={{ color: "#D5CABD" }}>
                  Verified winners have been paid in XLM with 0% platform fee.
                </p>
              </div>
            </div>
            {distributeTx && (
              <a
                href={stellarTxUrl(distributeTx)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-bold transition-opacity hover:opacity-85"
                style={{ background: "#B9752B", color: "#FFF8F0" }}
              >
                <ExternalLink size={15} /> Verify on Stellar Expert
              </a>
            )}
          </div>
        </div>
      )}

      {/* Main Split Grid */}
      <main className="flex-1 px-6 lg:px-10 py-4 pb-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* LEFT: Huge QR Code + 3-step visual instructions */}
        <section className="lg:col-span-5 flex flex-col gap-5">
          <QrCodeCard
            url={joinUrl}
            size={300}
            dark={true}
            title={
              checkinCode
                ? "Scan to Check In & Submit Proof"
                : "Scan to Join Quest & Earn XLM"
            }
            subtitle={shortDisplayUrl}
            filename={`questa-live-campaign-${campaignId}.png`}
            className="w-full"
          />

          {checkinCode && (
            <div
              className="rounded-2xl px-5 py-3 flex items-center justify-between gap-3"
              style={{
                background: "#B9752B1E",
                border: "1px solid #B9752B55",
              }}
            >
              <div className="flex items-center gap-2">
                <QrCode size={16} style={{ color: "#F0B673" }} />
                <span className="text-xs font-semibold" style={{ color: "#D5CABD" }}>
                  Check-In Code Auto-Embedded
                </span>
              </div>
              <span
                className="text-base font-mono font-bold tracking-widest"
                style={{ color: "#FFF8F0" }}
              >
                {checkinCode}
              </span>
            </div>
          )}

          {/* 3-Step Visual Instructions */}
          <div className="grid grid-cols-3 gap-3">
            {[
              {
                num: "1",
                title: "Scan QR",
                sub: "Point your phone camera",
              },
              {
                num: "2",
                title: "Sign in with Gmail",
                sub: "Zero seed phrases",
              },
              {
                num: "3",
                title: "Earn XLM in 5s",
                sub: "AI verified on Stellar",
              },
            ].map((s) => (
              <div
                key={s.num}
                className="rounded-2xl p-3.5 text-center"
                style={{
                  background: "rgba(255,255,255,0.04)",
                  border: "1px solid rgba(255,255,255,0.08)",
                }}
              >
                <div
                  className="w-7 h-7 rounded-full mx-auto mb-2 flex items-center justify-center text-xs font-bold"
                  style={{ background: "#B9752B", color: "#FFF8F0" }}
                >
                  {s.num}
                </div>
                <p className="text-xs font-bold" style={{ color: "#F5F0E8" }}>
                  {s.title}
                </p>
                <p
                  className="text-[11px] mt-0.5"
                  style={{ color: "#B8A990" }}
                >
                  {s.sub}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* RIGHT: Auto-refreshing Live AI Leaderboard & Feed */}
        <section
          className="lg:col-span-7 rounded-3xl overflow-hidden flex flex-col"
          style={{
            background: "rgba(22, 18, 16, 0.92)",
            border: "1px solid rgba(245, 240, 232, 0.10)",
          }}
        >
          {/* Live Counters Header */}
          <div
            className="px-6 py-4 flex items-center justify-between gap-4 flex-wrap"
            style={{
              background: "rgba(28, 21, 16, 0.9)",
              borderBottom: "1px solid rgba(245, 240, 232, 0.08)",
            }}
          >
            <div className="flex items-center gap-2.5">
              <Trophy size={18} style={{ color: "#B9752B" }} />
              <h2 className="text-base font-bold" style={{ color: "#F5F0E8" }}>
                Live AI Leaderboard &amp; Submissions
              </h2>
            </div>

            <div className="flex items-center gap-3">
              <span
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full"
                style={{
                  background: "rgba(255,255,255,0.06)",
                  color: "#F5F0E8",
                }}
              >
                <Users size={12} style={{ color: "#B9752B" }} />{" "}
                {submissions.length} Submitted
              </span>
              <span
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full"
                style={{
                  background: "#ADC6A324",
                  color: "#ADC6A3",
                  border: "1px solid #ADC6A344",
                }}
              >
                <CheckCircle2 size={12} /> {verifiedCount} Verified
              </span>
              <span
                className="text-[11px] hidden sm:inline-flex items-center gap-1"
                style={{ color: "#7A6855" }}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                Live 5s sync
              </span>
            </div>
          </div>

          {/* Leaderboard List */}
          <div className="p-5 space-y-3 min-h-[420px]">
            {leaderboard.length === 0 ? (
              <div className="h-[360px] flex flex-col items-center justify-center text-center gap-3">
                <div
                  className="w-14 h-14 rounded-full flex items-center justify-center"
                  style={{
                    background: "#B9752B1E",
                    border: "1px solid #B9752B44",
                  }}
                >
                  <Sparkles size={24} style={{ color: "#B9752B" }} />
                </div>
                <p
                  className="text-base font-semibold"
                  style={{ color: "#F5F0E8" }}
                >
                  Waiting for the first submission…
                </p>
                <p className="text-sm max-w-sm" style={{ color: "#B8A990" }}>
                  Scan the QR code on the left to submit proof. Entries appear
                  here automatically with live AI Judge scores!
                </p>
              </div>
            ) : (
              leaderboard.slice(0, 10).map((sub, idx) => {
                const approved = isApproved(sub);
                const rejected =
                  sub.creator_override === "rejected" ||
                  (!approved && sub.agent_verdict === "reject");
                const settledXlm =
                  sub.payout_stroops != null
                    ? stroopsToXlm(sub.payout_stroops)
                    : payoutByWallet.get(sub.wallet_address) ?? null;

                const statusLabel = approved
                  ? "Verified"
                  : rejected
                    ? "Rejected"
                    : sub.agent_verdict === "flag_for_human" ||
                        sub.agent_verdict === "flag"
                      ? "Flagged"
                      : "Judging…";

                const statusBg = approved
                  ? "#ADC6A328"
                  : rejected
                    ? "#F8717122"
                    : "#B9752B28";
                const statusColor = approved
                  ? "#ADC6A3"
                  : rejected
                    ? "#F87171"
                    : "#F0B673";

                return (
                  <div
                    key={sub.id}
                    className="rounded-2xl px-5 py-3.5 flex items-center justify-between gap-4 transition-all"
                    style={{
                      background:
                        idx === 0
                          ? "linear-gradient(90deg, rgba(185,117,43,0.18), rgba(255,255,255,0.03))"
                          : "rgba(255,255,255,0.03)",
                      border:
                        idx === 0
                          ? "1px solid #B9752B66"
                          : "1px solid rgba(255,255,255,0.07)",
                    }}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div
                        className="w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold shrink-0"
                        style={{
                          background:
                            idx === 0
                              ? "#B9752B"
                              : idx === 1
                                ? "#B9752B55"
                                : idx === 2
                                  ? "#B9752B33"
                                  : "rgba(255,255,255,0.08)",
                          color: idx < 3 ? "#FFF8F0" : "#B8A990",
                        }}
                      >
                        #{sub.override_rank ?? idx + 1}
                      </div>

                      <div className="min-w-0">
                        <p
                          className="text-sm font-bold truncate"
                          style={{ color: "#F5F0E8" }}
                        >
                          {displayNames[sub.wallet_address] ||
                            SHORT(sub.wallet_address)}
                        </p>
                        <p
                          className="text-xs font-mono truncate"
                          style={{ color: "#8C7A65" }}
                        >
                          {SHORT(sub.wallet_address)}
                          {sub.checkin_verified ? " · IRL Check-in ✓" : ""}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {sub.agent_score !== null &&
                        sub.agent_score !== undefined && (
                          <div className="text-right">
                            <p
                              className="text-base font-bold leading-none"
                              style={{ color: "#F5F0E8" }}
                            >
                              {Math.round(sub.agent_score)}
                              <span
                                className="text-xs font-normal"
                                style={{ color: "#8C7A65" }}
                              >
                                /100
                              </span>
                            </p>
                            <p
                              className="text-[10px]"
                              style={{ color: "#8C7A65" }}
                            >
                              AI Score
                            </p>
                          </div>
                        )}

                      <span
                        className="text-xs font-semibold px-3 py-1 rounded-full"
                        style={{ background: statusBg, color: statusColor }}
                      >
                        {statusLabel}
                      </span>

                      {settledXlm !== null && settledXlm > 0 && (
                        <span
                          className="text-sm font-bold px-3 py-1 rounded-full"
                          style={{
                            background: "#B9752B2A",
                            color: "#F0B673",
                            border: "1px solid #B9752B55",
                          }}
                        >
                          +{settledXlm.toFixed(1)} XLM
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

function LiveStudioWithPrivy({ campaignId }: { campaignId: number }) {
  const { getAccessToken } = usePrivy();
  return (
    <LiveStudioContent
      campaignId={campaignId}
      getAccessToken={getAccessToken}
    />
  );
}

export default function LiveQrStudioPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const campaignId = Number(id);

  if (!isPrivyConfigured) {
    return (
      <LiveStudioContent
        campaignId={campaignId}
        getAccessToken={async () => null}
      />
    );
  }
  return <LiveStudioWithPrivy campaignId={campaignId} />;
}
