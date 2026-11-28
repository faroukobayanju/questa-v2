"use client";

import React, {
  Suspense,
  useState,
  useEffect,
  createContext,
  useContext,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { usePrivy } from "@privy-io/react-auth";
import { useSignRawHash } from "@privy-io/react-auth/extended-chains";
import {
  ArrowRight,
  ArrowLeft,
  Sparkles,
  CheckCircle2,
  Calendar,
  AtSign,
  Hash,
  Trophy,
  Zap,
  Users,
  FileText,
  BarChart2,
  AlertCircle,
  Coins,
  Lock,
  Save,
  Check,
  UserPlus,
  MessageSquare,
  Globe,
  Repeat2,
  Wand2,
  Code2,
  Palette,
  MapPin,
  Camera,
  QrCode,
  Plus,
  Trash2,
  Droplets,
  Loader2,
  ExternalLink,
  Radio,
  ShieldCheck,
} from "lucide-react";
import AppNav from "@/components/AppNav";
import { isPrivyConfigured } from "@/components/Providers";
import { useToast } from "@/components/Toast";
import { useAuthStore } from "@/store/auth";
import { useTheme } from "@/store/theme";
import { toastMessage } from "@/lib/errors";
import { signAndSponsorTx } from "@/lib/privy-stellar";
import {
  buildCreateCampaignTx,
  pollStellarTx,
  queryVaultCampaigns,
  queryVaultStats,
  stellarTxUrl,
} from "@/lib/stellar";
import type {
  CampaignCategory,
  QuestType,
  EntryCriteria,
  PayoutMode,
  PrizeTier,
  RubricItem,
} from "@/lib/supabase";
import type { ComposeOutput } from "@/app/api/agent/copilot/schemas";
import type { CampaignDraft } from "@/app/campaigns/page";

const DRAFTS_KEY = (addr: string) => `questa_v2_drafts_${addr}`;

// ── Palettes ──────────────────────────────────────────────────────────────────
const LIGHT_C = {
  page: "#F5F0E8",
  card: "#FFFFFF",
  cardAlt: "#FAF7F2",
  sectionHead: "#EDE8DF",
  input: "#FAF7F2",
  border: "#DDD6C5",
  borderStrong: "#C5BB9E",
  text: "#180E02",
  textMed: "#4A3520",
  textLight: "#8C6A3A",
  textMuted: "#A89878",
  amber: "#B9752B",
  amberBg: "#B9752B14",
  amberBorder: "#B9752B40",
  green: "#ADC6A3",
  greenDark: "#5A7A52",
  greenBg: "#ADC6A322",
  greenBorder: "#ADC6A355",
  beige: "#DDD6C5",
  error: "#DC2626",
  errorBg: "#FEE2E220",
  errorBorder: "#FCA5A540",
};

const DARK_C: typeof LIGHT_C = {
  page: "#0D0A07",
  card: "#161210",
  cardAlt: "#100D0A",
  sectionHead: "#1C1510",
  input: "#100D0A",
  border: "#2A2018",
  borderStrong: "#3A2E20",
  text: "#F0EAE0",
  textMed: "#D5CABD",
  textLight: "#B8A990",
  textMuted: "#7A6855",
  amber: "#B9752B",
  amberBg: "#B9752B1C",
  amberBorder: "#B9752B4A",
  green: "#ADC6A3",
  greenDark: "#7DB573",
  greenBg: "#ADC6A31F",
  greenBorder: "#ADC6A350",
  beige: "#3A2E20",
  error: "#F87171",
  errorBg: "#7F1D1D20",
  errorBorder: "#F8717140",
};

const ColorCtx = createContext<typeof LIGHT_C>(LIGHT_C);
const useC = () => useContext(ColorCtx);

// ── Defaults & Config ─────────────────────────────────────────────────────────
const today = new Date().toISOString().split("T")[0];
const threeDaysOut = new Date(Date.now() + 3 * 86_400_000)
  .toISOString()
  .split("T")[0];

const inp =
  "w-full rounded-lg px-3.5 py-2.5 text-sm focus:outline-none transition-colors";

const CATEGORY_OPTIONS: {
  key: CampaignCategory;
  label: string;
  shortLabel: string;
  desc: string;
  badge: string;
  icon: React.ReactNode;
}[] = [
  {
    key: "social",
    label: "Social Quest",
    shortLabel: "Social",
    desc: "X/Twitter posts, quotes, reposts & follows verified by AI.",
    badge: "Auto-payout",
    icon: <Zap size={18} />,
  },
  {
    key: "hackathon",
    label: "Hackathon / Builder Contest",
    shortLabel: "Hackathon",
    desc: "GitHub repo + live demo judged against your custom rubric.",
    badge: "AI Judge + Tiers",
    icon: <Code2 size={18} />,
  },
  {
    key: "contest",
    label: "Creative / Open Contest",
    shortLabel: "Contest",
    desc: "Threads, videos, designs, or essays scored by AI rubric.",
    badge: "Rubric Scored",
    icon: <Palette size={18} />,
  },
  {
    key: "irl",
    label: "IRL Task / Event Bounty",
    shortLabel: "IRL Event",
    desc: "Live QR check-in + optional photo proof for meetups & workshops.",
    badge: "Live QR Studio",
    icon: <MapPin size={18} />,
  },
];

const DEFAULT_HACKATHON_RUBRIC: RubricItem[] = [
  {
    name: "Technical Depth",
    weight: 40,
    description: "Working code, Soroban/Stellar integration, and clean architecture.",
  },
  {
    name: "User Experience",
    weight: 30,
    description: "Clarity of live demo, polish, and real-world usability.",
  },
  {
    name: "Innovation & Pitch",
    weight: 30,
    description: "Originality of the idea and quality of README / pitch.",
  },
];

const DEFAULT_CONTEST_RUBRIC: RubricItem[] = [
  {
    name: "Creativity & Originality",
    weight: 40,
    description: "Fresh perspective, storytelling, or visual craft.",
  },
  {
    name: "Relevance & Accuracy",
    weight: 35,
    description: "Alignment with campaign brief and knowledge base.",
  },
  {
    name: "Clarity & Impact",
    weight: 25,
    description: "Engagement potential and overall presentation quality.",
  },
];

const DEFAULT_PRIZE_TIERS: PrizeTier[] = [
  { rank: 1, label: "1st Place", pct: 50 },
  { rank: 2, label: "2nd Place", pct: 30 },
  { rank: 3, label: "3rd Place", pct: 20 },
];

const QUEST_TYPE_OPTIONS: {
  key: QuestType;
  label: string;
  desc: string;
  icon: React.ReactNode;
}[] = [
  {
    key: "post_original",
    label: "Original Post",
    desc: "Write & publish an original post on X",
    icon: <FileText size={16} />,
  },
  {
    key: "like_repost",
    label: "Like & Repost",
    desc: "Like and repost a specific tweet",
    icon: <Repeat2 size={16} />,
  },
  {
    key: "follow",
    label: "Follow Account",
    desc: "Follow an X/Twitter account",
    icon: <UserPlus size={16} />,
  },
  {
    key: "quote_tweet",
    label: "Quote Tweet",
    desc: "Quote tweet with original commentary",
    icon: <MessageSquare size={16} />,
  },
];

const CRITERIA_OPTIONS: {
  key: EntryCriteria;
  label: string;
  desc: string;
  icon: React.ReactNode;
}[] = [
  {
    key: "none",
    label: "Open to All",
    desc: "Anyone with a Gmail/email can join",
    icon: <Globe size={15} />,
  },
  {
    key: "min_xlm",
    label: "Min XLM Balance",
    desc: "Require a minimum Stellar XLM balance",
    icon: <Coins size={15} />,
  },
];

interface CampaignFormState {
  category: CampaignCategory;
  title: string;
  description: string;
  org: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  maxParticipants: number;
  // Social
  questType: QuestType;
  targetTweetUrl: string;
  followHandle: string;
  requiredHashtags: string;
  tagAccounts: string;
  // Hackathon / Contest
  rubric: RubricItem[];
  // IRL
  irlLocation: string;
  requirePhoto: boolean;
  // Entry criteria
  entryCriteria: EntryCriteria;
  minXlm: number;
  // Knowledge base
  knowledgeBase: string;
  // Rewards & payout
  payoutMode: PayoutMode;
  prizeTiers: PrizeTier[];
  numWinners: number;
  rewardAmount: number;
  autoDistribute: boolean;
}

const INITIAL_FORM: CampaignFormState = {
  category: "social",
  title: "",
  description: "",
  org: "",
  startDate: today,
  startTime: "00:00",
  endDate: threeDaysOut,
  endTime: "23:59",
  maxParticipants: 100,
  questType: "post_original",
  targetTweetUrl: "",
  followHandle: "",
  requiredHashtags: "Stellar, Questa",
  tagAccounts: "",
  rubric: DEFAULT_HACKATHON_RUBRIC,
  irlLocation: "",
  requirePhoto: true,
  entryCriteria: "none",
  minXlm: 5,
  knowledgeBase: "",
  payoutMode: "equal_verified",
  prizeTiers: DEFAULT_PRIZE_TIERS,
  numWinners: 10,
  rewardAmount: 50,
  autoDistribute: true,
};

// ── Primitives ────────────────────────────────────────────────────────────────

function Toggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const C = useC();
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200"
      style={{ background: checked ? C.amber : C.border }}
    >
      <span
        className="inline-block h-5 w-5 transform rounded-full shadow-sm transition-transform duration-200 mt-0.5"
        style={{
          background: checked ? "#FFF8F0" : "#FFFFFF",
          transform: checked ? "translateX(22px)" : "translateX(2px)",
        }}
      />
    </button>
  );
}

function PillBadge({
  label,
  variant = "amber",
}: {
  label: string;
  variant?: "amber" | "green";
}) {
  const C = useC();
  return (
    <span
      className="text-[11px] px-2 py-0.5 rounded-full font-semibold"
      style={
        variant === "green"
          ? {
              background: C.greenBg,
              color: C.greenDark,
              border: `1px solid ${C.greenBorder}`,
            }
          : {
              background: C.amberBg,
              color: C.amber,
              border: `1px solid ${C.amberBorder}`,
            }
      }
    >
      {label}
    </span>
  );
}

function SectionCard({
  icon,
  title,
  subtitle,
  right,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  const C = useC();
  return (
    <div
      className="rounded-xl overflow-hidden"
      style={{ border: `1px solid ${C.border}` }}
    >
      <div
        className="flex items-center justify-between gap-2.5 px-5 py-3.5"
        style={{
          background: C.sectionHead,
          borderBottom: `1px solid ${C.border}`,
        }}
      >
        <div className="flex items-center gap-2.5">
          <span style={{ color: C.amber }}>{icon}</span>
          <div>
            <p className="text-sm font-semibold" style={{ color: C.text }}>
              {title}
            </p>
            {subtitle && (
              <p className="text-xs mt-0.5" style={{ color: C.textMuted }}>
                {subtitle}
              </p>
            )}
          </div>
        </div>
        {right}
      </div>
      <div className="p-5 space-y-4" style={{ background: C.card }}>
        {children}
      </div>
    </div>
  );
}

function Field({
  label,
  helper,
  charCount,
  max,
  required,
  children,
}: {
  label: string;
  helper?: string;
  charCount?: number;
  max?: number;
  required?: boolean;
  children: React.ReactNode;
}) {
  const C = useC();
  return (
    <div>
      {label && (
        <label
          className="block text-sm font-medium mb-1.5"
          style={{ color: C.textMed }}
        >
          {label}
          {required && (
            <span className="ml-0.5" style={{ color: C.amber }}>
              *
            </span>
          )}
        </label>
      )}
      {children}
      {(helper || (charCount !== undefined && max)) && (
        <div className="flex items-center justify-between mt-1.5">
          {helper && (
            <p className="text-xs" style={{ color: C.textMuted }}>
              {helper}
            </p>
          )}
          {charCount !== undefined && max && (
            <p
              className="text-xs ml-auto"
              style={{ color: charCount > max * 0.9 ? C.amber : C.textMuted }}
            >
              {charCount}/{max}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function computeDurationLabel(
  start: string,
  startT: string,
  end: string,
  endT: string,
) {
  const s = new Date(`${start}T${startT}`);
  const e = new Date(`${end}T${endT}`);
  const diff = e.getTime() - s.getTime();
  if (!Number.isFinite(diff) || diff <= 0) return null;
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.floor((diff % 86_400_000) / 3_600_000);
  return days > 0 ? `${days}d ${hours}h` : `${Math.max(1, hours)}h`;
}

// ── Step 1: Category & Basic Info ─────────────────────────────────────────────

function BasicInfoStep({
  form,
  set,
  onSelectCategory,
}: {
  form: CampaignFormState;
  set: <K extends keyof CampaignFormState>(k: K, v: CampaignFormState[K]) => void;
  onSelectCategory: (cat: CampaignCategory) => void;
}) {
  const C = useC();
  const inpStyle = {
    background: C.input,
    border: `1px solid ${C.border}`,
    color: C.text,
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-semibold text-base mb-0.5" style={{ color: C.text }}>
          Category &amp; Campaign Identity
        </h2>
        <p className="text-xs" style={{ color: C.textMuted }}>
          Pick what kind of bounty or contest you&apos;re running on Stellar.
        </p>
      </div>

      {/* Category selector cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {CATEGORY_OPTIONS.map((cat) => {
          const sel = form.category === cat.key;
          return (
            <button
              key={cat.key}
              type="button"
              onClick={() => onSelectCategory(cat.key)}
              className="text-left rounded-xl p-4 transition-all cursor-pointer"
              style={{
                background: sel ? C.amberBg : C.card,
                border: `1.5px solid ${sel ? C.amber : C.border}`,
              }}
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2">
                  <span style={{ color: sel ? C.amber : C.textMuted }}>
                    {cat.icon}
                  </span>
                  <span
                    className="text-sm font-semibold"
                    style={{ color: C.text }}
                  >
                    {cat.label}
                  </span>
                </div>
                <PillBadge label={cat.badge} variant={sel ? "amber" : "green"} />
              </div>
              <p className="text-xs leading-relaxed" style={{ color: C.textMuted }}>
                {cat.desc}
              </p>
            </button>
          );
        })}
      </div>

      <Field
        label="Campaign Title"
        required
        helper="Keep it clear and action-oriented — shown on quests, QR studio, and Stellar escrow."
        charCount={form.title.length}
        max={120}
      >
        <input
          className={inp}
          style={inpStyle}
          placeholder={
            form.category === "hackathon"
              ? "e.g. Stellar Soroban Mini-Hackathon: Build a Payment Tool"
              : form.category === "irl"
                ? "e.g. Stellar Builders Meetup Lagos — Live Check-In Bounty"
                : form.category === "contest"
                  ? "e.g. Design the Next Questa Mascot & Brand Thread"
                  : "e.g. Share Your Stellar Soroban Build Experience"
          }
          maxLength={120}
          value={form.title}
          onChange={(e) => set("title", e.target.value)}
        />
      </Field>

      <Field
        label="Campaign Description"
        required
        helper="Explain what participants submit, how the AI Judge evaluates it, and what they win."
        charCount={form.description.length}
        max={1000}
      >
        <textarea
          className={inp}
          style={{ ...inpStyle, resize: "none" }}
          rows={5}
          placeholder="Describe the goal, deliverable requirements, and why participants should join…"
          maxLength={1000}
          value={form.description}
          onChange={(e) => set("description", e.target.value)}
        />
      </Field>

      <Field
        label="Organization Name"
        required
        helper="Displayed on the campaign card, quest detail page, and Live QR Studio."
        charCount={form.org.length}
        max={100}
      >
        <input
          className={inp}
          style={inpStyle}
          placeholder="e.g. Web3Nova, Stellar Community Fund, Acme Protocol"
          maxLength={100}
          value={form.org}
          onChange={(e) => set("org", e.target.value)}
        />
      </Field>
    </div>
  );
}

// ── Step 2: Category-Adaptive Setup ───────────────────────────────────────────

function AdaptiveSetupStep({
  form,
  set,
}: {
  form: CampaignFormState;
  set: <K extends keyof CampaignFormState>(k: K, v: CampaignFormState[K]) => void;
}) {
  const C = useC();
  const inpStyle = {
    background: C.input,
    border: `1px solid ${C.border}`,
    color: C.text,
  };
  const dur = computeDurationLabel(
    form.startDate,
    form.startTime,
    form.endDate,
    form.endTime,
  );

  const rubricSum = form.rubric.reduce(
    (acc, item) => acc + (Number(item.weight) || 0),
    0,
  );

  const updateRubricItem = (
    idx: number,
    patch: Partial<RubricItem>,
  ) => {
    const next = form.rubric.map((item, i) =>
      i === idx ? { ...item, ...patch } : item,
    );
    set("rubric", next);
  };

  const addRubricItem = () => {
    if (form.rubric.length >= 6) return;
    set("rubric", [
      ...form.rubric,
      { name: "", weight: 0, description: "" },
    ]);
  };

  const removeRubricItem = (idx: number) => {
    if (form.rubric.length <= 1) return;
    set(
      "rubric",
      form.rubric.filter((_, i) => i !== idx),
    );
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-semibold text-base mb-0.5" style={{ color: C.text }}>
          {form.category === "social"
            ? "Social Quest Configuration"
            : form.category === "irl"
              ? "IRL Event & Check-In Setup"
              : "Judging Rubric & Contest Rules"}
        </h2>
        <p className="text-xs" style={{ color: C.textMuted }}>
          Configure verification rules, eligibility, and campaign schedule.
        </p>
      </div>

      {/* Category-specific block: SOCIAL */}
      {form.category === "social" && (
        <SectionCard
          icon={<Zap size={16} />}
          title="Social Quest Action"
          subtitle="Choose the X/Twitter action the Verifier Agent checks"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {QUEST_TYPE_OPTIONS.map((qt) => {
              const sel = form.questType === qt.key;
              return (
                <button
                  key={qt.key}
                  type="button"
                  onClick={() => set("questType", qt.key)}
                  className="text-left rounded-xl p-3.5 transition-all cursor-pointer"
                  style={{
                    background: sel ? C.amberBg : C.cardAlt,
                    border: `1px solid ${sel ? C.amber : C.border}`,
                  }}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <span style={{ color: sel ? C.amber : C.textMuted }}>
                      {qt.icon}
                    </span>
                    <span
                      className="text-sm font-semibold"
                      style={{ color: C.text }}
                    >
                      {qt.label}
                    </span>
                    {sel && (
                      <Check
                        size={13}
                        className="ml-auto shrink-0"
                        style={{ color: C.amber }}
                      />
                    )}
                  </div>
                  <p className="text-xs" style={{ color: C.textMuted }}>
                    {qt.desc}
                  </p>
                </button>
              );
            })}
          </div>

          {(form.questType === "like_repost" ||
            form.questType === "quote_tweet") && (
            <Field
              label="Target Tweet URL"
              required
              helper="The exact X/Twitter post participants must engage with"
            >
              <input
                className={inp}
                style={inpStyle}
                placeholder="https://x.com/account/status/1234567890"
                value={form.targetTweetUrl}
                onChange={(e) => set("targetTweetUrl", e.target.value)}
              />
            </Field>
          )}

          {form.questType === "follow" && (
            <Field
              label="Account to Follow"
              required
              helper="X/Twitter username without @"
            >
              <div className="relative">
                <AtSign
                  size={13}
                  className="absolute left-3 top-1/2 -translate-y-1/2"
                  style={{ color: C.textMuted }}
                />
                <input
                  className={inp}
                  style={{ ...inpStyle, paddingLeft: "2rem" }}
                  placeholder="StellarOrg"
                  value={form.followHandle}
                  onChange={(e) => set("followHandle", e.target.value)}
                />
              </div>
            </Field>
          )}

          {(form.questType === "post_original" ||
            form.questType === "quote_tweet") && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field
                label="Required Hashtags"
                helper="Comma-separated, no # symbol"
              >
                <div className="relative">
                  <Hash
                    size={13}
                    className="absolute left-3 top-1/2 -translate-y-1/2"
                    style={{ color: C.textMuted }}
                  />
                  <input
                    className={inp}
                    style={{ ...inpStyle, paddingLeft: "2rem" }}
                    placeholder="Stellar, Soroban, Questa"
                    value={form.requiredHashtags}
                    onChange={(e) => set("requiredHashtags", e.target.value)}
                  />
                </div>
              </Field>
              <Field
                label="Accounts to Tag"
                helper="Comma-separated, no @ symbol"
              >
                <div className="relative">
                  <AtSign
                    size={13}
                    className="absolute left-3 top-1/2 -translate-y-1/2"
                    style={{ color: C.textMuted }}
                  />
                  <input
                    className={inp}
                    style={{ ...inpStyle, paddingLeft: "2rem" }}
                    placeholder="BuildOnStellar, Web3Nova"
                    value={form.tagAccounts}
                    onChange={(e) => set("tagAccounts", e.target.value)}
                  />
                </div>
              </Field>
            </div>
          )}
        </SectionCard>
      )}

      {/* Category-specific block: HACKATHON / CONTEST */}
      {(form.category === "hackathon" || form.category === "contest") && (
        <SectionCard
          icon={<Trophy size={16} />}
          title="AI Judging Rubric"
          subtitle="Criteria weights must sum to 100%. Used by the AI Judge to score every submission."
          right={
            <span
              className="text-xs px-2.5 py-1 rounded-full font-semibold"
              style={{
                background: rubricSum === 100 ? C.greenBg : C.errorBg,
                color: rubricSum === 100 ? C.greenDark : C.error,
                border: `1px solid ${rubricSum === 100 ? C.greenBorder : C.errorBorder}`,
              }}
            >
              Total: {rubricSum}%
            </span>
          }
        >
          <div className="space-y-3">
            {form.rubric.map((item, idx) => (
              <div
                key={idx}
                className="rounded-xl p-3.5 space-y-2.5"
                style={{
                  background: C.cardAlt,
                  border: `1px solid ${C.border}`,
                }}
              >
                <div className="flex items-center gap-2">
                  <input
                    className={inp + " flex-1"}
                    style={inpStyle}
                    placeholder="Criterion name (e.g. Technical Depth)"
                    value={item.name}
                    onChange={(e) =>
                      updateRubricItem(idx, { name: e.target.value })
                    }
                  />
                  <div className="relative w-24 shrink-0">
                    <input
                      type="number"
                      min={1}
                      max={100}
                      className={inp + " pr-7 text-right font-semibold"}
                      style={inpStyle}
                      value={item.weight}
                      onChange={(e) =>
                        updateRubricItem(idx, {
                          weight: Math.max(0, Math.min(100, Number(e.target.value))),
                        })
                      }
                    />
                    <span
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold"
                      style={{ color: C.textMuted }}
                    >
                      %
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeRubricItem(idx)}
                    disabled={form.rubric.length <= 1}
                    className="p-2 rounded-lg transition-opacity hover:opacity-70 disabled:opacity-30 cursor-pointer"
                    style={{
                      background: C.sectionHead,
                      border: `1px solid ${C.border}`,
                      color: C.textMuted,
                    }}
                    title="Remove criterion"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <input
                  className={inp}
                  style={inpStyle}
                  placeholder="What does a high score look like for this criterion?"
                  value={item.description}
                  onChange={(e) =>
                    updateRubricItem(idx, { description: e.target.value })
                  }
                />
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={addRubricItem}
              disabled={form.rubric.length >= 6}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
              style={{
                background: C.amberBg,
                color: C.amber,
                border: `1px solid ${C.amberBorder}`,
              }}
            >
              <Plus size={13} /> Add Criterion
            </button>
            {rubricSum !== 100 && (
              <p className="text-xs font-medium" style={{ color: C.error }}>
                Weights must equal 100% ({rubricSum > 100 ? `-${rubricSum - 100}%` : `+${100 - rubricSum}%`})
              </p>
            )}
          </div>
        </SectionCard>
      )}

      {/* Category-specific block: IRL */}
      {form.category === "irl" && (
        <SectionCard
          icon={<MapPin size={16} />}
          title="IRL Venue & Verification"
          subtitle="Configure physical check-in and optional live photo proof"
        >
          <Field
            label="Venue / Event Location"
            required
            helper="Displayed to attendees and on the Live QR Studio screen"
          >
            <input
              className={inp}
              style={inpStyle}
              placeholder="e.g. Web3Nova Hub, Akure — Main Hall"
              value={form.irlLocation}
              onChange={(e) => set("irlLocation", e.target.value)}
            />
          </Field>

          <div
            className="flex items-center justify-between rounded-xl px-4 py-3.5"
            style={{
              background: C.cardAlt,
              border: `1px solid ${C.border}`,
            }}
          >
            <div className="flex items-center gap-3">
              <Camera size={16} style={{ color: C.amber }} />
              <div>
                <p className="text-sm font-medium" style={{ color: C.text }}>
                  Require Photo Proof
                </p>
                <p className="text-xs mt-0.5" style={{ color: C.textMuted }}>
                  Attendees upload an event photo checked by AI for authenticity &amp; duplicate hashes.
                </p>
              </div>
            </div>
            <Toggle
              checked={form.requirePhoto}
              onChange={(v) => set("requirePhoto", v)}
            />
          </div>

          <div
            className="rounded-xl p-3.5 flex items-start gap-3"
            style={{
              background: C.greenBg,
              border: `1px solid ${C.greenBorder}`,
            }}
          >
            <QrCode
              size={16}
              className="shrink-0 mt-0.5"
              style={{ color: C.greenDark }}
            />
            <div>
              <p
                className="text-xs font-semibold"
                style={{ color: C.greenDark }}
              >
                Auto-Generated Check-In Code &amp; QR Studio
              </p>
              <p
                className="text-xs mt-0.5 leading-relaxed"
                style={{ color: C.textMed }}
              >
                A secure 8-character check-in code is generated automatically on
                launch and embedded in your Live Event QR Studio URL so attendees
                can scan from the projector and earn XLM in seconds.
              </p>
            </div>
          </div>
        </SectionCard>
      )}

      {/* Entry Criteria */}
      <SectionCard
        icon={<Lock size={16} />}
        title="Entry Criteria"
        subtitle="Who is eligible to submit proof"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {CRITERIA_OPTIONS.map((cr) => {
            const sel = form.entryCriteria === cr.key;
            return (
              <button
                key={cr.key}
                type="button"
                onClick={() => set("entryCriteria", cr.key)}
                className="text-left rounded-xl p-3.5 transition-all cursor-pointer"
                style={{
                  background: sel ? C.amberBg : C.cardAlt,
                  border: `1px solid ${sel ? C.amber : C.border}`,
                }}
              >
                <div className="flex items-center gap-2 mb-1">
                  <span style={{ color: sel ? C.amber : C.textMuted }}>
                    {cr.icon}
                  </span>
                  <span
                    className="text-xs font-semibold"
                    style={{ color: C.text }}
                  >
                    {cr.label}
                  </span>
                  {sel && (
                    <Check
                      size={12}
                      className="ml-auto shrink-0"
                      style={{ color: C.amber }}
                    />
                  )}
                </div>
                <p className="text-[11px]" style={{ color: C.textMuted }}>
                  {cr.desc}
                </p>
              </button>
            );
          })}
        </div>

        {form.entryCriteria === "min_xlm" && (
          <Field
            label="Minimum XLM Balance"
            required
            helper="Participants must hold at least this much XLM in their Stellar wallet"
          >
            <input
              type="number"
              min={0.1}
              step={0.5}
              className={inp}
              style={{ ...inpStyle, maxWidth: "200px" }}
              value={form.minXlm}
              onChange={(e) => set("minXlm", Number(e.target.value))}
            />
          </Field>
        )}
      </SectionCard>

      {/* Timeline & Capacity */}
      <SectionCard
        icon={<Calendar size={16} />}
        title="Timeline & Participation"
        subtitle="Set the campaign window and maximum number of spots"
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Start Date" required>
            <input
              type="date"
              className={inp}
              style={inpStyle}
              value={form.startDate}
              onChange={(e) => set("startDate", e.target.value)}
            />
          </Field>
          <Field label="End Date" required>
            <input
              type="date"
              className={inp}
              style={inpStyle}
              value={form.endDate}
              onChange={(e) => set("endDate", e.target.value)}
            />
          </Field>
          <Field label="Max Participants" required>
            <input
              type="number"
              min={1}
              max={10000}
              className={inp}
              style={inpStyle}
              value={form.maxParticipants}
              onChange={(e) => set("maxParticipants", Number(e.target.value))}
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="" helper="Start time (UTC)">
            <input
              type="time"
              className={inp}
              style={inpStyle}
              value={form.startTime}
              onChange={(e) => set("startTime", e.target.value)}
            />
          </Field>
          <Field
            label=""
            helper={
              dur
                ? `End time (UTC) · Duration: ${dur}`
                : "End time must be after start time"
            }
          >
            <input
              type="time"
              className={inp}
              style={inpStyle}
              value={form.endTime}
              onChange={(e) => set("endTime", e.target.value)}
            />
          </Field>
        </div>
      </SectionCard>
    </div>
  );
}

// ── Step 3: AI Knowledge Base ─────────────────────────────────────────────────

function AIKnowledgeStep({
  form,
  set,
}: {
  form: CampaignFormState;
  set: <K extends keyof CampaignFormState>(k: K, v: CampaignFormState[K]) => void;
}) {
  const C = useC();
  const inpStyle = {
    background: C.input,
    border: `1px solid ${C.border}`,
    color: C.text,
  };

  return (
    <div className="space-y-5">
      <div>
        <div className="flex items-center gap-2 mb-0.5">
          <Sparkles size={16} style={{ color: C.amber }} />
          <h2 className="font-semibold text-base" style={{ color: C.text }}>
            AI Knowledge Base
          </h2>
        </div>
        <p className="text-xs leading-relaxed" style={{ color: C.textMuted }}>
          Persisted directly to your campaign and shared with both the{" "}
          <strong>AI Verifier Agent</strong> (for accurate judging) and the{" "}
          <strong>Participant AI Submission Helper</strong> (so entries stay on-brand).
        </p>
      </div>

      <SectionCard
        icon={<FileText size={16} />}
        title="Brand, Technical & Judging Context"
        subtitle="Optional but strongly recommended for higher-quality submissions"
      >
        <textarea
          className={inp}
          style={{ ...inpStyle, resize: "vertical" }}
          rows={10}
          maxLength={10000}
          placeholder={
            "Paste key talking points, docs, hackathon specs, or judging context…\n\n" +
            "• Product mission & what makes it unique on Stellar\n" +
            "• Required Soroban contract / SDK features or brand messaging\n" +
            "• What separates a 90/100 winning submission from a generic entry\n" +
            "• Common mistakes or off-topic content to reject"
          }
          value={form.knowledgeBase}
          onChange={(e) => set("knowledgeBase", e.target.value)}
        />
        <div className="flex items-center justify-between">
          <p className="text-xs" style={{ color: C.textMuted }}>
            {form.knowledgeBase.length.toLocaleString()} / 10,000 characters
          </p>
          {form.knowledgeBase.trim().length > 0 && (
            <PillBadge label="Saved to AI Verifier & Helper" variant="green" />
          )}
        </div>
      </SectionCard>
    </div>
  );
}

// ── Step 4: Rewards & Payouts ─────────────────────────────────────────────────

function RewardsStep({
  form,
  set,
  balanceXlm,
  funding,
  onFundFaucet,
}: {
  form: CampaignFormState;
  set: <K extends keyof CampaignFormState>(k: K, v: CampaignFormState[K]) => void;
  balanceXlm: number | null;
  funding: boolean;
  onFundFaucet: () => void;
}) {
  const C = useC();
  const inpStyle = {
    background: C.input,
    border: `1px solid ${C.border}`,
    color: C.text,
  };

  const tierSum = form.prizeTiers.reduce(
    (acc, t) => acc + (Number(t.pct) || 0),
    0,
  );
  const insufficientBalance =
    balanceXlm !== null && form.rewardAmount > balanceXlm - 1; // keep ~1 XLM reserve

  const updateTier = (idx: number, patch: Partial<PrizeTier>) => {
    const next = form.prizeTiers.map((t, i) =>
      i === idx ? { ...t, ...patch } : t,
    );
    set("prizeTiers", next);
  };

  const addTier = () => {
    if (form.prizeTiers.length >= 10) return;
    const rank = form.prizeTiers.length + 1;
    const suffix =
      rank === 1 ? "st" : rank === 2 ? "nd" : rank === 3 ? "rd" : "th";
    const currentSum = form.prizeTiers.reduce(
      (acc, t) => acc + (Number(t.pct) || 0),
      0,
    );
    const defaultPct = Math.max(1, 100 - currentSum);
    set("prizeTiers", [
      ...form.prizeTiers,
      { rank, label: `${rank}${suffix} Place`, pct: defaultPct },
    ]);
  };

  const removeTier = (idx: number) => {
    if (form.prizeTiers.length <= 1) return;
    const next = form.prizeTiers
      .filter((_, i) => i !== idx)
      .map((t, i) => ({ ...t, rank: i + 1 }));
    set("prizeTiers", next);
  };

  const estimatedPerWinner =
    form.payoutMode === "lucky_draw" && form.numWinners > 0
      ? +(form.rewardAmount / form.numWinners).toFixed(2)
      : form.payoutMode === "ranked_tiers" && form.prizeTiers[0]
        ? +((form.rewardAmount * form.prizeTiers[0].pct) / 100).toFixed(2)
        : form.maxParticipants > 0
          ? +(form.rewardAmount / form.maxParticipants).toFixed(2)
          : 0;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-semibold text-base mb-0.5" style={{ color: C.text }}>
          Rewards &amp; Payout Settlement
        </h2>
        <p className="text-xs" style={{ color: C.textMuted }}>
          100% of your XLM pool goes into the Soroban escrow vault — 0% platform
          fee and 0 XLM gas via Fee-Bump sponsorship.
        </p>
      </div>

      {/* Payout Mode */}
      <SectionCard
        icon={<BarChart2 size={16} />}
        title="Payout Mode"
        subtitle="Choose how verified winners split the XLM prize pool"
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(
            [
              {
                key: "equal_verified",
                label: "Verified Equal Split",
                badge: "Everyone Verified",
                desc: "Split evenly among all AI-approved participants.",
              },
              {
                key: "ranked_tiers",
                label: "Ranked Prize Tiers",
                badge: "1st / 2nd / 3rd",
                desc: "Top AI-scored (or creator-ranked) winners split by %.",
              },
              {
                key: "lucky_draw",
                label: "Verified Lucky Draw",
                badge: "Random Winners",
                desc: "Deterministic draw among verified entries.",
              },
            ] as const
          ).map((opt) => {
            const sel = form.payoutMode === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => set("payoutMode", opt.key)}
                className="text-left rounded-xl p-3.5 transition-all cursor-pointer"
                style={{
                  background: sel ? C.amberBg : C.cardAlt,
                  border: `1.5px solid ${sel ? C.amber : C.border}`,
                }}
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <div
                    className="w-3.5 h-3.5 rounded-full border-2 flex items-center justify-center shrink-0"
                    style={{ borderColor: sel ? C.amber : C.borderStrong }}
                  >
                    {sel && (
                      <div
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ background: C.amber }}
                      />
                    )}
                  </div>
                  <span
                    className="text-xs font-semibold"
                    style={{ color: C.text }}
                  >
                    {opt.label}
                  </span>
                </div>
                <PillBadge label={opt.badge} variant={sel ? "amber" : "green"} />
                <p
                  className="text-[11px] mt-2 leading-snug"
                  style={{ color: C.textMuted }}
                >
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>

        {/* Ranked Prize Tiers editor */}
        {form.payoutMode === "ranked_tiers" && (
          <div className="pt-2 space-y-2.5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold" style={{ color: C.textMed }}>
                Prize Tier Breakdown
              </p>
              <span
                className="text-xs px-2 py-0.5 rounded-full font-semibold"
                style={{
                  background:
                    tierSum > 0 && tierSum <= 100 ? C.greenBg : C.errorBg,
                  color:
                    tierSum > 0 && tierSum <= 100 ? C.greenDark : C.error,
                }}
              >
                Allocated: {tierSum}%
              </span>
            </div>
            {form.prizeTiers.map((tier, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <span
                  className="w-7 text-xs font-bold text-center"
                  style={{ color: C.amber }}
                >
                  #{tier.rank}
                </span>
                <input
                  className={inp + " flex-1"}
                  style={inpStyle}
                  placeholder="Label (e.g. 1st Place)"
                  value={tier.label}
                  onChange={(e) => updateTier(idx, { label: e.target.value })}
                />
                <div className="relative w-24 shrink-0">
                  <input
                    type="number"
                    min={1}
                    max={100}
                    className={inp + " pr-7 text-right font-semibold"}
                    style={inpStyle}
                    value={tier.pct}
                    onChange={(e) =>
                      updateTier(idx, {
                        pct: Math.max(1, Math.min(100, Number(e.target.value))),
                      })
                    }
                  />
                  <span
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold"
                    style={{ color: C.textMuted }}
                  >
                    %
                  </span>
                </div>
                <span
                  className="w-20 text-right text-xs font-mono shrink-0"
                  style={{ color: C.textLight }}
                >
                  {((form.rewardAmount * tier.pct) / 100).toFixed(1)} XLM
                </span>
                <button
                  type="button"
                  onClick={() => removeTier(idx)}
                  disabled={form.prizeTiers.length <= 1}
                  className="p-2 rounded-lg transition-opacity hover:opacity-70 disabled:opacity-30 cursor-pointer"
                  style={{
                    background: C.sectionHead,
                    border: `1px solid ${C.border}`,
                    color: C.textMuted,
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={addTier}
              disabled={form.prizeTiers.length >= 10}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
              style={{
                background: C.amberBg,
                color: C.amber,
                border: `1px solid ${C.amberBorder}`,
              }}
            >
              <Plus size={12} /> Add Prize Tier
            </button>
          </div>
        )}

        {/* Lucky Draw winner count */}
        {form.payoutMode === "lucky_draw" && (
          <div className="pt-2">
            <Field
              label="Number of Winners"
              required
              helper={`Up to ${form.maxParticipants} max participants`}
            >
              <input
                type="number"
                min={1}
                max={form.maxParticipants}
                className={inp}
                style={{ ...inpStyle, maxWidth: "200px" }}
                value={form.numWinners}
                onChange={(e) => set("numWinners", Number(e.target.value))}
              />
            </Field>
          </div>
        )}
      </SectionCard>

      {/* Reward Pool */}
      <SectionCard
        icon={<Coins size={16} />}
        title="Stellar XLM Escrow Pool"
        subtitle="Locked in the Soroban questa_vault contract until verified settlement"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field
            label="Total Reward Pool (XLM)"
            required
            helper="100% goes to verified winners (0% platform fee)"
          >
            <input
              type="number"
              min={1}
              step={1}
              className={inp}
              style={inpStyle}
              value={form.rewardAmount}
              onChange={(e) => set("rewardAmount", Number(e.target.value))}
            />
          </Field>
          <Field label="Settlement Asset">
            <div
              className="py-2.5 px-3 rounded-lg text-sm font-semibold flex items-center justify-center gap-1.5"
              style={{
                background: C.amber,
                color: "#FFF8F0",
                border: `1px solid ${C.amber}`,
              }}
            >
              XLM <span className="text-xs opacity-80">(Stellar Native)</span>
            </div>
          </Field>
        </div>

        {/* Auto-Distribute toggle */}
        <div
          className="flex items-center justify-between rounded-xl px-4 py-3.5"
          style={{ background: C.cardAlt, border: `1px solid ${C.border}` }}
        >
          <div>
            <p className="text-sm font-medium" style={{ color: C.text }}>
              Auto-Distribute on Completion
            </p>
            <p className="text-xs mt-0.5" style={{ color: C.textMuted }}>
              {form.autoDistribute
                ? "AI Agent settles XLM payouts automatically when the campaign ends or fills."
                : "Manual review mode — inspect AI scores & click Confirm & Distribute Prizes when ready."}
            </p>
          </div>
          <Toggle
            checked={form.autoDistribute}
            onChange={(v) => set("autoDistribute", v)}
          />
        </div>

        {/* Honest 1:1 Escrow Breakdown */}
        <div
          className="rounded-xl p-4 space-y-2"
          style={{ background: C.sectionHead, border: `1px solid ${C.border}` }}
        >
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold" style={{ color: C.text }}>
              Total Escrow Deposit
            </p>
            <p className="text-base font-bold" style={{ color: C.amber }}>
              {form.rewardAmount} XLM
            </p>
          </div>
          <div className="space-y-1 pt-1 text-xs" style={{ color: C.textMuted }}>
            <div className="flex justify-between">
              <span>Escrowed Prize Pool</span>
              <span style={{ color: C.textMed }}>{form.rewardAmount} XLM</span>
            </div>
            <div className="flex justify-between">
              <span>Platform Fee</span>
              <span style={{ color: C.greenDark, fontWeight: 600 }}>
                0 XLM (0%)
              </span>
            </div>
            <div className="flex justify-between">
              <span>Network Gas (Fee-Bump Sponsored)</span>
              <span style={{ color: C.greenDark, fontWeight: 600 }}>
                0 XLM (Sponsored)
              </span>
            </div>
            <div className="flex justify-between">
              <span>
                {form.payoutMode === "ranked_tiers"
                  ? "1st Place Estimate"
                  : "Estimated Per Winner"}
              </span>
              <span style={{ color: C.textMed }}>{estimatedPerWinner} XLM</span>
            </div>
          </div>
        </div>

        {/* Balance check + Faucet shortcut */}
        {balanceXlm !== null && (
          <div
            className="rounded-xl p-3.5 flex items-center justify-between gap-3 flex-wrap"
            style={{
              background: insufficientBalance ? C.errorBg : C.greenBg,
              border: `1px solid ${insufficientBalance ? C.errorBorder : C.greenBorder}`,
            }}
          >
            <div className="flex items-start gap-2">
              {insufficientBalance ? (
                <AlertCircle
                  size={15}
                  className="shrink-0 mt-0.5"
                  style={{ color: C.error }}
                />
              ) : (
                <ShieldCheck
                  size={15}
                  className="shrink-0 mt-0.5"
                  style={{ color: C.greenDark }}
                />
              )}
              <p
                className="text-xs"
                style={{ color: insufficientBalance ? C.error : C.greenDark }}
              >
                {insufficientBalance
                  ? `Balance is ${balanceXlm.toFixed(2)} XLM — you need at least ${(form.rewardAmount + 1).toFixed(0)} XLM (pool + 1 XLM account reserve).`
                  : `Wallet balance: ${balanceXlm.toFixed(2)} XLM — ready to fund escrow.`}
              </p>
            </div>
            {insufficientBalance && (
              <button
                type="button"
                onClick={onFundFaucet}
                disabled={funding}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer shrink-0"
                style={{ background: C.amber, color: "#FFF8F0" }}
              >
                {funding ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Droplets size={12} />
                )}
                Fund Testnet XLM
              </button>
            )}
          </div>
        )}
      </SectionCard>
    </div>
  );
}

// ── Sidebar: Campaign Copilot ─────────────────────────────────────────────────

function CopilotPanel({ onApply }: { onApply: (config: ComposeOutput) => void }) {
  const C = useC();
  const [brief, setBrief] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ComposeOutput | null>(null);
  const [error, setError] = useState("");
  const [applied, setApplied] = useState(false);

  const run = async () => {
    if (!brief.trim()) return;
    setLoading(true);
    setError("");
    setResult(null);
    setApplied(false);
    try {
      const res = await fetch("/api/agent/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "compose", brief: brief.trim() }),
      });
      const json = (await res.json()) as ComposeOutput & { error?: string };
      if (!res.ok || json.error) {
        throw new Error(json.error || "Copilot failed. Please try again.");
      }
      setResult(json);
    } catch (e: unknown) {
      setError(toastMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const apply = () => {
    if (!result) return;
    onApply(result);
    setApplied(true);
  };

  return (
    <div
      className="rounded-2xl overflow-hidden"
      style={{ border: `1px solid ${C.border}` }}
    >
      <div
        className="px-4 py-3 flex items-center gap-2.5"
        style={{
          background: C.sectionHead,
          borderBottom: `1px solid ${C.border}`,
        }}
      >
        <div
          className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
          style={{ background: "linear-gradient(135deg, #B9752B, #7C3AED)" }}
        >
          <Wand2 size={13} color="#FFF" />
        </div>
        <div>
          <p className="text-xs font-bold" style={{ color: C.text }}>
            Campaign Copilot
          </p>
          <p className="text-[10px]" style={{ color: C.textMuted }}>
            Describe → auto-fill all v2 fields
          </p>
        </div>
        <div
          className="ml-auto text-[10px] px-1.5 py-0.5 rounded font-semibold"
          style={{
            background: C.amberBg,
            color: C.amber,
            border: `1px solid ${C.amberBorder}`,
          }}
        >
          AI
        </div>
      </div>

      <div className="p-4 space-y-3" style={{ background: C.card }}>
        <textarea
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && brief.trim()) {
              e.preventDefault();
              run();
            }
          }}
          placeholder="e.g. '48-hour Stellar Soroban hackathon with 500 XLM split across top 3 builders, judged on technical depth and UX'"
          rows={3}
          className="w-full rounded-xl px-3.5 py-2.5 text-xs resize-none focus:outline-none"
          style={{
            background: C.input,
            border: `1px solid ${C.border}`,
            color: C.text,
          }}
        />

        <button
          type="button"
          onClick={run}
          disabled={!brief.trim() || loading}
          className="w-full flex items-center justify-center gap-2 py-2 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
          style={{ background: C.amber, color: "#FFF8F0" }}
        >
          {loading ? (
            <>
              <Loader2 size={12} className="animate-spin" /> Generating…
            </>
          ) : (
            <>
              <Wand2 size={12} /> Generate Campaign
            </>
          )}
        </button>

        {error && (
          <p className="text-xs" style={{ color: C.error }}>
            {error}
          </p>
        )}

        {result && !applied && (
          <div className="space-y-2 pt-1">
            <div
              className="rounded-xl p-3 space-y-2"
              style={{ background: C.sectionHead }}
            >
              <p className="text-xs font-semibold" style={{ color: C.text }}>
                {result.title}
              </p>
              <p
                className="text-[11px] leading-relaxed"
                style={{ color: C.textMuted }}
              >
                {result.description}
              </p>
              <div className="flex flex-wrap gap-1 mt-1">
                {[
                  result.category,
                  result.payout_mode.replace("_", " "),
                  `${result.duration_days}d`,
                  `${result.reward_suggestion} XLM`,
                  `${result.max_participants} spots`,
                ].map((tag) => (
                  <span
                    key={tag}
                    className="text-[10px] px-1.5 py-0.5 rounded capitalize"
                    style={{ background: C.amberBg, color: C.amber }}
                  >
                    {tag}
                  </span>
                ))}
              </div>
              {result.reasoning && (
                <p
                  className="text-[10px] italic"
                  style={{ color: C.textMuted }}
                >
                  {result.reasoning}
                </p>
              )}
            </div>

            {result.economic_warning && (
              <div
                className="rounded-lg p-2.5 flex items-start gap-2"
                style={{
                  background: C.amberBg,
                  border: `1px solid ${C.amberBorder}`,
                }}
              >
                <AlertCircle
                  size={11}
                  className="shrink-0 mt-0.5"
                  style={{ color: C.amber }}
                />
                <p className="text-[10px]" style={{ color: C.textLight }}>
                  {result.economic_warning}
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={apply}
              className="w-full flex items-center justify-center gap-2 py-2 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80 cursor-pointer"
              style={{
                background: C.greenBg,
                color: C.greenDark,
                border: `1px solid ${C.greenBorder}`,
              }}
            >
              <CheckCircle2 size={12} /> Apply All Fields
            </button>
          </div>
        )}

        {applied && (
          <div
            className="flex items-center gap-2 justify-center py-1"
            style={{ color: C.greenDark }}
          >
            <CheckCircle2 size={13} />
            <p className="text-xs font-medium">
              Applied! Review each step before launching.
            </p>
          </div>
        )}

        <p
          className="text-[10px] text-center"
          style={{ color: C.textMuted }}
        >
          Fills category, rubric, prize tiers, XLM pool, duration &amp; rules.
        </p>
      </div>
    </div>
  );
}

// ── Sidebar: Campaign Summary (Step 4) ────────────────────────────────────────

function CampaignSummary({ form }: { form: CampaignFormState }) {
  const C = useC();
  const fmt = (d: string) =>
    d
      ? new Date(d).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : "—";

  const catLabel =
    CATEGORY_OPTIONS.find((c) => c.key === form.category)?.label ??
    form.category;

  const modeLabel =
    form.payoutMode === "ranked_tiers"
      ? "Ranked Prize Tiers"
      : form.payoutMode === "lucky_draw"
        ? "Verified Lucky Draw"
        : "Verified Equal Split";

  return (
    <div
      className="rounded-2xl overflow-hidden"
      style={{ border: `1px solid ${C.border}` }}
    >
      <div
        className="px-5 py-3.5"
        style={{
          background: C.sectionHead,
          borderBottom: `1px solid ${C.border}`,
        }}
      >
        <p className="text-sm font-bold" style={{ color: C.text }}>
          Escrow Summary
        </p>
      </div>
      <div className="p-5 space-y-3" style={{ background: C.card }}>
        {[
          { label: "Title", value: form.title || "Untitled Campaign" },
          { label: "Category", value: catLabel },
          { label: "Organization", value: form.org || "—" },
          {
            label: "Ends",
            value: `${fmt(form.endDate)}, ${form.endTime || "—"}`,
          },
          { label: "Capacity", value: `${form.maxParticipants} spots` },
        ].map((row) => (
          <div
            key={row.label}
            className="flex items-start justify-between gap-2"
          >
            <p className="text-xs" style={{ color: C.textMuted }}>
              {row.label}
            </p>
            <p
              className="text-xs font-medium text-right"
              style={{ color: C.text }}
            >
              {row.value}
            </p>
          </div>
        ))}
        <div className="flex items-center justify-between">
          <p className="text-xs" style={{ color: C.textMuted }}>
            Payout Mode
          </p>
          <PillBadge label={modeLabel} />
        </div>
        <div
          className="pt-3 mt-1 border-t"
          style={{ borderColor: C.border }}
        >
          <p className="text-xs mb-1" style={{ color: C.textMuted }}>
            Total Soroban Escrow
          </p>
          <p className="text-lg font-bold" style={{ color: C.amber }}>
            {form.rewardAmount} XLM
          </p>
          <p className="text-xs mt-0.5" style={{ color: C.greenDark }}>
            0% platform fee · 0 XLM gas
          </p>
        </div>
      </div>
    </div>
  );
}

// ── Step Indicator ────────────────────────────────────────────────────────────
const STEPS = [
  { icon: <FileText size={16} />, label: "Basic Info", sub: "Category & identity" },
  { icon: <Zap size={16} />, label: "Setup", sub: "Rules & timeline" },
  { icon: <Sparkles size={16} />, label: "AI Knowledge", sub: "Brand & judging docs" },
  { icon: <Coins size={16} />, label: "Rewards", sub: "XLM escrow & tiers" },
];

// ── Main Create Campaign Form (uses Privy hooks) ──────────────────────────────

function CreateCampaignContent() {
  const { login, getAccessToken } = usePrivy();
  const { signRawHash } = useSignRawHash();
  const {
    authenticated,
    stellarAddress,
    balanceXlm,
    refreshBalance,
  } = useAuthStore();
  const { dark } = useTheme();
  const { toast } = useToast();

  const C = dark ? DARK_C : LIGHT_C;
  const searchParams = useSearchParams();
  const draftId = searchParams.get("draft");

  const [step, setStep] = useState(0);
  const [form, setFormRaw] = useState<CampaignFormState>(INITIAL_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [txHash, setTxHash] = useState("");
  const [createdCampaignId, setCreatedCampaignId] = useState<number | null>(null);
  const [createdCheckinCode, setCreatedCheckinCode] = useState<string | null>(null);
  const [metadataError, setMetadataError] = useState("");
  const [retryingMetadata, setRetryingMetadata] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [fundingFaucet, setFundingFaucet] = useState(false);
  const [agentAddress, setAgentAddress] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/agent/address")
      .then((r) => r.json())
      .then((d) =>
        setAgentAddress(typeof d?.address === "string" ? d.address : null),
      )
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (step === 3 && stellarAddress) {
      refreshBalance();
    }
  }, [step, stellarAddress, refreshBalance]);

  // Load saved draft if ?draft=...
  useEffect(() => {
    if (!draftId || !stellarAddress) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const raw = localStorage.getItem(DRAFTS_KEY(stellarAddress));
        if (!raw) return;
        const drafts: CampaignDraft[] = JSON.parse(raw);
        const found = drafts.find((d) => d.id === draftId);
        if (!found) return;
        setFormRaw((prev) => ({
          ...prev,
          ...(found.form as Partial<CampaignFormState>),
        }));
        setStep(found.step);
      } catch {
        // Ignore corrupt storage
      }
    });
    return () => {
      cancelled = true;
    };
  }, [draftId, stellarAddress]);

  const set = <K extends keyof CampaignFormState>(
    k: K,
    v: CampaignFormState[K],
  ) => setFormRaw((prev) => ({ ...prev, [k]: v }));

  const handleSelectCategory = (cat: CampaignCategory) => {
    setFormRaw((prev) => ({
      ...prev,
      category: cat,
      rubric:
        cat === "hackathon"
          ? DEFAULT_HACKATHON_RUBRIC
          : cat === "contest"
            ? DEFAULT_CONTEST_RUBRIC
            : prev.rubric,
      payoutMode:
        cat === "hackathon" || cat === "contest"
          ? "ranked_tiers"
          : "equal_verified",
      autoDistribute: cat === "social" || cat === "irl",
    }));
  };

  const applyCopilot = (config: ComposeOutput) => {
    const newEndDate = config.duration_days
      ? new Date(Date.now() + Number(config.duration_days) * 86_400_000)
          .toISOString()
          .split("T")[0]
      : form.endDate;

    setFormRaw((prev) => ({
      ...prev,
      category: config.category ?? prev.category,
      title: config.title ?? prev.title,
      description: config.description ?? prev.description,
      questType: config.quest_type ?? prev.questType,
      entryCriteria: config.entry_criteria ?? prev.entryCriteria,
      minXlm: config.min_xlm ?? prev.minXlm,
      requiredHashtags: config.required_hashtags ?? prev.requiredHashtags,
      followHandle: config.follow_handle ?? prev.followHandle,
      rubric:
        config.rubric && config.rubric.length > 0 ? config.rubric : prev.rubric,
      payoutMode: config.payout_mode ?? prev.payoutMode,
      prizeTiers:
        config.prize_tiers && config.prize_tiers.length > 0
          ? config.prize_tiers
          : prev.prizeTiers,
      numWinners: config.num_winners ?? prev.numWinners,
      irlLocation: config.irl_location ?? prev.irlLocation,
      requirePhoto:
        typeof config.require_photo === "boolean"
          ? config.require_photo
          : prev.requirePhoto,
      rewardAmount: config.reward_suggestion ?? prev.rewardAmount,
      maxParticipants: config.max_participants ?? prev.maxParticipants,
      autoDistribute:
        config.category === "social" || config.category === "irl",
      endDate: newEndDate,
    }));
  };

  const saveDraft = () => {
    if (!stellarAddress) return;
    try {
      const raw = localStorage.getItem(DRAFTS_KEY(stellarAddress));
      const drafts: CampaignDraft[] = raw ? JSON.parse(raw) : [];
      const existingIdx = draftId
        ? drafts.findIndex((d) => d.id === draftId)
        : -1;
      const draft: CampaignDraft = {
        id: existingIdx >= 0 ? draftId! : Date.now().toString(),
        savedAt: Date.now(),
        step,
        form: { ...form } as unknown as Record<string, unknown>,
      };
      if (existingIdx >= 0) drafts[existingIdx] = draft;
      else drafts.unshift(draft);
      localStorage.setItem(DRAFTS_KEY(stellarAddress), JSON.stringify(drafts));
      setDraftSaved(true);
      setTimeout(() => setDraftSaved(false), 2000);
    } catch {
      // Storage restricted
    }
  };

  const handleFundFaucet = async () => {
    if (!authenticated || fundingFaucet) return;
    setFundingFaucet(true);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Please sign in again.");
      const res = await fetch("/api/stellar/faucet", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const json = (await res.json()) as {
        funded?: boolean;
        balanceXlm?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || "Faucet request failed.");
      }
      await refreshBalance();
      toast.success("Testnet XLM funded via Friendbot!");
    } catch (e: unknown) {
      toast.error(toastMessage(e));
    } finally {
      setFundingFaucet(false);
    }
  };

  const canNext = (): boolean => {
    if (step === 0) {
      return Boolean(
        form.title.trim() && form.description.trim() && form.org.trim(),
      );
    }
    if (step === 1) {
      if (!form.startDate || !form.endDate || form.maxParticipants <= 0)
        return false;
      const startDt = new Date(`${form.startDate}T${form.startTime}`);
      const endDt = new Date(`${form.endDate}T${form.endTime}`);
      if (isNaN(startDt.getTime()) || isNaN(endDt.getTime()) || endDt <= startDt)
        return false;

      if (form.category === "social") {
        if (
          (form.questType === "like_repost" ||
            form.questType === "quote_tweet") &&
          !form.targetTweetUrl.trim()
        )
          return false;
        if (form.questType === "follow" && !form.followHandle.trim())
          return false;
      }

      if (form.category === "hackathon" || form.category === "contest") {
        const sum = form.rubric.reduce(
          (acc, item) => acc + (Number(item.weight) || 0),
          0,
        );
        if (sum !== 100) return false;
        if (form.rubric.some((r) => !r.name.trim() || !r.description.trim()))
          return false;
      }

      if (form.category === "irl" && !form.irlLocation.trim()) return false;
      if (form.entryCriteria === "min_xlm" && !(form.minXlm > 0)) return false;
      return true;
    }
    if (step === 3) {
      if (!(form.rewardAmount > 0)) return false;
      if (form.payoutMode === "ranked_tiers") {
        if (form.prizeTiers.length === 0) return false;
        const validTiers = form.prizeTiers.every(
          (t) =>
            t.label.trim().length > 0 &&
            Number.isInteger(t.pct) &&
            t.pct >= 1 &&
            t.pct <= 100,
        );
        if (!validTiers) return false;
        const sum = form.prizeTiers.reduce((acc, t) => acc + t.pct, 0);
        if (sum <= 0 || sum > 100) return false;
      }
      if (
        form.payoutMode === "lucky_draw" &&
        !(
          Number.isInteger(form.numWinners) &&
          form.numWinners >= 1 &&
          form.numWinners <= form.maxParticipants
        )
      ) {
        return false;
      }
      return true;
    }
    return true;
  };

  const findLatestCreatorCampaignId = async (
    creatorAddr: string,
  ): Promise<number | null> => {
    const startAfter = await queryVaultStats()
      .then((stats) => Math.max(0, stats.total_campaigns - 100))
      .catch(() => 0);
    const onChainList = await queryVaultCampaigns(100, startAfter);
    const myCampaigns = onChainList
      .filter((c) => c.creator === creatorAddr)
      .sort((a, b) => b.id - a.id);
    return myCampaigns[0]?.id ?? null;
  };

  const persistCampaignMetadata = async (
    campaignId: number,
    createTxHash: string,
  ): Promise<void> => {
    const token = await getAccessToken();
    if (!token) {
      throw new Error(
        "Session expired before campaign metadata could be saved. Please sign in and retry.",
      );
    }

    const metaRes = await fetch("/api/campaigns", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        campaign_id: campaignId,
        org_name: form.org.trim(),
        category: form.category,
        title: form.title.trim(),
        description: form.description.trim(),
        quest_type: form.questType,
        entry_criteria: form.entryCriteria,
        min_xlm: form.entryCriteria === "min_xlm" ? form.minXlm : null,
        required_hashtags:
          form.category === "social"
            ? form.requiredHashtags.trim() || null
            : null,
        tag_accounts:
          form.category === "social" ? form.tagAccounts.trim() || null : null,
        target_tweet_url:
          form.category === "social" &&
          (form.questType === "like_repost" ||
            form.questType === "quote_tweet")
            ? form.targetTweetUrl.trim() || null
            : null,
        follow_handle:
          form.category === "social" && form.questType === "follow"
            ? form.followHandle.trim().replace(/^@/, "") || null
            : null,
        rubric:
          form.category === "hackathon" || form.category === "contest"
            ? form.rubric
            : null,
        payout_mode: form.payoutMode,
        prize_tiers:
          form.payoutMode === "ranked_tiers" ? form.prizeTiers : null,
        num_winners:
          form.payoutMode === "lucky_draw" ? form.numWinners : null,
        knowledge_base: form.knowledgeBase.trim() || null,
        irl_location:
          form.category === "irl" ? form.irlLocation.trim() || null : null,
        require_photo: form.category === "irl" ? form.requirePhoto : false,
        create_tx_hash: createTxHash,
        auto_verify: true,
        auto_distribute: form.autoDistribute,
      }),
    });

    const metaJson = (await metaRes.json().catch(() => ({}))) as {
      checkinCode?: string | null;
      error?: string;
    };

    if (!metaRes.ok) {
      throw new Error(
        metaJson.error ||
          `Failed to save campaign metadata (HTTP ${metaRes.status}).`,
      );
    }

    if (metaJson.checkinCode) {
      setCreatedCheckinCode(metaJson.checkinCode);
    }

    // Fire-and-forget subscriber notification
    const catLabel =
      CATEGORY_OPTIONS.find((c) => c.key === form.category)?.label ??
      form.category;
    fetch("/api/notify-quest", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: form.title.trim(),
        platform: catLabel,
        rewardXlm: String(form.rewardAmount),
      }),
    }).catch(() => {});
  };

  const handleRetryMetadata = async () => {
    if (!stellarAddress || !txHash || retryingMetadata) return;
    setRetryingMetadata(true);
    try {
      const targetId =
        createdCampaignId ?? (await findLatestCreatorCampaignId(stellarAddress));
      if (!targetId) {
        throw new Error(
          "Could not locate the newly created on-chain campaign ID yet. Please try again in a few seconds.",
        );
      }
      setCreatedCampaignId(targetId);
      await persistCampaignMetadata(targetId, txHash);
      setMetadataError("");
      toast.success("Campaign metadata saved!");
    } catch (e: unknown) {
      const msg = toastMessage(e);
      setMetadataError(msg);
      toast.error(msg, 0);
    } finally {
      setRetryingMetadata(false);
    }
  };

  const handleSubmit = async () => {
    if (!authenticated || !stellarAddress) {
      login();
      return;
    }
    if (!canNext()) {
      setSubmitError("Please check your campaign details before launching.");
      return;
    }

    setSubmitError("");
    setMetadataError("");
    setSubmitting(true);
    try {
      const startMs = new Date(`${form.startDate}T${form.startTime}`).getTime();
      const endMs = new Date(`${form.endDate}T${form.endTime}`).getTime();
      const durationSecs = Math.max(
        600,
        Math.round((endMs - startMs) / 1000),
      );

      const operator = agentAddress || stellarAddress;

      // 1. Build unsigned Soroban create_campaign transaction
      setSubmitStatus("Building Soroban escrow transaction…");
      const { xdr, txHashHex } = await buildCreateCampaignTx({
        creator: stellarAddress,
        operator,
        title: form.title.trim(),
        category: form.category,
        rewardPoolXlm: form.rewardAmount,
        durationSecs,
        maxParticipants: form.maxParticipants,
      });

      // 2. Sign via Privy embedded Stellar wallet & sponsor gas (0 XLM fee)
      setSubmitStatus("Signing with Privy & sponsoring gas (0 XLM)…");
      const sponsored = await signAndSponsorTx(
        xdr,
        txHashHex,
        stellarAddress,
        signRawHash,
        getAccessToken,
      );

      setTxHash(sponsored.txHash);

      // 3. Confirm on-chain so we can read the new campaign_id reliably
      setSubmitStatus("Confirming escrow on Stellar Soroban…");
      await pollStellarTx(sponsored.txHash, {
        timeoutMs: 30_000,
        intervalMs: 1_500,
      });

      // 4. Query newly created campaign_id from Soroban vault (handles >100 campaigns)
      setSubmitStatus("Saving v2 metadata & AI configuration…");
      let metadataFailedMsg = "";
      try {
        const newCampaignId = await findLatestCreatorCampaignId(stellarAddress);
        if (!newCampaignId) {
          throw new Error(
            "Escrow confirmed on Stellar, but the new on-chain campaign ID could not be resolved yet.",
          );
        }
        setCreatedCampaignId(newCampaignId);
        await persistCampaignMetadata(newCampaignId, sponsored.txHash);
      } catch (metaErr: unknown) {
        metadataFailedMsg = toastMessage(metaErr);
        setMetadataError(metadataFailedMsg);
      }

      // Remove draft if launched from draft and metadata succeeded
      if (draftId && !metadataFailedMsg) {
        try {
          const raw = localStorage.getItem(DRAFTS_KEY(stellarAddress));
          if (raw) {
            const remaining = (JSON.parse(raw) as CampaignDraft[]).filter(
              (d) => d.id !== draftId,
            );
            localStorage.setItem(
              DRAFTS_KEY(stellarAddress),
              JSON.stringify(remaining),
            );
          }
        } catch {
          // Ignore storage errors
        }
      }

      await refreshBalance();
      setSubmitted(true);
      if (metadataFailedMsg) {
        toast.warning(
          "Escrow funded on Stellar, but saving metadata failed — use Retry below.",
          0,
        );
      } else {
        toast.success("Campaign escrowed on Stellar Soroban!");
      }
    } catch (e: unknown) {
      const msg = toastMessage(e);
      setSubmitError(msg);
      toast.error(msg, 0);
    } finally {
      setSubmitting(false);
      setSubmitStatus("");
    }
  };

  // ── Success / Partial-Sync Screen ───────────────────────────────────────────
  if (submitted) {
    return (
      <ColorCtx.Provider value={C}>
        <div
          className="min-h-screen flex flex-col items-center justify-center gap-6 px-4 py-12"
          style={{
            background: C.page,
            fontFamily: "var(--font-outfit), system-ui, sans-serif",
          }}
        >
          <div
            className="w-16 h-16 rounded-full flex items-center justify-center"
            style={{
              background: metadataError ? C.amberBg : C.greenBg,
              border: `2px solid ${metadataError ? C.amberBorder : C.greenBorder}`,
            }}
          >
            {metadataError ? (
              <AlertCircle size={34} style={{ color: C.amber }} />
            ) : (
              <CheckCircle2 size={34} style={{ color: C.greenDark }} />
            )}
          </div>
          <div className="text-center max-w-md">
            <h2
              className="text-2xl font-bold mb-2"
              style={{ color: C.text, letterSpacing: "-0.02em" }}
            >
              {metadataError
                ? "Escrow Funded — Metadata Sync Needed"
                : "Campaign Live on Stellar!"}
            </h2>
            <p className="text-sm" style={{ color: C.textMuted }}>
              {metadataError
                ? `Your ${form.rewardAmount} XLM escrow is confirmed on Stellar, but saving campaign metadata to Questa failed. Retry below so your rubric, knowledge base, and QR settings are persisted.`
                : `${form.rewardAmount} XLM is locked in the Soroban vault with 0% platform fee and 0 XLM gas. Share your Live QR Studio or manage submissions in the AI Judge dashboard.`}
            </p>
          </div>

          {metadataError && (
            <div
              className="rounded-2xl p-4 max-w-md w-full space-y-3"
              style={{
                background: C.errorBg,
                border: `1px solid ${C.errorBorder}`,
              }}
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle
                  size={16}
                  className="shrink-0 mt-0.5"
                  style={{ color: C.error }}
                />
                <p className="text-xs leading-relaxed" style={{ color: C.error }}>
                  {metadataError}
                </p>
              </div>
              <button
                type="button"
                onClick={handleRetryMetadata}
                disabled={retryingMetadata}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-85 disabled:opacity-40 cursor-pointer"
                style={{ background: C.amber, color: "#FFF8F0" }}
              >
                {retryingMetadata ? (
                  <>
                    <Loader2 size={13} className="animate-spin" /> Retrying
                    Metadata Save…
                  </>
                ) : (
                  <>Retry Saving Metadata</>
                )}
              </button>
            </div>
          )}

          {createdCheckinCode && (
            <div
              className="rounded-2xl p-4 max-w-md w-full text-center"
              style={{
                background: C.amberBg,
                border: `1px solid ${C.amberBorder}`,
              }}
            >
              <p
                className="text-xs font-semibold uppercase tracking-wider mb-1"
                style={{ color: C.amber }}
              >
                IRL Event Check-In Code
              </p>
              <p
                className="text-2xl font-mono font-bold tracking-widest"
                style={{ color: C.text }}
              >
                {createdCheckinCode}
              </p>
              <p className="text-xs mt-1" style={{ color: C.textMuted }}>
                Automatically embedded in your Live QR Studio screen.
              </p>
            </div>
          )}

          {txHash && (
            <div
              className="rounded-2xl p-5 max-w-md w-full text-center"
              style={{
                background: C.card,
                border: `1px solid ${C.greenBorder}`,
              }}
            >
              <p className="text-xs mb-1" style={{ color: C.textMuted }}>
                Soroban Escrow Transaction Confirmed
              </p>
              <p
                className="text-xs font-mono break-all mb-3"
                style={{ color: C.textMed }}
              >
                {txHash}
              </p>
              <a
                href={stellarTxUrl(txHash)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-semibold hover:opacity-75 transition-opacity"
                style={{ color: C.amber }}
              >
                <ExternalLink size={12} /> View on Stellar Expert
              </a>
            </div>
          )}

          <div className="flex flex-wrap justify-center gap-3">
            {createdCampaignId && (
              <>
                <Link
                  href={`/campaigns/${createdCampaignId}/live`}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-full text-sm font-semibold transition-opacity hover:opacity-85"
                  style={{ background: C.amber, color: "#FFF8F0" }}
                >
                  <Radio size={15} /> Open Live QR Studio
                </Link>
                <Link
                  href={`/campaigns/${createdCampaignId}`}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-full text-sm font-semibold transition-opacity hover:opacity-85"
                  style={{ background: C.text, color: C.page }}
                >
                  Admin AI Judge <ArrowRight size={14} />
                </Link>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setSubmitted(false);
                setTxHash("");
                setCreatedCampaignId(null);
                setCreatedCheckinCode(null);
                setMetadataError("");
                setFormRaw(INITIAL_FORM);
                setStep(0);
              }}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-full text-sm font-semibold transition-opacity hover:opacity-80 cursor-pointer"
              style={{
                background: C.card,
                color: C.textMed,
                border: `1px solid ${C.border}`,
              }}
            >
              Create Another
            </button>
          </div>
        </div>
      </ColorCtx.Provider>
    );
  }

  // ── Page ────────────────────────────────────────────────────────────────────
  return (
    <ColorCtx.Provider value={C}>
      <div
        className="min-h-screen"
        style={{
          background: C.page,
          fontFamily: "var(--font-outfit), system-ui, sans-serif",
        }}
      >
        <AppNav />

        {/* Signature warm accent strip */}
        <div className="flex" style={{ height: "3px" }}>
          {[C.beige, C.green, C.amber, C.text].map((c) => (
            <div key={c} className="flex-1" style={{ background: c }} />
          ))}
        </div>

        <div className="max-w-5xl mx-auto px-4 md:px-8 py-10">
          {/* Heading */}
          <div className="mb-8">
            <h1
              className="font-bold mb-1"
              style={{
                fontSize: "clamp(24px, 3vw, 36px)",
                letterSpacing: "-0.025em",
                color: C.text,
              }}
            >
              Create Campaign
            </h1>
            <p className="text-sm" style={{ color: C.textMuted }}>
              Launch a Social Quest, Hackathon, Creative Contest, or IRL Event
              Bounty on Stellar with 0% fees and 0 XLM gas.
            </p>
          </div>

          {/* Step Indicator */}
          <div className="flex mb-0">
            {STEPS.map((s, i) => {
              const done = i < step;
              const current = i === step;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => done && setStep(i)}
                  className="flex-1 flex flex-col items-center pb-5 gap-1.5 transition-opacity"
                  style={{
                    cursor: done ? "pointer" : "default",
                    opacity: !done && !current ? 0.35 : 1,
                  }}
                >
                  <div
                    className="w-9 h-9 rounded-full flex items-center justify-center border-2 transition-all"
                    style={{
                      borderColor: current
                        ? C.amber
                        : done
                          ? C.green
                          : C.border,
                      background: current
                        ? C.amberBg
                        : done
                          ? C.greenBg
                          : C.card,
                      color: current
                        ? C.amber
                        : done
                          ? C.greenDark
                          : C.textMuted,
                    }}
                  >
                    {done ? <CheckCircle2 size={16} /> : s.icon}
                  </div>
                  <p
                    className="text-xs font-semibold"
                    style={{
                      color: current
                        ? C.text
                        : done
                          ? C.greenDark
                          : C.textMuted,
                    }}
                  >
                    {s.label}
                  </p>
                  <p
                    className="text-[10px] text-center hidden lg:block"
                    style={{ color: C.textMuted }}
                  >
                    {s.sub}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Progress bar */}
          <div
            className="h-0.5 mb-10 rounded-full"
            style={{ background: C.border }}
          >
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${((step + 1) / 4) * 100}%`,
                background: C.amber,
              }}
            />
          </div>

          {/* Body Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2">
              {step === 0 && (
                <BasicInfoStep
                  form={form}
                  set={set}
                  onSelectCategory={handleSelectCategory}
                />
              )}
              {step === 1 && <AdaptiveSetupStep form={form} set={set} />}
              {step === 2 && <AIKnowledgeStep form={form} set={set} />}
              {step === 3 && (
                <RewardsStep
                  form={form}
                  set={set}
                  balanceXlm={balanceXlm}
                  funding={fundingFaucet}
                  onFundFaucet={handleFundFaucet}
                />
              )}

              {/* Submit error banner */}
              {submitError && (
                <div
                  className="mt-6 rounded-xl p-4 flex items-start gap-3"
                  style={{
                    background: C.errorBg,
                    border: `1px solid ${C.errorBorder}`,
                  }}
                >
                  <AlertCircle
                    size={15}
                    className="shrink-0 mt-0.5"
                    style={{ color: C.error }}
                  />
                  <p
                    className="text-sm font-medium flex-1"
                    style={{ color: C.error }}
                  >
                    {submitError}
                  </p>
                  <button
                    type="button"
                    onClick={() => setSubmitError("")}
                    className="shrink-0 text-xs hover:opacity-70 cursor-pointer"
                    style={{ color: C.error }}
                  >
                    ✕
                  </button>
                </div>
              )}

              {/* Step Navigation */}
              <div
                className="flex items-center justify-between mt-10 pt-6 gap-2 flex-wrap"
                style={{ borderTop: `1px solid ${C.border}` }}
              >
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setStep((s) => Math.max(0, s - 1))}
                    disabled={step === 0 || submitting}
                    className="flex items-center gap-1.5 px-5 py-2.5 rounded-full text-sm font-medium transition-opacity disabled:opacity-30 hover:opacity-70 cursor-pointer"
                    style={{
                      color: C.textMed,
                      border: `1px solid ${C.border}`,
                      background: C.card,
                    }}
                  >
                    <ArrowLeft size={14} /> Previous
                  </button>
                  <button
                    type="button"
                    onClick={saveDraft}
                    disabled={!stellarAddress || submitting}
                    title={
                      stellarAddress
                        ? "Save draft locally"
                        : "Sign in to save drafts"
                    }
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-full text-sm font-medium transition-opacity hover:opacity-70 disabled:opacity-30 cursor-pointer"
                    style={{
                      color: C.textMuted,
                      border: `1px solid ${C.border}`,
                      background: C.card,
                    }}
                  >
                    {draftSaved ? (
                      <>
                        <Check size={13} style={{ color: C.greenDark }} /> Saved
                      </>
                    ) : (
                      <>
                        <Save size={13} /> Save Draft
                      </>
                    )}
                  </button>
                </div>

                {step < 3 ? (
                  <button
                    type="button"
                    onClick={() => setStep((s) => s + 1)}
                    disabled={!canNext()}
                    className="flex items-center gap-1.5 px-7 py-2.5 rounded-full text-sm font-semibold transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
                    style={{ background: C.text, color: C.page }}
                  >
                    Next <ArrowRight size={14} />
                  </button>
                ) : !authenticated ? (
                  <button
                    type="button"
                    onClick={() => login()}
                    className="flex items-center gap-1.5 px-7 py-2.5 rounded-full text-sm font-semibold transition-opacity hover:opacity-85 cursor-pointer"
                    style={{ background: C.amber, color: "#FFF8F0" }}
                  >
                    Sign In to Launch <ArrowRight size={14} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={submitting || !canNext() || !stellarAddress}
                    className="flex items-center gap-2 px-7 py-2.5 rounded-full text-sm font-semibold transition-opacity hover:opacity-85 disabled:opacity-40 cursor-pointer"
                    style={{ background: C.amber, color: "#FFF8F0" }}
                  >
                    {submitting ? (
                      <>
                        <Loader2 size={14} className="animate-spin" />
                        {submitStatus || "Launching…"}
                      </>
                    ) : (
                      <>
                        Fund Escrow &amp; Launch <ArrowRight size={14} />
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            {/* Sidebar */}
            <div className="space-y-4">
              {step === 3 ? (
                <CampaignSummary form={form} />
              ) : (
                <CopilotPanel onApply={applyCopilot} />
              )}
            </div>
          </div>
        </div>
      </div>
    </ColorCtx.Provider>
  );
}

function CreateCampaignUnconfigured() {
  const { dark } = useTheme();
  const C = dark ? DARK_C : LIGHT_C;
  return (
    <div style={{ background: C.page, minHeight: "100vh" }}>
      <AppNav />
      <div className="max-w-md mx-auto px-4 py-24 text-center">
        <p className="text-sm font-medium" style={{ color: C.text }}>
          Privy authentication is not configured in this environment.
        </p>
      </div>
    </div>
  );
}

export default function CreateCampaignPageWrapper() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#F5F0E8] dark:bg-[#0D0A07]">
          <div className="w-6 h-6 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      {isPrivyConfigured ? (
        <CreateCampaignContent />
      ) : (
        <CreateCampaignUnconfigured />
      )}
    </Suspense>
  );
}
