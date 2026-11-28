"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { usePrivy } from "@privy-io/react-auth";
import AppNav from "@/components/AppNav";
import { isPrivyConfigured } from "@/components/Providers";
import { useAuthStore } from "@/store/auth";
import { useTheme } from "@/store/theme";
import { stellarAccountUrl, stellarTxUrl } from "@/lib/stellar";
import {
  Bot,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  ExternalLink,
  RefreshCw,
  Activity,
  Shield,
  Coins,
  Eye,
} from "lucide-react";

// ── Types ─────────────────────────────────────────────────────────────────────

interface AgentAction {
  id: string;
  agent: string;
  action_type: string;
  campaign_id?: number | null;
  wallet?: string | null;
  reasoning?: string | null;
  decision?: string | null;
  confidence?: number | null;
  tx_hash?: string | null;
  status: "pending" | "confirmed" | "failed" | "skipped";
  created_at: string;
  scope?: "you" | "your_campaign";
}

interface ActivitySummary {
  submissions: number;
  approved: number;
  rejected: number;
  pending: number;
  earned_xlm: number;
  campaigns_created: number;
}

const AGENT_LABELS: Record<
  string,
  { label: string; color: string; Icon: React.ElementType }
> = {
  verifier: { label: "Verifier", color: "#3B82F6", Icon: Shield },
  copilot: { label: "Copilot", color: "#A855F7", Icon: Bot },
  concierge: { label: "Concierge", color: "#5A8A52", Icon: Eye },
};

const STATUS_CFG: Record<
  string,
  { color: string; bg: string; Icon: React.ElementType; label: string }
> = {
  confirmed: {
    color: "#5A8A52",
    bg: "#ADC6A328",
    Icon: CheckCircle2,
    label: "Confirmed",
  },
  failed: {
    color: "#F87171",
    bg: "#F8717120",
    Icon: XCircle,
    label: "Failed",
  },
  pending: {
    color: "#B9752B",
    bg: "#B9752B22",
    Icon: Clock,
    label: "Pending",
  },
  skipped: {
    color: "#8A7968",
    bg: "#8A796820",
    Icon: AlertTriangle,
    label: "Skipped",
  },
};

function shortWallet(addr: string): string {
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-5)}`;
}

// ── Stats header ──────────────────────────────────────────────────────────────

function StatsHeader({
  summary,
  dark,
}: {
  summary: ActivitySummary;
  dark: boolean;
}) {
  const statCard = dark ? "#14100C" : "#FFFFFF";
  const border = dark ? "#241D16" : "#E2DAC8";
  const text = dark ? "#F5F0E8" : "#180E02";
  const muted = dark ? "#8A7968" : "#7A5D36";

  const stats = [
    {
      label: "Your submissions",
      value: summary.submissions,
      color: "#3B82F6",
      Icon: Activity,
    },
    {
      label: "Approved",
      value: summary.approved,
      color: "#5A8A52",
      Icon: CheckCircle2,
    },
    {
      label: "XLM earned",
      value: summary.earned_xlm.toLocaleString(undefined, { maximumFractionDigits: 2 }),
      color: "#B9752B",
      Icon: Coins,
    },
    {
      label: "Campaigns you run",
      value: summary.campaigns_created,
      color: "#A855F7",
      Icon: Shield,
    },
  ];

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
      {stats.map((s) => (
        <div
          key={s.label}
          className="rounded-2xl p-4 flex items-center gap-3"
          style={{ background: statCard, border: `1px solid ${border}` }}
        >
          <div
            className="rounded-xl p-2"
            style={{ background: s.color + "20" }}
          >
            <s.Icon size={16} style={{ color: s.color }} />
          </div>
          <div>
            <p className="text-xl font-bold" style={{ color: text }}>
              {s.value}
            </p>
            <p className="text-xs" style={{ color: muted }}>
              {s.label}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Action row ────────────────────────────────────────────────────────────────

function ActionRow({ a, dark }: { a: AgentAction; dark: boolean }) {
  const [expanded, setExpanded] = useState(false);

  const border = dark ? "#241D16" : "#E2DAC8";
  const rowBg = dark ? "#14100C" : "#FFFFFF";
  const text = dark ? "#F5F0E8" : "#180E02";
  const muted = dark ? "#8A7968" : "#7A5D36";

  const agentCfg = AGENT_LABELS[a.agent] ?? {
    label: a.agent,
    color: "#8A7968",
    Icon: Bot,
  };
  const statusCfg = STATUS_CFG[a.status] ?? STATUS_CFG.pending;
  const AgentIcon = agentCfg.Icon;
  const StatusIcon = statusCfg.Icon;

  const ts = new Date(a.created_at).toLocaleString();
  const isStellarAddr = Boolean(a.wallet && a.wallet.startsWith("G"));

  return (
    <div
      className="rounded-2xl overflow-hidden transition-all"
      style={{ background: rowBg, border: `1px solid ${border}` }}
    >
      {/* Row header */}
      <button
        type="button"
        className="w-full flex items-center gap-3 px-4 py-3.5 text-left hover:opacity-90 transition-opacity cursor-pointer"
        onClick={() => setExpanded((e) => !e)}
      >
        {/* Agent badge */}
        <div
          className="rounded-xl p-2 shrink-0"
          style={{ background: agentCfg.color + "20" }}
          title={agentCfg.label}
        >
          <AgentIcon size={14} style={{ color: agentCfg.color }} />
        </div>

        {/* Action type + campaign + Stellar address */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold truncate capitalize" style={{ color: text }}>
              {a.action_type.replace(/_/g, " ")}
            </p>
            <span
              className="text-[12px] px-1.5 py-0.5 rounded font-semibold shrink-0"
              style={{
                background: agentCfg.color + "1A",
                color: agentCfg.color,
              }}
            >
              {agentCfg.label}
            </span>
          </div>
          <p className="text-xs truncate mt-0.5 font-mono" style={{ color: muted }}>
            {a.campaign_id ? `Campaign #${a.campaign_id}` : "General"}
            {a.scope === "your_campaign" && a.wallet
              ? ` · ${shortWallet(a.wallet)} on your campaign`
              : " · You"}
          </p>
        </div>

        {/* Decision pill */}
        {a.decision && (
          <span
            className="hidden sm:inline text-xs px-2.5 py-0.5 rounded-full font-semibold shrink-0 capitalize"
            style={{
              background:
                a.decision === "approve" || a.decision === "advised"
                  ? "#ADC6A328"
                  : a.decision === "reject"
                    ? "#F8717120"
                    : "#B9752B22",
              color:
                a.decision === "approve" || a.decision === "advised"
                  ? "#5A8A52"
                  : a.decision === "reject"
                    ? "#F87171"
                    : "#B9752B",
            }}
          >
            {a.decision}
          </span>
        )}

        {/* Confidence */}
        {typeof a.confidence === "number" && (
          <span
            className="hidden lg:inline text-xs font-mono font-semibold shrink-0"
            style={{ color: muted }}
            title="AI confidence score"
          >
            {Math.round(a.confidence)}%
          </span>
        )}

        {/* Status */}
        <div
          className="shrink-0 rounded-full px-2.5 py-0.5 flex items-center gap-1 text-xs font-medium"
          style={{ background: statusCfg.bg, color: statusCfg.color }}
        >
          <StatusIcon size={11} />
          <span>{statusCfg.label}</span>
        </div>

        {/* Timestamp */}
        <p className="hidden md:block text-xs shrink-0" style={{ color: muted }}>
          {ts}
        </p>
      </button>

      {/* Expanded details */}
      {expanded && (
        <div
          className="px-4 pb-4 pt-3 space-y-3 border-t"
          style={{ borderColor: border }}
        >
          {a.reasoning && (
            <div>
              <p
                className="text-[13px] font-bold uppercase tracking-wider mb-1"
                style={{ color: muted }}
              >
                Reasoning
              </p>
              <p
                className="text-xs sm:text-sm leading-relaxed whitespace-pre-wrap"
                style={{ color: text }}
              >
                {a.reasoning}
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-4 pt-1">
            {typeof a.confidence === "number" && (
              <div>
                <p
                  className="text-[12px] font-bold uppercase tracking-wider"
                  style={{ color: muted }}
                >
                  Confidence
                </p>
                <p
                  className="text-xs font-mono font-semibold"
                  style={{ color: text }}
                >
                  {Math.round(a.confidence)}%
                </p>
              </div>
            )}

            {a.campaign_id && (
              <div>
                <p
                  className="text-[12px] font-bold uppercase tracking-wider"
                  style={{ color: muted }}
                >
                  Campaign
                </p>
                <Link
                  href={`/quests/${a.campaign_id}`}
                  className="text-xs font-semibold hover:opacity-75"
                  style={{ color: "#B9752B" }}
                >
                  Quest #{a.campaign_id} →
                </Link>
              </div>
            )}

            {a.tx_hash && (
              <div>
                <p
                  className="text-[12px] font-bold uppercase tracking-wider"
                  style={{ color: muted }}
                >
                  Stellar Transaction
                </p>
                <a
                  href={stellarTxUrl(a.tx_hash)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-mono inline-flex items-center gap-1 hover:opacity-75"
                  style={{ color: "#B9752B" }}
                >
                  {a.tx_hash.slice(0, 24)}…
                  <ExternalLink size={11} />
                </a>
              </div>
            )}

            {a.wallet && (
              <div>
                <p
                  className="text-[12px] font-bold uppercase tracking-wider"
                  style={{ color: muted }}
                >
                  Stellar Account
                </p>
                {isStellarAddr ? (
                  <a
                    href={stellarAccountUrl(a.wallet)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-mono inline-flex items-center gap-1 hover:opacity-75"
                    style={{ color: muted }}
                  >
                    {a.wallet}
                    <ExternalLink size={10} />
                  </a>
                ) : (
                  <p className="text-xs font-mono" style={{ color: muted }}>
                    {a.wallet}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

const EMPTY_SUMMARY: ActivitySummary = {
  submissions: 0,
  approved: 0,
  rejected: 0,
  pending: 0,
  earned_xlm: 0,
  campaigns_created: 0,
};

function AgentsContent({
  onSignIn,
  getAccessToken,
}: {
  onSignIn: () => void;
  getAccessToken: () => Promise<string | null>;
}) {
  const { dark } = useTheme();
  const { ready, authenticated, stellarAddress, activating } = useAuthStore();
  const [actions, setActions] = useState<AgentAction[]>([]);
  const [summary, setSummary] = useState<ActivitySummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const [campaignFilter, setCampaignFilter] = useState<string>("");

  const bg = dark ? "#0D0A07" : "#F5F0E8";
  const card = dark ? "#14100C" : "#FFFFFF";
  const border = dark ? "#241D16" : "#E2DAC8";
  const text = dark ? "#F5F0E8" : "#180E02";
  const muted = dark ? "#8A7968" : "#7A5D36";
  const pillBg = dark ? "#18130E" : "#FAF6EE";

  const fetchActions = useCallback(async () => {
    if (!authenticated || !stellarAddress) {
      setActions([]);
      setSummary(EMPTY_SUMMARY);
      setLoading(false);
      return;
    }

    setLoading(true);
    setFetchError(null);
    try {
      const token = await getAccessToken();
      if (!token) {
        setActions([]);
        setSummary(EMPTY_SUMMARY);
        setLoading(false);
        return;
      }

      const params = new URLSearchParams({ limit: "100" });
      if (filter !== "all") params.set("agent", filter);

      const res = await fetch(`/api/agent/actions?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        actions?: AgentAction[];
        summary?: ActivitySummary;
      };
      setActions(json.actions ?? []);
      setSummary(json.summary ?? EMPTY_SUMMARY);
    } catch (err) {
      setFetchError(
        err instanceof Error ? err.message : "Could not load your agent activity",
      );
      setActions([]);
    } finally {
      setLoading(false);
    }
  }, [authenticated, stellarAddress, filter, getAccessToken]);

  useEffect(() => {
    const id = setTimeout(() => {
      void fetchActions();
    }, 0);
    return () => clearTimeout(id);
  }, [fetchActions]);

  const visibleActions = campaignFilter.trim()
    ? actions.filter((a) => String(a.campaign_id ?? "") === campaignFilter.trim())
    : actions;

  return (
    <div className="min-h-screen" style={{ background: bg }}>
      <AppNav />
      <div className="max-w-4xl mx-auto px-4 pt-12 pb-16">
        {/* Header */}
        <div className="mb-8">
          <div className="flex items-center gap-3 mb-2">
            <div
              className="rounded-xl p-2"
              style={{ background: "#B9752B20" }}
            >
              <Bot size={20} style={{ color: "#B9752B" }} />
            </div>
            <h1
              className="text-2xl sm:text-3xl font-bold"
              style={{ color: text, letterSpacing: "-0.02em" }}
            >
              Your Agent Activity
            </h1>
          </div>
          <p className="text-sm leading-relaxed" style={{ color: muted }}>
            Private log of agent checks on your submissions, your Concierge
            questions, and any campaigns you run on Questa.
          </p>
        </div>

        {!ready || activating ? (
          <div className="space-y-2.5">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="rounded-2xl h-16 animate-pulse"
                style={{ background: dark ? "#18130E" : "#EAE2D3" }}
              />
            ))}
          </div>
        ) : !authenticated ? (
          <div
            className="rounded-2xl p-10 text-center"
            style={{ background: card, border: `1px solid ${border}` }}
          >
            <Shield
              size={32}
              className="mx-auto mb-3"
              style={{ color: "#B9752B" }}
            />
            <h2 className="text-lg font-semibold mb-2" style={{ color: text }}>
              Sign in to view your activity
            </h2>
            <p className="text-sm max-w-md mx-auto mb-6" style={{ color: muted }}>
              Agent decisions and payouts are tied to your account. Sign in to
              see verification checks on your entries and campaigns.
            </p>
            <button
              type="button"
              onClick={onSignIn}
              className="px-5 py-2.5 rounded-xl text-sm font-semibold transition-opacity hover:opacity-90 cursor-pointer"
              style={{ background: "#B9752B", color: "#FFF8F0" }}
            >
              Sign in
            </button>
          </div>
        ) : (
          <>
            {/* Stats */}
            <StatsHeader summary={summary} dark={dark} />

            {/* Filters */}
            <div className="flex flex-wrap items-center gap-2 mb-5">
              {["all", "verifier", "copilot", "concierge"].map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className="px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer"
                  style={{
                    background: filter === f ? "#B9752B" : pillBg,
                    color: filter === f ? "#FFF8F0" : muted,
                    border: `1px solid ${filter === f ? "#B9752B" : border}`,
                  }}
                >
                  {f === "all" ? "All agents" : AGENT_LABELS[f]?.label ?? f}
                </button>
              ))}

              <input
                type="number"
                placeholder="Campaign ID"
                value={campaignFilter}
                onChange={(e) => setCampaignFilter(e.target.value)}
                className="ml-auto px-3 py-1.5 rounded-xl text-xs outline-none w-44"
                style={{
                  background: pillBg,
                  border: `1px solid ${border}`,
                  color: text,
                }}
              />

              <button
                type="button"
                onClick={() => void fetchActions()}
                className="p-2 rounded-xl transition-colors hover:opacity-70 cursor-pointer"
                style={{ background: pillBg, border: `1px solid ${border}` }}
                title="Refresh"
                aria-label="Refresh your agent activity"
              >
                <RefreshCw size={14} style={{ color: muted }} />
              </button>
            </div>

            {/* Action list */}
            {loading ? (
              <div className="space-y-2.5">
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="rounded-2xl h-16 animate-pulse"
                    style={{ background: dark ? "#18130E" : "#EAE2D3" }}
                  />
                ))}
              </div>
            ) : fetchError ? (
              <div
                className="rounded-2xl p-10 text-center"
                style={{
                  background: dark ? "#1C0A0A" : "#FEF2F2",
                  border: "1px solid #F8717135",
                }}
              >
                <XCircle
                  size={28}
                  className="mx-auto mb-3"
                  style={{ color: "#F87171" }}
                />
                <p
                  className="text-sm font-semibold mb-1"
                  style={{ color: "#F87171" }}
                >
                  Could not load your agent activity
                </p>
                <p className="text-xs mb-4" style={{ color: muted }}>
                  {fetchError}
                </p>
                <button
                  type="button"
                  onClick={() => void fetchActions()}
                  className="px-4 py-2 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80 cursor-pointer"
                  style={{ background: "#F87171", color: "#fff" }}
                >
                  Retry
                </button>
              </div>
            ) : visibleActions.length === 0 ? (
              <div
                className="rounded-2xl p-12 text-center"
                style={{ background: card, border: `1px solid ${border}` }}
              >
                <Activity
                  size={32}
                  className="mx-auto mb-3 opacity-40"
                  style={{ color: muted }}
                />
                <p className="text-sm font-medium mb-4" style={{ color: muted }}>
                  No agent activity for your account yet. Enter a quest or launch
                  a campaign to see verification checks and payouts here.
                </p>
                <Link
                  href="/quests"
                  className="inline-block px-4 py-2 rounded-xl text-xs font-semibold transition-opacity hover:opacity-90"
                  style={{ background: "#B9752B", color: "#FFF8F0" }}
                >
                  Browse quests
                </Link>
              </div>
            ) : (
              <div className="space-y-2.5">
                {visibleActions.map((a) => (
                  <ActionRow key={a.id} a={a} dark={dark} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function AgentsWithPrivy() {
  const { login, getAccessToken } = usePrivy();
  return (
    <AgentsContent
      onSignIn={() => login()}
      getAccessToken={getAccessToken}
    />
  );
}

export default function AgentsPage() {
  if (!isPrivyConfigured) {
    return (
      <AgentsContent
        onSignIn={() => {}}
        getAccessToken={async () => null}
      />
    );
  }
  return <AgentsWithPrivy />;
}
