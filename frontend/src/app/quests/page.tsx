"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Search,
  Trophy,
  Users,
  Clock,
  Zap,
  CheckCircle2,
  Coins,
  Bot,
  X,
  Send,
  Code2,
  Palette,
  MapPin,
  Sparkles,
  Award,
  Dice5,
  Split,
} from "lucide-react";
import AppNav from "@/components/AppNav";
import { useAuthStore } from "@/store/auth";
import { useTheme } from "@/store/theme";
import {
  queryVaultCampaigns,
  queryVaultStats,
  stroopsToXlm,
  type OnChainCampaign,
} from "@/lib/stellar";
import {
  getWalletSubmissions,
  supabase,
  type CampaignCategory,
  type CampaignRow,
  type PayoutMode,
} from "@/lib/supabase";

// ── Types ─────────────────────────────────────────────────────────────────────

interface MergedQuest {
  id: number;
  title: string;
  description: string;
  orgName: string | null;
  category: CampaignCategory;
  payoutMode: PayoutMode;
  poolXlm: number;
  maxParticipants: number;
  participantCount: number;
  status: string; // "Active" | "Distributed" | "Cancelled"
  endsAt: number; // unix seconds
  entryCriteria: "none" | "min_xlm";
  minXlm: number | null;
  irlLocation: string | null;
  numWinners: number | null;
  prizeTierCount: number;
}

type CategoryFilter = "all" | CampaignCategory;

// ── Constants ─────────────────────────────────────────────────────────────────

const CATEGORY_FILTER_PILLS: { id: CategoryFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "hackathon", label: "Hackathons" },
  { id: "irl", label: "IRL Tasks" },
  { id: "contest", label: "Contests" },
  { id: "social", label: "Social Quests" },
];

const CATEGORY_STYLE: Record<
  CampaignCategory,
  { label: string; color: string; bg: string; Icon: React.ElementType }
> = {
  social: {
    label: "Social Quest",
    color: "#3B82F6",
    bg: "#3B82F61C",
    Icon: Zap,
  },
  hackathon: {
    label: "Hackathon",
    color: "#B9752B",
    bg: "#B9752B20",
    Icon: Code2,
  },
  contest: {
    label: "Contest",
    color: "#A855F7",
    bg: "#A855F71C",
    Icon: Palette,
  },
  irl: {
    label: "IRL Task",
    color: "#5A8A52",
    bg: "#ADC6A328",
    Icon: MapPin,
  },
};

const PAYOUT_STYLE: Record<
  PayoutMode,
  { label: string; Icon: React.ElementType }
> = {
  equal_verified: { label: "Equal Split", Icon: Split },
  ranked_tiers: { label: "Ranked Prizes", Icon: Award },
  lucky_draw: { label: "Lucky Draw", Icon: Dice5 },
};

function normalizeCategory(raw?: string | null): CampaignCategory {
  if (raw === "hackathon" || raw === "contest" || raw === "irl") return raw;
  return "social";
}

function formatCountdown(endsAtSec: number): string {
  const diff = Math.max(0, endsAtSec - Math.floor(Date.now() / 1000));
  if (diff <= 0) return "Ended";
  const days = Math.floor(diff / 86400);
  if (days >= 1) return `${days}d left`;
  const hours = Math.floor(diff / 3600);
  if (hours >= 1) return `${hours}h left`;
  const mins = Math.max(1, Math.floor(diff / 60));
  return `${mins}m left`;
}

function formatXlm(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "0";
  if (amount >= 1000) return amount.toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (amount >= 10) return amount.toFixed(1).replace(/\.0$/, "");
  return amount.toFixed(2).replace(/\.?0+$/, "");
}

// ── Campaign Card ─────────────────────────────────────────────────────────────

function QuestCard({
  q,
  joined,
  dark,
  nowSec,
}: {
  q: MergedQuest;
  joined: boolean;
  dark: boolean;
  nowSec: number;
}) {
  const card = dark ? "#14100C" : "#FFFFFF";
  const border = dark ? "#241D16" : "#E2DAC8";
  const borderHov = dark ? "#B9752B55" : "#B9752B66";
  const text = dark ? "#F5F0E8" : "#180E02";
  const textMuted = dark ? "#8A7968" : "#7A5D36";
  const statBg = dark ? "#0D0A07" : "#F5F0E8";

  const catStyle = CATEGORY_STYLE[q.category];
  const CatIcon = catStyle.Icon;
  const payoutStyle = PAYOUT_STYLE[q.payoutMode] ?? PAYOUT_STYLE.equal_verified;
  const PayoutIcon = payoutStyle.Icon;

  const ended =
    q.status.toLowerCase() !== "active" || (q.endsAt > 0 && q.endsAt <= nowSec);
  const spotsLeft = Math.max(0, q.maxParticipants - q.participantCount);
  const isFull = q.maxParticipants > 0 && spotsLeft <= 0;

  const secondStat = (() => {
    if (q.payoutMode === "ranked_tiers") {
      return {
        label: "Prizes",
        val: q.prizeTierCount > 0 ? `Top ${q.prizeTierCount}` : "Ranked",
      };
    }
    if (q.payoutMode === "lucky_draw") {
      return {
        label: "Winners",
        val: q.numWinners ? `${q.numWinners} drawn` : "Random",
      };
    }
    const estPerSpot =
      q.maxParticipants > 0 ? q.poolXlm / q.maxParticipants : 0;
    return {
      label: "Est. / spot",
      val: `~${formatXlm(estPerSpot)} XLM`,
    };
  })();

  return (
    <div
      className="rounded-2xl p-5 flex flex-col gap-4 transition-all"
      style={{ background: card, border: `1px solid ${border}` }}
      onMouseEnter={(e) => (e.currentTarget.style.borderColor = borderHov)}
      onMouseLeave={(e) => (e.currentTarget.style.borderColor = border)}
    >
      {/* Top badges row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className="text-[11px] px-2.5 py-0.5 rounded-full font-semibold inline-flex items-center gap-1"
            style={{ background: catStyle.bg, color: catStyle.color }}
          >
            <CatIcon size={11} />
            {catStyle.label}
          </span>

          <span
            className="text-[10px] px-2 py-0.5 rounded-full font-medium inline-flex items-center gap-1"
            style={{
              background: dark ? "#1F1812" : "#F3ECE0",
              color: textMuted,
              border: `1px solid ${border}`,
            }}
          >
            <PayoutIcon size={10} />
            {payoutStyle.label}
          </span>

          {joined && (
            <span
              className="text-[10px] px-2 py-0.5 rounded-full font-semibold inline-flex items-center gap-1"
              style={{ background: "#ADC6A32A", color: "#5A8A52" }}
            >
              <CheckCircle2 size={10} /> Joined
            </span>
          )}

          {ended && (
            <span
              className="text-[10px] px-2 py-0.5 rounded-full font-medium"
              style={{
                background: dark ? "#241D16" : "#EAE2D3",
                color: textMuted,
              }}
            >
              {q.status === "Distributed" ? "Paid Out" : "Ended"}
            </span>
          )}
        </div>

        {!ended && q.endsAt > 0 && (
          <span
            className="text-[11px] flex items-center gap-1 shrink-0 font-medium"
            style={{ color: textMuted }}
          >
            <Clock size={11} /> {formatCountdown(q.endsAt)}
          </span>
        )}
      </div>

      {/* Optional entry criteria / venue pills */}
      {(q.entryCriteria === "min_xlm" && q.minXlm && q.minXlm > 0) ||
      (q.category === "irl" && q.irlLocation) ? (
        <div className="flex items-center gap-1.5 flex-wrap -mt-2">
          {q.entryCriteria === "min_xlm" && q.minXlm && q.minXlm > 0 && (
            <span
              className="text-[10px] px-2 py-0.5 rounded-full inline-flex items-center gap-1"
              style={{
                background: "#B9752B1A",
                color: "#B9752B",
                border: "1px solid #B9752B33",
              }}
            >
              <Coins size={9} /> Min {q.minXlm} XLM
            </span>
          )}
          {q.category === "irl" && q.irlLocation && (
            <span
              className="text-[10px] px-2 py-0.5 rounded-full inline-flex items-center gap-1 max-w-full truncate"
              style={{
                background: "#ADC6A320",
                color: "#5A8A52",
                border: "1px solid #ADC6A340",
              }}
            >
              <MapPin size={9} className="shrink-0" />
              <span className="truncate">{q.irlLocation}</span>
            </span>
          )}
        </div>
      ) : null}

      {/* Title + Org + Description */}
      <div className="flex-1">
        {q.orgName && (
          <p
            className="text-[10px] font-semibold uppercase tracking-wider mb-0.5"
            style={{ color: "#B9752B" }}
          >
            {q.orgName}
          </p>
        )}
        <h3
          className="font-semibold text-sm mb-1.5 leading-snug"
          style={{ color: text }}
        >
          {q.title}
        </h3>
        <p
          className="text-xs leading-relaxed line-clamp-2"
          style={{ color: textMuted }}
        >
          {q.description || "Complete the quest requirements to earn XLM rewards on Stellar."}
        </p>
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-3 gap-2">
        {[
          {
            icon: <Trophy size={11} />,
            label: "Pool",
            val: `${formatXlm(q.poolXlm)} XLM`,
          },
          {
            icon: <Sparkles size={11} />,
            label: secondStat.label,
            val: secondStat.val,
          },
          {
            icon: <Users size={11} />,
            label: "Spots left",
            val:
              q.maxParticipants > 0
                ? `${spotsLeft}/${q.maxParticipants}`
                : `${q.participantCount} joined`,
          },
        ].map((s) => (
          <div
            key={s.label}
            className="rounded-xl p-2.5 text-center"
            style={{ background: statBg }}
          >
            <div
              className="flex items-center justify-center gap-0.5 mb-0.5"
              style={{ color: "#B9752B" }}
            >
              {s.icon}
            </div>
            <p className="text-xs font-semibold truncate" style={{ color: text }}>
              {s.val}
            </p>
            <p className="text-[10px]" style={{ color: textMuted }}>
              {s.label}
            </p>
          </div>
        ))}
      </div>

      {/* CTA */}
      <Link
        href={`/quests/${q.id}`}
        className="w-full py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-opacity hover:opacity-85"
        style={{
          background: joined
            ? "#ADC6A328"
            : ended || isFull
              ? dark
                ? "#1E1812"
                : "#EFE8DC"
              : "#B9752B",
          color: joined
            ? "#5A8A52"
            : ended || isFull
              ? textMuted
              : "#FFF8F0",
          border: joined
            ? "1px solid #ADC6A355"
            : ended || isFull
              ? `1px solid ${border}`
              : "none",
        }}
      >
        {joined ? (
          <>
            <CheckCircle2 size={12} /> View Submission
          </>
        ) : ended ? (
          "View Results"
        ) : isFull ? (
          "Quest Full"
        ) : (
          <>
            View Quest <ArrowRight size={12} />
          </>
        )}
      </Link>
    </div>
  );
}

// ── Quest Concierge Floating Chat ─────────────────────────────────────────────

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

function QuestConcierge({
  stellarAddress,
  dark,
}: {
  stellarAddress: string | null;
  dark: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const bg = dark ? "#14100C" : "#FFFFFF";
  const bgHdr = dark ? "#1C1510" : "#FAF6EE";
  const border = dark ? "#2A2018" : "#DDD4C2";
  const text = dark ? "#F5F0E8" : "#180E02";
  const muted = dark ? "#8A7968" : "#7A5D36";
  const inputBg = dark ? "#0D0A07" : "#F5F0E8";

  const handleToggleOpen = () => {
    const nextOpen = !open;
    if (nextOpen && messages.length === 0) {
      setMessages([
        {
          role: "assistant",
          content: stellarAddress
            ? "Hi! I'm your Stellar Quest Concierge. I can check your XLM eligibility across Hackathons, IRL Tasks, Contests, and Social Quests, compare rewards, and review your past submissions. What can I help you find?"
            : "Hi! I'm your Stellar Quest Concierge. Ask me about active Hackathons, IRL Tasks, Contests, or Social Quests on QUESTA — or sign in so I can check your XLM balance and personalized eligibility!",
        },
      ]);
    }
    setOpen(nextOpen);
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const send = async () => {
    const msg = input.trim();
    if (!msg || loading) return;
    setInput("");

    const newHistory: ChatMessage[] = [
      ...messages,
      { role: "user", content: msg },
    ];
    setMessages(newHistory);
    setLoading(true);

    try {
      const res = await fetch("/api/agent/concierge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: msg,
          wallet: stellarAddress ?? null,
          history: newHistory.slice(-8),
        }),
      });
      const json = (await res.json()) as { reply?: string; error?: string };
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content:
            json.reply ??
            json.error ??
            "I'm sorry, something went wrong. Please try again.",
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: "I'm having trouble connecting right now. Please try again.",
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      {/* Floating Action Button */}
      <button
        type="button"
        onClick={handleToggleOpen}
        className="fixed bottom-6 right-6 z-[9990] flex items-center gap-2.5 rounded-full shadow-2xl transition-transform hover:scale-105 active:scale-95 cursor-pointer"
        style={{
          background: "linear-gradient(135deg, #B9752B, #9A5E1E)",
          boxShadow: "0 8px 28px rgba(185,117,43,0.55)",
          padding: open ? "15px" : "15px 22px",
        }}
        aria-label={
          open
            ? "Close Quest Concierge"
            : "Open Quest Concierge — ask the Stellar AI"
        }
      >
        {open ? (
          <X size={22} color="#FFF8F0" />
        ) : (
          <>
            <Bot size={22} color="#FFF8F0" />
            <span
              className="hidden sm:inline text-sm font-semibold"
              style={{ color: "#FFF8F0" }}
            >
              Ask AI
            </span>
          </>
        )}
      </button>

      {/* Chat Drawer */}
      {open && (
        <div
          className="fixed bottom-24 right-4 left-4 sm:left-auto sm:right-6 z-[9989] sm:w-88 rounded-2xl shadow-2xl overflow-hidden flex flex-col"
          style={{
            background: bg,
            border: `1px solid ${border}`,
            height: "430px",
          }}
        >
          {/* Header */}
          <div
            className="flex items-center gap-2.5 px-4 py-3 shrink-0"
            style={{ background: bgHdr, borderBottom: `1px solid ${border}` }}
          >
            <div
              className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
              style={{
                background: "linear-gradient(135deg, #B9752B, #9A5E1E)",
              }}
            >
              <Bot size={14} color="#FFF8F0" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-bold" style={{ color: text }}>
                Quest Concierge
              </p>
              <p className="text-[10px] truncate" style={{ color: muted }}>
                Stellar AI · Read-only · Never signs for you
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="hover:opacity-60 transition-opacity cursor-pointer"
              aria-label="Close chat"
            >
              <X size={14} style={{ color: muted }} />
            </button>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
            {messages.map((m, i) => (
              <div
                key={i}
                className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className="max-w-[85%] rounded-2xl px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap"
                  style={
                    m.role === "user"
                      ? {
                          background: "#B9752B",
                          color: "#FFF8F0",
                          borderBottomRightRadius: "4px",
                        }
                      : {
                          background: dark ? "#1E1710" : "#F5F0E8",
                          color: text,
                          borderBottomLeftRadius: "4px",
                        }
                  }
                >
                  {m.content}
                </div>
              </div>
            ))}
            {loading && (
              <div className="flex justify-start">
                <div
                  className="rounded-2xl px-3 py-2 flex gap-1"
                  style={{ background: dark ? "#1E1710" : "#F5F0E8" }}
                >
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="w-1.5 h-1.5 rounded-full animate-bounce"
                      style={{
                        background: muted,
                        animationDelay: `${i * 0.15}s`,
                      }}
                    />
                  ))}
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Input */}
          <div
            className="px-3 py-2.5 shrink-0"
            style={{ borderTop: `1px solid ${border}` }}
          >
            <div className="flex gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void send();
                }}
                placeholder="Ask about quests, XLM rewards…"
                className="flex-1 rounded-xl px-3 py-2 text-xs focus:outline-none"
                style={{
                  background: inputBg,
                  border: `1px solid ${border}`,
                  color: text,
                }}
                disabled={loading}
              />
              <button
                type="button"
                onClick={() => void send()}
                disabled={!input.trim() || loading}
                className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
                style={{ background: "#B9752B" }}
                aria-label="Send message"
              >
                <Send size={12} color="#FFF8F0" />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function QuestsPage() {
  const { dark } = useTheme();
  const { stellarAddress } = useAuthStore();

  const [quests, setQuests] = useState<MergedQuest[]>([]);
  const [joinedIds, setJoinedIds] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [tab, setTab] = useState<"available" | "joined">("available");

  // Theme tokens
  const bg = dark ? "#0D0A07" : "#F5F0E8";
  const card = dark ? "#14100C" : "#FFFFFF";
  const border = dark ? "#241D16" : "#E2DAC8";
  const text = dark ? "#F5F0E8" : "#180E02";
  const textMuted = dark ? "#8A7968" : "#7A5D36";
  const inputBg = dark ? "#14100C" : "#FAF6EE";
  const inputBdr = dark ? "#2A2118" : "#DDD4C2";

  // Load campaigns from /api/campaigns merged with Soroban state + submission counts
  useEffect(() => {
    let cancelled = false;

    async function loadQuests() {
      setLoading(true);
      try {
        const [apiRes, onChainList, subRowsRes] = await Promise.all([
          fetch("/api/campaigns?limit=100")
            .then((r) => (r.ok ? r.json() : { campaigns: [] }))
            .then((j: { campaigns?: CampaignRow[] }) => j.campaigns ?? [])
            .catch(() => [] as CampaignRow[]),
          queryVaultStats()
            .then((stats) => Math.max(0, stats.total_campaigns - 100))
            .catch(() => 0)
            .then((startAfter) => queryVaultCampaigns(100, startAfter))
            .catch(() => [] as OnChainCampaign[]),
          Promise.resolve(supabase.from("submissions").select("campaign_id"))
            .then(({ data }) => (data as { campaign_id: number }[] | null) ?? [])
            .catch(() => [] as { campaign_id: number }[]),
        ]);

        if (cancelled) return;

        const subCounts: Record<number, number> = {};
        for (const row of subRowsRes) {
          subCounts[row.campaign_id] = (subCounts[row.campaign_id] ?? 0) + 1;
        }

        const onChainMap = new Map<number, OnChainCampaign>();
        for (const c of onChainList) {
          onChainMap.set(c.id, c);
        }

        const metaMap = new Map<number, CampaignRow>();
        for (const m of apiRes) {
          metaMap.set(m.campaign_id, m);
        }

        const allIds = new Set<number>([
          ...Array.from(metaMap.keys()),
          ...Array.from(onChainMap.keys()),
        ]);

        const merged: MergedQuest[] = Array.from(allIds)
          .sort((a, b) => b - a)
          .map((id) => {
            const m = metaMap.get(id);
            const oc = onChainMap.get(id);
            const poolXlm = oc ? stroopsToXlm(oc.reward_pool) : 0;
            const category = normalizeCategory(m?.category ?? oc?.category);

            return {
              id,
              title: m?.title ?? oc?.title ?? `Campaign #${id}`,
              description: m?.description ?? "",
              orgName: m?.org_name ?? null,
              category,
              payoutMode: m?.payout_mode ?? "equal_verified",
              poolXlm,
              maxParticipants: oc?.max_participants ?? 0,
              participantCount: subCounts[id] ?? 0,
              status: oc?.status ?? "Active",
              endsAt: oc?.ends_at ?? 0,
              entryCriteria: m?.entry_criteria ?? "none",
              minXlm: m?.min_xlm ?? null,
              irlLocation: m?.irl_location ?? null,
              numWinners: m?.num_winners ?? null,
              prizeTierCount: m?.prize_tiers?.length ?? 0,
            };
          });

        setQuests(merged);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadQuests();
    return () => {
      cancelled = true;
    };
  }, []);

  const [nowSec] = useState(() => Math.floor(Date.now() / 1000));

  // Load joined campaign IDs for the signed-in Stellar address
  useEffect(() => {
    let cancelled = false;
    if (!stellarAddress) {
      Promise.resolve().then(() => {
        if (!cancelled) setJoinedIds([]);
      });
      return () => {
        cancelled = true;
      };
    }
    getWalletSubmissions(stellarAddress)
      .then((subs) => {
        if (!cancelled) setJoinedIds(subs.map((s) => s.campaign_id));
      })
      .catch(() => {
        if (!cancelled) setJoinedIds([]);
      });
    return () => {
      cancelled = true;
    };
  }, [stellarAddress]);

  const { available, joined, joinedCount } = useMemo(() => {
    const qLower = search.trim().toLowerCase();

    const matchesFilter = (q: MergedQuest) => {
      if (categoryFilter !== "all" && q.category !== categoryFilter) {
        return false;
      }
      if (!qLower) return true;
      return (
        q.title.toLowerCase().includes(qLower) ||
        q.description.toLowerCase().includes(qLower) ||
        (q.orgName ?? "").toLowerCase().includes(qLower) ||
        (q.irlLocation ?? "").toLowerCase().includes(qLower) ||
        q.category.toLowerCase().includes(qLower)
      );
    };

    const avail = quests.filter((q) => {
      const active =
        q.status.toLowerCase() === "active" &&
        (q.endsAt === 0 || q.endsAt > nowSec);
      const hasSpace =
        q.maxParticipants === 0 || q.participantCount < q.maxParticipants;
      return active && hasSpace && matchesFilter(q);
    });

    const jnd = quests.filter(
      (q) => joinedIds.includes(q.id) && matchesFilter(q),
    );
    const jCount = quests.filter((q) => joinedIds.includes(q.id)).length;

    return { available: avail, joined: jnd, joinedCount: jCount };
  }, [quests, joinedIds, search, categoryFilter, nowSec]);

  const displayed = tab === "joined" ? joined : available;

  return (
    <div className="min-h-screen" style={{ background: bg }}>
      <AppNav />

      <div className="max-w-5xl mx-auto px-4 md:px-8 py-10 sm:py-12">
        {/* Heading */}
        <div className="mb-7">
          <h1
            className="font-bold mb-1.5"
            style={{
              fontSize: "clamp(28px, 4vw, 40px)",
              letterSpacing: "-0.02em",
              color: text,
            }}
          >
            Discover Quests
          </h1>
          <p className="text-sm" style={{ color: textMuted }}>
            Join Hackathons, IRL Tasks, Creative Contests, and Social Quests —
            verified by AI and paid instantly in XLM on Stellar.
          </p>
        </div>

        {/* Category Filter Pills */}
        <div className="flex items-center gap-2 flex-wrap mb-5">
          {CATEGORY_FILTER_PILLS.map((pill) => {
            const active = categoryFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setCategoryFilter(pill.id)}
                className="px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all cursor-pointer"
                style={{
                  background: active ? "#B9752B" : inputBg,
                  color: active ? "#FFF8F0" : textMuted,
                  border: `1px solid ${active ? "#B9752B" : inputBdr}`,
                }}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        {/* Tabs + Search */}
        <div className="flex items-center justify-between mb-6 gap-4 flex-wrap">
          <div className="flex items-center gap-1.5">
            {(["available", "joined"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className="px-4 py-1.5 rounded-xl text-xs sm:text-sm font-semibold transition-all cursor-pointer"
                style={{
                  background: tab === t ? "#B9752B" : "transparent",
                  color: tab === t ? "#FFF8F0" : textMuted,
                  border: tab === t ? "none" : `1px solid ${inputBdr}`,
                }}
              >
                {t === "available"
                  ? `Available (${available.length})`
                  : `Joined${joinedCount ? ` (${joinedCount})` : ""}`}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: textMuted }}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search quests, venues, orgs…"
              className="pl-8 pr-3 py-1.5 text-xs rounded-xl focus:outline-none"
              style={{
                background: inputBg,
                border: `1px solid ${inputBdr}`,
                color: text,
                width: "220px",
              }}
            />
          </div>
        </div>

        {/* Content */}
        {loading ? (
          <div className="flex items-center justify-center py-24">
            <div
              className="w-6 h-6 border-2 border-t-transparent rounded-full animate-spin"
              style={{ borderColor: "#B9752B", borderTopColor: "transparent" }}
            />
          </div>
        ) : displayed.length === 0 ? (
          <div
            className="rounded-2xl py-16 px-4 text-center"
            style={{ background: card, border: `1px solid ${border}` }}
          >
            <Trophy
              size={32}
              className="mx-auto mb-3"
              style={{ color: textMuted }}
            />
            {tab === "joined" ? (
              <>
                <p
                  className="text-sm font-semibold mb-1"
                  style={{ color: text }}
                >
                  You haven&apos;t joined any quests yet.
                </p>
                <p className="text-xs" style={{ color: textMuted }}>
                  Browse available quests across all 4 categories and start
                  earning XLM rewards.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setTab("available");
                    setCategoryFilter("all");
                  }}
                  className="inline-flex items-center gap-1.5 mt-5 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ background: "#B9752B", color: "#FFF8F0" }}
                >
                  Browse Quests <ArrowRight size={12} />
                </button>
              </>
            ) : (
              <>
                <p
                  className="text-sm font-semibold mb-1"
                  style={{ color: text }}
                >
                  No matching campaigns right now.
                </p>
                <p className="text-xs" style={{ color: textMuted }}>
                  Try another category filter or launch your own XLM reward
                  campaign.
                </p>
                <div className="flex items-center justify-center gap-2 mt-5">
                  {categoryFilter !== "all" && (
                    <button
                      type="button"
                      onClick={() => setCategoryFilter("all")}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
                      style={{
                        background: inputBg,
                        color: text,
                        border: `1px solid ${inputBdr}`,
                      }}
                    >
                      Show All Categories
                    </button>
                  )}
                  <Link
                    href="/campaigns/create"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold"
                    style={{ background: "#B9752B", color: "#FFF8F0" }}
                  >
                    Create a Campaign <ArrowRight size={12} />
                  </Link>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {displayed.map((q) => (
              <QuestCard
                key={q.id}
                q={q}
                joined={joinedIds.includes(q.id)}
                dark={dark}
                nowSec={nowSec}
              />
            ))}
          </div>
        )}
      </div>

      {/* Floating Quest Concierge */}
      <QuestConcierge stellarAddress={stellarAddress} dark={dark} />
    </div>
  );
}
