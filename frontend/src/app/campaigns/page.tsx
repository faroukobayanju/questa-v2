"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { usePrivy } from "@privy-io/react-auth";
import {
  Plus,
  Clock,
  Users,
  Trophy,
  Trash2,
  PenLine,
  Loader2,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Coins,
  ArrowRight,
  Radio,
  Zap,
  Code2,
  Palette,
  MapPin,
} from "lucide-react";
import AppNav from "@/components/AppNav";
import { isPrivyConfigured } from "@/components/Providers";
import { useAuthStore } from "@/store/auth";
import { useTheme } from "@/store/theme";
import {
  queryVaultCampaigns,
  queryVaultStats,
  stroopsToXlm,
  type OnChainCampaign,
} from "@/lib/stellar";
import type { CampaignCategory, CampaignRow, PayoutMode } from "@/lib/supabase";

export type CampaignDraft = {
  id: string;
  savedAt: number;
  step: number;
  form: Record<string, unknown>;
};

const DRAFTS_KEY = (addr: string) => `questa_v2_drafts_${addr}`;

interface MergedCreatorCampaign {
  id: number;
  title: string;
  description: string;
  orgName: string | null;
  category: CampaignCategory;
  payoutMode: PayoutMode;
  poolXlm: number;
  maxParticipants: number;
  createdAtSec: number;
  endsAtSec: number;
  status: string;
}

type Palette = {
  page: string;
  card: string;
  sectionHd: string;
  border: string;
  text: string;
  textMuted: string;
  amber: string;
  amberBg: string;
  amberBorder: string;
  greenBg: string;
  greenText: string;
};

const CATEGORY_META: Record<
  CampaignCategory,
  { label: string; icon: React.ReactNode }
> = {
  social: { label: "Social Quest", icon: <Zap size={11} /> },
  hackathon: { label: "Hackathon", icon: <Code2 size={11} /> },
  contest: { label: "Contest", icon: <Palette size={11} /> },
  irl: { label: "IRL Event", icon: <MapPin size={11} /> },
};

const PAYOUT_LABELS: Record<PayoutMode, string> = {
  equal_verified: "Equal Split",
  ranked_tiers: "Ranked Tiers",
  lucky_draw: "Lucky Draw",
};

function timeAgo(unixSec: number): string {
  const diff = Math.max(0, Date.now() / 1000 - unixSec);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function deriveStatus(c: { status: string; endsAtSec: number }): string {
  const s = c.status.toLowerCase();
  if (s === "distributed") return "distributed";
  if (s === "cancelled") return "cancelled";
  if (c.endsAtSec > 0 && Math.floor(Date.now() / 1000) > c.endsAtSec) {
    return "ended";
  }
  return "active";
}

function StatusBadge({ status }: { status: string }) {
  const s = status.toLowerCase();
  const map: Record<
    string,
    { label: string; bg: string; color: string; icon: React.ReactNode }
  > = {
    active: {
      label: "Active",
      bg: "#ADC6A322",
      color: "#5A7A52",
      icon: <CheckCircle2 size={11} />,
    },
    ended: {
      label: "Ended",
      bg: "#B9752B22",
      color: "#B9752B",
      icon: <Clock size={11} />,
    },
    cancelled: {
      label: "Cancelled",
      bg: "#DC262618",
      color: "#DC2626",
      icon: <XCircle size={11} />,
    },
    distributed: {
      label: "Settled",
      bg: "#3B82F618",
      color: "#3B82F6",
      icon: <Coins size={11} />,
    },
  };
  const cfg = map[s] ?? map.active;
  return (
    <span
      className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium shrink-0"
      style={{ background: cfg.bg, color: cfg.color }}
    >
      {cfg.icon} {cfg.label}
    </span>
  );
}

function CampaignCard({
  c,
  C,
}: {
  c: MergedCreatorCampaign;
  C: Palette;
}) {
  const cat = CATEGORY_META[c.category] ?? CATEGORY_META.social;
  const displayStatus = deriveStatus(c);

  return (
    <div
      className="rounded-2xl p-5 flex flex-col gap-4"
      style={{ background: C.card, border: `1px solid ${C.border}` }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-1.5 flex-wrap">
            <span
              className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-semibold"
              style={{
                background: C.amberBg,
                color: C.amber,
                border: `1px solid ${C.amberBorder}`,
              }}
            >
              {cat.icon} {cat.label}
            </span>
            <span
              className="text-[10px] px-2 py-0.5 rounded-full font-medium"
              style={{ background: C.sectionHd, color: C.textMuted }}
            >
              {PAYOUT_LABELS[c.payoutMode]}
            </span>
          </div>
          <p
            className="text-sm font-semibold truncate mb-0.5"
            style={{ color: C.text }}
          >
            {c.title}
          </p>
          <p className="text-xs truncate" style={{ color: C.textMuted }}>
            {c.orgName ? `${c.orgName} · ` : ""}
            {c.description || "Stellar Soroban escrowed campaign"}
          </p>
        </div>
        <StatusBadge status={displayStatus} />
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        {[
          {
            icon: <Coins size={12} />,
            label: "Escrow Pool",
            val: `${c.poolXlm.toFixed(1)} XLM`,
          },
          {
            icon: <Users size={12} />,
            label: "Max Spots",
            val: `${c.maxParticipants}`,
          },
          {
            icon: <Clock size={12} />,
            label: "Created",
            val: timeAgo(c.createdAtSec),
          },
        ].map(({ icon, label, val }) => (
          <div
            key={label}
            className="rounded-lg px-2 py-2.5"
            style={{ background: C.sectionHd }}
          >
            <div
              className="flex items-center justify-center gap-1 mb-1"
              style={{ color: C.textMuted }}
            >
              {icon}
              <span className="text-[10px]">{label}</span>
            </div>
            <p className="text-xs font-semibold" style={{ color: C.text }}>
              {val}
            </p>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-xs font-mono" style={{ color: C.textMuted }}>
          #{c.id}
        </span>
        <div className="flex items-center gap-2">
          <Link
            href={`/campaigns/${c.id}/live`}
            className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg transition-opacity hover:opacity-80"
            style={{
              background: C.sectionHd,
              border: `1px solid ${C.border}`,
              color: C.text,
            }}
          >
            <Radio size={11} style={{ color: C.amber }} /> Live QR
          </Link>
          <Link
            href={`/campaigns/${c.id}`}
            className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity hover:opacity-80"
            style={{ background: C.amber, color: "#FFF8F0" }}
          >
            AI Judge <ArrowRight size={11} />
          </Link>
        </div>
      </div>
    </div>
  );
}

function DraftCard({
  draft,
  onDelete,
  C,
}: {
  draft: CampaignDraft;
  onDelete: () => void;
  C: Palette;
}) {
  const title = (draft.form.title as string) || "Untitled draft";
  const org = (draft.form.org as string) || "";
  const reward = draft.form.rewardAmount as number;
  const cat = (draft.form.category as CampaignCategory) || "social";
  const stepName =
    ["Basic Info", "Setup", "AI Knowledge", "Rewards"][draft.step] ?? "Step 1";

  return (
    <div
      className="rounded-2xl p-5 flex flex-col gap-4"
      style={{ background: C.card, border: `1px solid ${C.border}` }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <p
            className="text-sm font-semibold truncate mb-0.5"
            style={{ color: C.text }}
          >
            {title}
          </p>
          {org && (
            <p className="text-xs truncate" style={{ color: C.textMuted }}>
              {org}
            </p>
          )}
        </div>
        <span
          className="text-[10px] px-2 py-0.5 rounded-full font-medium shrink-0 capitalize"
          style={{
            background: C.amberBg,
            color: C.amber,
            border: `1px solid ${C.amberBorder}`,
          }}
        >
          {cat} draft
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg px-3 py-2" style={{ background: C.sectionHd }}>
          <p className="text-[10px] mb-0.5" style={{ color: C.textMuted }}>
            Last step
          </p>
          <p className="text-xs font-semibold" style={{ color: C.text }}>
            {stepName}
          </p>
        </div>
        <div className="rounded-lg px-3 py-2" style={{ background: C.sectionHd }}>
          <p className="text-[10px] mb-0.5" style={{ color: C.textMuted }}>
            Escrow Pool
          </p>
          <p className="text-xs font-semibold" style={{ color: C.text }}>
            {reward ? `${reward} XLM` : "—"}
          </p>
        </div>
      </div>

      <p className="text-[10px]" style={{ color: C.textMuted }}>
        Saved {timeAgo(draft.savedAt / 1000)}
      </p>

      <div className="flex gap-2 pt-1">
        <Link
          href={`/campaigns/create?draft=${draft.id}`}
          className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80"
          style={{ background: C.amber, color: "#FFF8F0" }}
        >
          <PenLine size={12} /> Continue editing
        </Link>
        <button
          type="button"
          onClick={onDelete}
          className="w-9 h-9 rounded-xl flex items-center justify-center transition-opacity hover:opacity-70 cursor-pointer"
          style={{
            background: C.sectionHd,
            border: `1px solid ${C.border}`,
            color: C.textMuted,
          }}
          title="Delete draft"
        >
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}

function CampaignsInner({ onSignIn }: { onSignIn: () => void }) {
  const { dark } = useTheme();
  const { authenticated, stellarAddress } = useAuthStore();

  const [tab, setTab] = useState<"active" | "drafts">("active");
  const [campaigns, setCampaigns] = useState<MergedCreatorCampaign[]>([]);
  const [drafts, setDrafts] = useState<CampaignDraft[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      if (!stellarAddress) {
        setCampaigns([]);
        return;
      }

      setLoading(true);
      setError("");

      Promise.all([
        fetch(`/api/campaigns?creator=${encodeURIComponent(stellarAddress)}`)
          .then((r) => (r.ok ? r.json() : { campaigns: [] }))
          .then((d) => (Array.isArray(d?.campaigns) ? (d.campaigns as CampaignRow[]) : []))
          .catch(() => [] as CampaignRow[]),
        queryVaultStats()
          .then((stats) => Math.max(0, stats.total_campaigns - 100))
          .catch(() => 0)
          .then((startAfter) => queryVaultCampaigns(100, startAfter))
          .then((list) => list.filter((c) => c.creator === stellarAddress))
          .catch(() => [] as OnChainCampaign[]),
      ])
        .then(([dbRows, onChainRows]) => {
          if (cancelled) return;
          const dbById = new Map<number, CampaignRow>();
          for (const row of dbRows) {
            dbById.set(row.campaign_id, row);
          }

          const mergedMap = new Map<number, MergedCreatorCampaign>();

          for (const oc of onChainRows) {
            const meta = dbById.get(oc.id);
            const validCat: CampaignCategory =
              meta?.category ??
              (["social", "hackathon", "contest", "irl"].includes(oc.category)
                ? (oc.category as CampaignCategory)
                : "social");

            mergedMap.set(oc.id, {
              id: oc.id,
              title: meta?.title || oc.title,
              description: meta?.description || "",
              orgName: meta?.org_name ?? null,
              category: validCat,
              payoutMode: meta?.payout_mode ?? "equal_verified",
              poolXlm: stroopsToXlm(oc.reward_pool),
              maxParticipants: oc.max_participants,
              createdAtSec: oc.created_at,
              endsAtSec: oc.ends_at,
              status: oc.status,
            });
          }

          // Also include any DB-only campaigns if Soroban query returned partial
          for (const meta of dbRows) {
            if (!mergedMap.has(meta.campaign_id)) {
              mergedMap.set(meta.campaign_id, {
                id: meta.campaign_id,
                title: meta.title,
                description: meta.description || "",
                orgName: meta.org_name ?? null,
                category: meta.category,
                payoutMode: meta.payout_mode,
                poolXlm: 0,
                maxParticipants: 0,
                createdAtSec: Math.floor(
                  new Date(meta.created_at).getTime() / 1000,
                ),
                endsAtSec: 0,
                status: meta.distribute_tx_hash ? "Distributed" : "Active",
              });
            }
          }

          const list = Array.from(mergedMap.values()).sort((a, b) => b.id - a.id);
          setCampaigns(list);
        })
        .catch((e) => {
          if (!cancelled) {
            setError(
              `Failed to load campaigns: ${e instanceof Error ? e.message : "unknown error"}`,
            );
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    });

    return () => {
      cancelled = true;
    };
  }, [stellarAddress]);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      if (!stellarAddress) {
        setDrafts([]);
        return;
      }
      try {
        const raw = localStorage.getItem(DRAFTS_KEY(stellarAddress));
        setDrafts(raw ? JSON.parse(raw) : []);
      } catch {
        setDrafts([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [stellarAddress]);

  const deleteDraft = (id: string) => {
    if (!stellarAddress) return;
    const next = drafts.filter((d) => d.id !== id);
    localStorage.setItem(DRAFTS_KEY(stellarAddress), JSON.stringify(next));
    setDrafts(next);
  };

  const C: Palette = {
    page: dark ? "#0D0A07" : "#F5F0E8",
    card: dark ? "#1A1510" : "#FFFFFF",
    sectionHd: dark ? "#1C1510" : "#EDE8DF",
    border: dark ? "#2A2018" : "#E2DAC8",
    text: dark ? "#F0EAE0" : "#180E02",
    textMuted: dark ? "#7A6855" : "#8C6A3A",
    amber: "#B9752B",
    amberBg: dark ? "#B9752B1C" : "#B9752B14",
    amberBorder: dark ? "#B9752B4A" : "#B9752B40",
    greenBg: dark ? "#ADC6A31F" : "#ADC6A322",
    greenText: dark ? "#7DB573" : "#5A7A52",
  };

  return (
    <div style={{ background: C.page, minHeight: "100vh" }}>
      <AppNav />

      <div className="max-w-4xl mx-auto px-4 py-10">
        {/* Header */}
        <div className="flex items-start justify-between mb-8 gap-4 flex-wrap">
          <div>
            <h1
              className="mb-1"
              style={{
                fontSize: "clamp(24px, 3vw, 32px)",
                fontWeight: 600,
                color: C.text,
                letterSpacing: "-0.02em",
              }}
            >
              My Campaigns
            </h1>
            <p className="text-sm" style={{ color: C.textMuted }}>
              {authenticated
                ? "Manage your Stellar Soroban campaigns, AI Judge reviews, and Live QR Studios."
                : "Sign in with Gmail or email to create and manage your Stellar campaigns."}
            </p>
          </div>
          <Link
            href="/campaigns/create"
            className="flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-semibold transition-opacity hover:opacity-85 shrink-0"
            style={{ background: C.amber, color: "#FFF8F0" }}
          >
            <Plus size={15} /> Create Campaign
          </Link>
        </div>

        {/* Tabs */}
        <div
          className="flex mb-6 rounded-xl p-1 gap-1"
          style={{ background: C.sectionHd, border: `1px solid ${C.border}` }}
        >
          {(["active", "drafts"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-medium transition-all cursor-pointer"
              style={{
                background: tab === t ? C.card : "transparent",
                color: tab === t ? C.text : C.textMuted,
                boxShadow: tab === t ? "0 1px 4px rgba(0,0,0,0.08)" : "none",
                border:
                  tab === t
                    ? `1px solid ${C.border}`
                    : "1px solid transparent",
              }}
            >
              {t === "active" ? (
                <>
                  <CheckCircle2 size={14} /> Campaigns ({campaigns.length})
                </>
              ) : (
                <>
                  <PenLine size={14} /> Drafts ({drafts.length})
                </>
              )}
            </button>
          ))}
        </div>

        {/* Campaigns Tab */}
        {tab === "active" && (
          <>
            {!authenticated && (
              <div
                className="rounded-2xl p-10 flex flex-col items-center gap-4 text-center"
                style={{ background: C.card, border: `1px solid ${C.border}` }}
              >
                <Trophy size={28} style={{ color: C.amber }} />
                <div>
                  <p className="text-sm font-semibold" style={{ color: C.text }}>
                    Sign in to view your campaigns
                  </p>
                  <p
                    className="text-xs max-w-xs mt-1"
                    style={{ color: C.textMuted }}
                  >
                    Sign in with Google or email to access your embedded Stellar
                    account and creator dashboard.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="px-6 py-2.5 rounded-full text-sm font-semibold transition-opacity hover:opacity-85 cursor-pointer"
                  style={{ background: C.amber, color: "#FFF8F0" }}
                >
                  Sign In
                </button>
              </div>
            )}

            {authenticated && loading && (
              <div className="flex justify-center py-16">
                <Loader2
                  size={20}
                  className="animate-spin"
                  style={{ color: C.amber }}
                />
              </div>
            )}

            {authenticated && !loading && error && (
              <div
                className="rounded-xl p-4 flex items-start gap-3"
                style={{
                  background: "#DC262610",
                  border: "1px solid #DC262630",
                }}
              >
                <AlertCircle
                  size={16}
                  className="shrink-0 mt-0.5"
                  style={{ color: "#DC2626" }}
                />
                <p className="text-sm" style={{ color: "#DC2626" }}>
                  {error}
                </p>
              </div>
            )}

            {authenticated && !loading && !error && campaigns.length === 0 && (
              <div
                className="rounded-2xl p-10 flex flex-col items-center gap-4 text-center"
                style={{
                  background: C.card,
                  border: `1px dashed ${C.border}`,
                }}
              >
                <Trophy size={28} style={{ color: C.textMuted }} />
                <div>
                  <p
                    className="text-sm font-medium mb-1"
                    style={{ color: C.text }}
                  >
                    No campaigns yet
                  </p>
                  <p className="text-xs max-w-xs" style={{ color: C.textMuted }}>
                    Create your first Social Quest, Hackathon, Contest, or IRL
                    Event Bounty and fund an XLM escrow pool with 0% fees.
                  </p>
                </div>
                <Link
                  href="/campaigns/create"
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full text-sm font-semibold transition-opacity hover:opacity-85"
                  style={{ background: C.amber, color: "#FFF8F0" }}
                >
                  <Plus size={14} /> Create Campaign
                </Link>
              </div>
            )}

            {authenticated && !loading && !error && campaigns.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {campaigns.map((c) => (
                  <CampaignCard key={c.id} c={c} C={C} />
                ))}
              </div>
            )}
          </>
        )}

        {/* Drafts Tab */}
        {tab === "drafts" && (
          <>
            {!authenticated && (
              <div
                className="rounded-2xl p-10 flex flex-col items-center gap-4 text-center"
                style={{ background: C.card, border: `1px solid ${C.border}` }}
              >
                <PenLine size={28} style={{ color: C.amber }} />
                <div>
                  <p className="text-sm font-semibold" style={{ color: C.text }}>
                    Sign in to view saved drafts
                  </p>
                  <p
                    className="text-xs max-w-xs mt-1"
                    style={{ color: C.textMuted }}
                  >
                    Drafts are saved to your account so you can resume anytime.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="px-6 py-2.5 rounded-full text-sm font-semibold transition-opacity hover:opacity-85 cursor-pointer"
                  style={{ background: C.amber, color: "#FFF8F0" }}
                >
                  Sign In
                </button>
              </div>
            )}

            {authenticated && drafts.length === 0 && (
              <div
                className="rounded-2xl p-10 flex flex-col items-center gap-4 text-center"
                style={{
                  background: C.card,
                  border: `1px dashed ${C.border}`,
                }}
              >
                <PenLine size={28} style={{ color: C.textMuted }} />
                <div>
                  <p
                    className="text-sm font-medium mb-1"
                    style={{ color: C.text }}
                  >
                    No saved drafts
                  </p>
                  <p className="text-xs max-w-xs" style={{ color: C.textMuted }}>
                    Start creating a campaign and click &quot;Save Draft&quot;
                    to pick up where you left off.
                  </p>
                </div>
                <Link
                  href="/campaigns/create"
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full text-sm font-semibold transition-opacity hover:opacity-80"
                  style={{
                    background: C.card,
                    color: C.text,
                    border: `1px solid ${C.border}`,
                  }}
                >
                  Start a campaign
                </Link>
              </div>
            )}

            {authenticated && drafts.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {drafts.map((d) => (
                  <DraftCard
                    key={d.id}
                    draft={d}
                    onDelete={() => deleteDraft(d.id)}
                    C={C}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function CampaignsWithPrivy() {
  const { login } = usePrivy();
  return <CampaignsInner onSignIn={() => login()} />;
}

export default function CampaignsPage() {
  if (!isPrivyConfigured) {
    return <CampaignsInner onSignIn={() => {}} />;
  }
  return <CampaignsWithPrivy />;
}
