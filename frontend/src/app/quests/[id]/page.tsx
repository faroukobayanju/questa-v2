"use client";

import { useState, useEffect, use, useRef, useCallback, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { usePrivy } from "@privy-io/react-auth";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Check,
  ExternalLink,
  Users,
  Coins,
  Clock,
  Trophy,
  Bot,
  Zap,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Shield,
  Code2,
  Palette,
  MapPin,
  Sparkles,
  Upload,
  Camera,
  X,
  QrCode,
  Award,
  Dice5,
  Split,
  GitBranch,
  Globe,
  XCircle,
  Wallet,
} from "lucide-react";
import AppNav from "@/components/AppNav";
import { isPrivyConfigured } from "@/components/Providers";
import { useToast } from "@/components/Toast";
import { useAuthStore } from "@/store/auth";
import { useTheme } from "@/store/theme";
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
  type CampaignCategory,
  type CampaignRow,
  type PayoutMode,
  type SubmissionWithVerdict,
} from "@/lib/supabase";

// ── Constants & Helpers ───────────────────────────────────────────────────────

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

function shortAddr(addr: string): string {
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-5)}`;
}

function formatXlm(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "0";
  if (amount >= 1000) return amount.toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (amount >= 10) return amount.toFixed(2).replace(/\.?0+$/, "");
  return amount.toFixed(3).replace(/\.?0+$/, "");
}

function formatCountdown(endsAtSec: number): string {
  const diff = Math.max(0, endsAtSec - Math.floor(Date.now() / 1000));
  if (diff <= 0) return "Ended";
  const days = Math.floor(diff / 86400);
  if (days >= 1) return `${days}d left`;
  const hours = Math.floor(diff / 3600);
  if (hours >= 1) return `${hours}h left`;
  return `${Math.max(1, Math.floor(diff / 60))}m left`;
}

const CATEGORY_META: Record<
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
    label: "Creative Contest",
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

const PAYOUT_META: Record<
  PayoutMode,
  { label: string; desc: string; Icon: React.ElementType }
> = {
  equal_verified: {
    label: "Equal Split",
    desc: "Reward pool is split equally among all AI-verified participants.",
    Icon: Split,
  },
  ranked_tiers: {
    label: "Ranked Prizes",
    desc: "Top entries earn tiered percentages of the reward pool.",
    Icon: Award,
  },
  lucky_draw: {
    label: "Lucky Draw",
    desc: "Verified entries enter a random draw for winner spots.",
    Icon: Dice5,
  },
};

function XLogo({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.741l7.73-8.835L1.254 2.25H8.08l4.253 5.622 5.911-5.622zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

interface PrivyActions {
  login: () => void;
  linkTwitter: () => Promise<void> | void;
  getAccessToken: () => Promise<string | null>;
}

interface VerifiedTweetPreview {
  text: string;
  author_name: string | null;
  author_handle: string | null;
  url: string;
}

// ── Step Indicator (Social 3-step) ────────────────────────────────────────────

function StepDot({
  n,
  current,
  dark,
}: {
  n: number;
  current: number;
  dark: boolean;
}) {
  const done = current > n;
  const active = current === n;
  return (
    <div className="flex items-center gap-1.5">
      <div
        className="w-6 h-6 rounded-full flex items-center justify-center text-[13px] font-bold shrink-0 transition-all"
        style={{
          background: done
            ? "#ADC6A32A"
            : active
              ? "#B9752B"
              : dark
                ? "#1E1812"
                : "#EFE8DC",
          color: done
            ? "#5A8A52"
            : active
              ? "#FFF8F0"
              : dark
                ? "#8A7968"
                : "#7A5D36",
          border: active
            ? "none"
            : `1px solid ${done ? "#ADC6A355" : dark ? "#2E241C" : "#DDD4C2"}`,
        }}
      >
        {done ? <Check size={10} /> : n}
      </div>
      {n < 3 && (
        <div
          className="h-px transition-all"
          style={{
            width: 18,
            background: done ? "#ADC6A366" : dark ? "#2E241C" : "#DDD4C2",
          }}
        />
      )}
    </div>
  );
}

// ── Main Inner Page ───────────────────────────────────────────────────────────

function QuestDetailInner({
  campaignId,
  privyActions,
}: {
  campaignId: number;
  privyActions: PrivyActions;
}) {
  const searchParams = useSearchParams();
  const checkinFromUrl = (searchParams.get("checkin") ?? "").trim().toUpperCase();

  const { dark } = useTheme();
  const { toast } = useToast();
  const {
    ready,
    authenticated,
    stellarAddress,
    twitter,
    displayName,
    avatarUrl,
    balanceXlm,
    activating,
    refreshProfile,
  } = useAuthStore();

  // Theme tokens
  const bg = dark ? "#0D0A07" : "#F5F0E8";
  const card = dark ? "#14100C" : "#FFFFFF";
  const card2 = dark ? "#0D0A07" : "#F8F4EC";
  const border = dark ? "#241D16" : "#E2DAC8";
  const border2 = dark ? "#30261D" : "#D9CEBC";
  const text = dark ? "#F5F0E8" : "#180E02";
  const textSub = dark ? "#B8A990" : "#6B4F2C";
  const textDim = dark ? "#8A7968" : "#8C6A3A";
  const hdBg = dark ? "#1A140F" : "#F2ECE0";

  // Campaign + on-chain + submissions data
  const [campaignRow, setCampaignRow] = useState<CampaignRow | null>(null);
  const [onChain, setOnChain] = useState<OnChainCampaign | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionWithVerdict[]>([]);
  const [payouts, setPayouts] = useState<OnChainPayoutRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState("");
  const [refreshingStatus, setRefreshingStatus] = useState(false);

  // Linking X state
  const [linkingX, setLinkingX] = useState(false);

  // Social Quest state
  const [socialStep, setSocialStep] = useState<1 | 2 | 3>(1);
  const [didSocialAction, setDidSocialAction] = useState(false);
  const [socialConfirmed, setSocialConfirmed] = useState(false);
  const [generatedPost, setGeneratedPost] = useState("");
  const [generating, setGenerating] = useState(false);
  const [copiedPost, setCopiedPost] = useState(false);
  const [postUrl, setPostUrl] = useState("");
  const [verifyingTweet, setVerifyingTweet] = useState(false);
  const [verifiedTweet, setVerifiedTweet] = useState<VerifiedTweetPreview | null>(
    null,
  );
  const [verifyError, setVerifyError] = useState("");

  // Hackathon form state
  const [projectTitle, setProjectTitle] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [demoUrl, setDemoUrl] = useState("");
  const [pitchText, setPitchText] = useState("");
  const [polishingPitch, setPolishingPitch] = useState(false);

  // Creative Contest form state
  const [contestUrl, setContestUrl] = useState("");
  const [contestDesc, setContestDesc] = useState("");

  // IRL Task form state
  const [checkinCode, setCheckinCode] = useState(checkinFromUrl);
  const [irlNote, setIrlNote] = useState("");

  // Shared Photo upload state (used by Creative Contest & IRL Task)
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  // Auto-fill check-in code whenever ?checkin= query param is present
  useEffect(() => {
    if (!checkinFromUrl) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) setCheckinCode(checkinFromUrl);
    });
    return () => {
      cancelled = true;
    };
  }, [checkinFromUrl]);

  // Clean up object URL for photo preview
  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
    };
  }, [photoPreview]);

  // Load campaign metadata + Soroban state + submissions + payouts
  const loadCampaignData = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!campaignId || Number.isNaN(campaignId)) {
        setPageError("Invalid campaign ID.");
        setLoading(false);
        return;
      }
      if (!opts?.silent) {
        setLoading(true);
        setPageError("");
      } else {
        setRefreshingStatus(true);
      }

      try {
        const [metaRow, chainData, subs] = await Promise.all([
          getCampaign(campaignId).catch(() => null),
          queryVaultCampaign(campaignId).catch(() => null),
          getCampaignSubmissions(campaignId).catch(() => []),
        ]);

        if (!metaRow && !chainData) {
          setPageError("Quest not found.");
          return;
        }

        setCampaignRow(metaRow);
        setOnChain(chainData);
        setSubmissions(subs);

        if (chainData?.status === "Distributed") {
          const onChainPayouts = await queryVaultPayouts(campaignId).catch(
            () => [],
          );
          setPayouts(onChainPayouts);
        }
      } catch (err) {
        setPageError(
          err instanceof Error ? err.message : "Failed to load quest.",
        );
      } finally {
        setLoading(false);
        setRefreshingStatus(false);
      }
    },
    [campaignId],
  );

  const [nowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = setTimeout(() => {
      void loadCampaignData();
    }, 0);
    return () => clearTimeout(id);
  }, [loadCampaignData]);

  // Current user's submission
  const mySubmission = stellarAddress
    ? submissions.find((s) => s.wallet_address === stellarAddress) ?? null
    : null;
  const mySubmissionId = mySubmission?.id ?? null;
  const mySubmissionVerdict = mySubmission?.agent_verdict ?? null;
  const pollStateRef = useRef<{ submissionId: number | null; count: number }>({
    submissionId: null,
    count: 0,
  });

  // Auto-poll while AI review is pending (capped at 10 polls per submission ID)
  useEffect(() => {
    if (mySubmissionId === null || mySubmissionVerdict !== null) return;
    if (pollStateRef.current.submissionId !== mySubmissionId) {
      pollStateRef.current = { submissionId: mySubmissionId, count: 0 };
    }
    if (pollStateRef.current.count >= 10) return;

    const timer = setInterval(() => {
      pollStateRef.current.count += 1;
      void loadCampaignData({ silent: true });
      if (pollStateRef.current.count >= 10) {
        clearInterval(timer);
      }
    }, 4500);
    return () => clearInterval(timer);
  }, [mySubmissionId, mySubmissionVerdict, loadCampaignData]);

  // Derived campaign properties
  const category: CampaignCategory = (() => {
    const raw = campaignRow?.category ?? onChain?.category ?? "social";
    if (raw === "hackathon" || raw === "contest" || raw === "irl") return raw;
    return "social";
  })();
  const catMeta = CATEGORY_META[category];
  const CatIcon = catMeta.Icon;

  const payoutMode: PayoutMode = campaignRow?.payout_mode ?? "equal_verified";
  const payoutMeta = PAYOUT_META[payoutMode] ?? PAYOUT_META.equal_verified;
  const PayoutIcon = payoutMeta.Icon;

  const title = campaignRow?.title ?? onChain?.title ?? `Quest #${campaignId}`;
  const description = campaignRow?.description ?? "";
  const poolXlm = onChain ? stroopsToXlm(onChain.reward_pool) : 0;
  const maxParticipants = onChain?.max_participants ?? 0;
  const participantCount = submissions.length;
  const spotsLeft =
    maxParticipants > 0 ? Math.max(0, maxParticipants - participantCount) : 999;
  const endsAt = onChain?.ends_at ?? 0;
  const status = onChain?.status ?? "Active";
  const isEnded =
    status.toLowerCase() !== "active" || (endsAt > 0 && endsAt <= nowSec);
  const isFull = maxParticipants > 0 && spotsLeft <= 0;

  const creatorWallet = campaignRow?.creator_wallet ?? onChain?.creator ?? "";
  const isCreator = Boolean(
    stellarAddress && creatorWallet && stellarAddress === creatorWallet,
  );

  // Eligibility checks
  const requiresMinXlm =
    campaignRow?.entry_criteria === "min_xlm" &&
    typeof campaignRow.min_xlm === "number" &&
    campaignRow.min_xlm > 0;
  const meetsMinXlm =
    !requiresMinXlm ||
    balanceXlm === null ||
    balanceXlm >= (campaignRow?.min_xlm ?? 0);

  // Require linked X ONLY when category === "social"
  const needsLinkedX = authenticated && category === "social" && !twitter;
  const entryBlocked = !meetsMinXlm || needsLinkedX;

  // Paid reward calculation
  const onChainMyPayout = stellarAddress
    ? payouts.find((p) => p.recipient === stellarAddress) ?? null
    : null;
  const paidXlm = (() => {
    if (mySubmission?.payout_stroops && mySubmission.payout_stroops > 0) {
      return stroopsToXlm(BigInt(mySubmission.payout_stroops));
    }
    if (onChainMyPayout && onChainMyPayout.amount > BigInt(0)) {
      return stroopsToXlm(onChainMyPayout.amount);
    }
    return 0;
  })();
  const isPaid = paidXlm > 0;
  const payoutTxHash =
    campaignRow?.distribute_tx_hash ?? mySubmission?.tx_hash ?? null;

  // ── Handlers ────────────────────────────────────────────────────────────────

  const handleLinkTwitter = async () => {
    setLinkingX(true);
    try {
      await privyActions.linkTwitter();
      await refreshProfile(privyActions.getAccessToken);
      toast.success("X account linked.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not link X account.";
      if (/not allowed/i.test(msg)) {
        toast.error(
          "X login is disabled in your Privy app settings. Enable Twitter/X under Privy Dashboard -> Authentication -> Socials.",
        );
      } else {
        toast.error(msg);
      }
    } finally {
      setLinkingX(false);
    }
  };

  const handleSelectPhoto = (file: File | null) => {
    setPhotoError("");
    if (!file) {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
      setPhotoFile(null);
      setPhotoPreview(null);
      return;
    }
    if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
      setPhotoError("Unsupported format. Please upload a JPEG, PNG, WebP, or GIF.");
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setPhotoError("Image must be 5 MB or smaller.");
      return;
    }
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    setPhotoFile(file);
    setPhotoPreview(URL.createObjectURL(file));
  };

  // Social: AI Post Generator
  const handleGenerateSocialPost = async () => {
    setGenerating(true);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaign_id: campaignId,
          mode: "post",
          category: "social",
          platform: "X",
          tone: "Authentic",
          topic: title,
          campaign: description,
        }),
      });
      const data = (await res.json()) as { content?: string };
      if (data.content) {
        setGeneratedPost(data.content);
      } else {
        throw new Error("Empty response");
      }
    } catch {
      const tags = campaignRow?.required_hashtags
        ? ` ${campaignRow.required_hashtags}`
        : " #Stellar #Soroban";
      setGeneratedPost(
        `Joining "${title}" on Questa. Verified by AI and rewarded in XLM on Stellar.${tags}`,
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyPost = () => {
    if (!generatedPost) return;
    void navigator.clipboard.writeText(generatedPost);
    setCopiedPost(true);
    setTimeout(() => setCopiedPost(false), 1800);
  };

  const handleOpenXIntent = () => {
    const fallbackText = `Joining "${title}" on Questa! #Stellar`;
    const encoded = encodeURIComponent(generatedPost || fallbackText);
    let url = `https://twitter.com/intent/tweet?text=${encoded}`;
    if (
      campaignRow?.quest_type === "quote_tweet" &&
      campaignRow.target_tweet_url
    ) {
      url += `&url=${encodeURIComponent(campaignRow.target_tweet_url)}`;
    }
    window.open(url, "_blank", "noopener,noreferrer");
    setSocialStep(3);
  };

  const handleVerifyTweet = async (): Promise<VerifiedTweetPreview | null> => {
    const trimmed = postUrl.trim();
    if (!trimmed) {
      setVerifyError("Paste the link to your X post first.");
      return null;
    }
    setVerifyError("");
    setVerifyingTweet(true);
    try {
      const res = await fetch(
        `/api/verify-tweet?url=${encodeURIComponent(trimmed)}`,
      );
      const data = (await res.json()) as {
        valid?: boolean;
        error?: string;
        tweet?: {
          text?: string;
          author_name?: string | null;
          author_handle?: string | null;
        } | null;
      };
      if (!res.ok || !data.valid) {
        const msg = data.error ?? "Could not verify tweet URL.";
        setVerifyError(msg);
        setVerifiedTweet(null);
        return null;
      }
      const preview: VerifiedTweetPreview = {
        text: data.tweet?.text ?? generatedPost ?? "",
        author_name: data.tweet?.author_name ?? null,
        author_handle: data.tweet?.author_handle ?? null,
        url: trimmed,
      };
      setVerifiedTweet(preview);
      return preview;
    } catch {
      setVerifyError("Could not reach verification service. Please try again.");
      setVerifiedTweet(null);
      return null;
    } finally {
      setVerifyingTweet(false);
    }
  };

  // Hackathon / Contest: Polish Pitch with AI
  const handlePolishPitch = async (target: "hackathon" | "contest") => {
    setPolishingPitch(true);
    try {
      const currentNotes =
        target === "hackathon"
          ? [projectTitle ? `Project: ${projectTitle}` : "", pitchText]
              .filter(Boolean)
              .join(" — ")
          : contestDesc;

      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaign_id: campaignId,
          mode: "pitch",
          category: target,
          tone: "Clear and compelling",
          topic: currentNotes || title,
          campaign: description,
        }),
      });
      const data = (await res.json()) as { content?: string };
      if (data.content) {
        if (target === "hackathon") {
          setPitchText(data.content);
        } else {
          setContestDesc(data.content);
        }
        toast.success("Pitch polished with AI!");
      }
    } catch {
      toast.error("AI polish is temporarily unavailable.");
    } finally {
      setPolishingPitch(false);
    }
  };

  // Unified Submit to POST /api/submissions
  const submitEntry = async () => {
    if (!authenticated || !stellarAddress) {
      privyActions.login();
      return;
    }

    setSubmitError("");

    // Category-specific validation before requesting token
    const socialQuestType = campaignRow?.quest_type ?? "post_original";
    let socialPreview = verifiedTweet;
    if (category === "social") {
      if (socialQuestType === "follow") {
        if (!socialConfirmed) {
          setSubmitError("Confirm that you followed the account on X first.");
          return;
        }
      } else if (socialQuestType === "like_repost") {
        if (!socialConfirmed) {
          setSubmitError("Confirm that you liked and reposted the post on X first.");
          return;
        }
      } else {
        if (!postUrl.trim()) {
          setSubmitError("Paste your X post URL before submitting.");
          return;
        }
        if (!socialPreview || socialPreview.url !== postUrl.trim()) {
          socialPreview = await handleVerifyTweet();
          if (!socialPreview) return;
        }
      }
    } else if (category === "hackathon") {
      if (!projectTitle.trim()) {
        setSubmitError("Enter your Project Title.");
        return;
      }
      if (!repoUrl.trim() || !/^https?:\/\//i.test(repoUrl.trim())) {
        setSubmitError(
          "Enter a valid GitHub repository URL (starting with https://).",
        );
        return;
      }
      if (!pitchText.trim()) {
        setSubmitError("Add a short pitch explaining what you built.");
        return;
      }
    } else if (category === "contest") {
      if (!contestUrl.trim() && !photoFile) {
        setSubmitError("Provide a Submission URL or upload an image proof.");
        return;
      }
      if (!contestDesc.trim()) {
        setSubmitError("Add a creative description for your entry.");
        return;
      }
    } else if (category === "irl") {
      if (campaignRow?.checkin_code_hash && !checkinCode.trim()) {
        setSubmitError("Enter the event Check-In Code (or scan the venue QR).");
        return;
      }
      if (campaignRow?.require_photo && !photoFile) {
        setSubmitError("A photo proof is required for this IRL task.");
        return;
      }
    }

    setSubmitting(true);
    try {
      const token = await privyActions.getAccessToken();
      if (!token) {
        setSubmitError("Session expired. Please sign in again.");
        return;
      }

      let res: Response;

      if (photoFile) {
        const fd = new FormData();
        fd.append("campaign_id", String(campaignId));
        fd.append("photo", photoFile);

        if (category === "contest") {
          if (contestUrl.trim()) fd.append("post_url", contestUrl.trim());
          if (contestDesc.trim()) fd.append("pitch_text", contestDesc.trim());
        } else if (category === "irl") {
          if (checkinCode.trim()) {
            fd.append("checkin_code_input", checkinCode.trim().toUpperCase());
          }
          if (irlNote.trim()) fd.append("pitch_text", irlNote.trim());
        }

        res = await fetch("/api/submissions", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: fd,
        });
      } else {
        const payload: Record<string, unknown> = { campaign_id: campaignId };

        if (category === "social") {
          if (socialQuestType === "follow") {
            const handle = (campaignRow?.follow_handle ?? "").replace(/^@/, "");
            payload.post_url = handle ? `https://x.com/${handle}` : null;
            payload.post_text = handle
              ? `Followed @${handle} on X`
              : "Completed follow task on X";
          } else if (socialQuestType === "like_repost") {
            payload.post_url =
              postUrl.trim() || campaignRow?.target_tweet_url || null;
            payload.post_text = "Liked and reposted the target post on X";
          } else {
            payload.post_url = postUrl.trim();
            payload.post_text =
              socialPreview?.text || generatedPost.trim() || null;
          }
        } else if (category === "hackathon") {
          payload.repo_url = repoUrl.trim();
          payload.demo_url = demoUrl.trim() || null;
          payload.pitch_text = `Project: ${projectTitle.trim()}\n\n${pitchText.trim()}`;
        } else if (category === "contest") {
          payload.post_url = contestUrl.trim() || null;
          payload.demo_url = contestUrl.trim() || null;
          payload.pitch_text = contestDesc.trim() || null;
        } else if (category === "irl") {
          payload.checkin_code_input = checkinCode.trim()
            ? checkinCode.trim().toUpperCase()
            : null;
          payload.pitch_text = irlNote.trim() || null;
        }

        res = await fetch("/api/submissions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        });
      }

      const data = (await res.json()) as {
        error?: string;
        submission?: SubmissionWithVerdict;
      };

      if (!res.ok) {
        const msg = data.error ?? "Submission failed. Please try again.";
        setSubmitError(msg);
        toast.error(msg);
        return;
      }

      if (data.submission) {
        setSubmissions((prev) => [...prev, data.submission!]);
      } else {
        await loadCampaignData({ silent: true });
      }
      toast.success("Entry submitted! AI review is underway.");
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Network error submitting entry.";
      setSubmitError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  // ── Loading / Error states ──────────────────────────────────────────────────

  if (loading) {
    return (
      <div style={{ background: bg, minHeight: "100vh" }}>
        <AppNav />
        <div className="flex justify-center items-center py-32">
          <Loader2
            size={24}
            className="animate-spin"
            style={{ color: "#B9752B" }}
          />
        </div>
      </div>
    );
  }

  if (pageError || (!campaignRow && !onChain)) {
    return (
      <div style={{ background: bg, minHeight: "100vh" }}>
        <AppNav />
        <div className="max-w-3xl mx-auto px-4 py-16 text-center">
          <p className="text-sm mb-4" style={{ color: "#F87171" }}>
            {pageError || "Quest not found."}
          </p>
          <Link
            href="/quests"
            className="text-sm font-medium"
            style={{ color: "#B9752B" }}
          >
            ← Back to quests
          </Link>
        </div>
      </div>
    );
  }

  // ── Render helpers ──────────────────────────────────────────────────────────

  const rubricItems = campaignRow?.rubric ?? [];
  const prizeTiers = campaignRow?.prize_tiers ?? [];

  const identityLabel =
    displayName?.trim() ||
    (twitter ? `@${twitter}` : null) ||
    (stellarAddress ? shortAddr(stellarAddress) : "Participant");

  const normalizedOverride: "approve" | "reject" | null =
    mySubmission?.creator_override === "approved"
      ? "approve"
      : mySubmission?.creator_override === "rejected"
        ? "reject"
        : null;

  const effectiveVerdict: string | null =
    normalizedOverride ?? mySubmission?.agent_verdict ?? null;

  return (
    <div style={{ background: bg, minHeight: "100vh" }}>
      <AppNav />

      <div className="max-w-5xl mx-auto px-4 md:px-8 py-8">
        <Link
          href="/quests"
          className="inline-flex items-center gap-1.5 text-sm mb-6 transition-opacity hover:opacity-70"
          style={{ color: textDim }}
        >
          <ArrowLeft size={14} /> All Quests
        </Link>

        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          {/* ── LEFT COLUMN: Campaign Info, Rubric, Prize Tiers, Venue ── */}
          <div className="lg:col-span-2 space-y-4">
            {/* Header Card */}
            <div
              className="rounded-2xl p-5"
              style={{ background: card, border: `1px solid ${border}` }}
            >
              <div className="flex items-center gap-1.5 mb-3 flex-wrap">
                <span
                  className="text-[13px] px-2.5 py-0.5 rounded-full font-semibold inline-flex items-center gap-1"
                  style={{ background: catMeta.bg, color: catMeta.color }}
                >
                  <CatIcon size={11} /> {catMeta.label}
                </span>
                <span
                  className="text-[12px] px-2 py-0.5 rounded-full font-medium inline-flex items-center gap-1"
                  style={{
                    background: card2,
                    color: textDim,
                    border: `1px solid ${border}`,
                  }}
                >
                  <PayoutIcon size={10} /> {payoutMeta.label}
                </span>
                <span
                  className="text-[12px] px-2 py-0.5 rounded-full font-semibold"
                  style={{
                    background: isEnded ? "#6B728020" : "#ADC6A328",
                    color: isEnded ? textDim : "#5A8A52",
                  }}
                >
                  {status === "Distributed"
                    ? "Paid Out"
                    : isEnded
                      ? "Ended"
                      : "Active"}
                </span>
                {!isEnded && endsAt > 0 && (
                  <span
                    className="ml-auto text-[13px] flex items-center gap-1"
                    style={{ color: textDim }}
                  >
                    <Clock size={11} /> {formatCountdown(endsAt)}
                  </span>
                )}
              </div>

              {campaignRow?.org_name && (
                <p
                  className="text-[12px] font-semibold uppercase tracking-wider mb-1"
                  style={{ color: "#B9752B" }}
                >
                  {campaignRow.org_name}
                </p>
              )}

              <h1
                className="font-bold mb-2 leading-snug"
                style={{
                  color: text,
                  fontSize: "18px",
                  letterSpacing: "-0.02em",
                }}
              >
                {title}
              </h1>

              {description && (
                <p
                  className="text-xs leading-relaxed whitespace-pre-line"
                  style={{ color: textSub }}
                >
                  {description}
                </p>
              )}

              {/* Stats row */}
              <div
                className="mt-4 pt-4 grid grid-cols-3 gap-2"
                style={{ borderTop: `1px solid ${border}` }}
              >
                {[
                  {
                    label: "Reward Pool",
                    val: `${formatXlm(poolXlm)} XLM`,
                    icon: <Coins size={11} />,
                  },
                  {
                    label: "Payout Mode",
                    val: payoutMeta.label,
                    icon: <Trophy size={11} />,
                  },
                  {
                    label: "Spots Left",
                    val:
                      maxParticipants > 0
                        ? `${spotsLeft}/${maxParticipants}`
                        : `${participantCount}`,
                    icon: <Users size={11} />,
                  },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="rounded-xl p-2.5 text-center"
                    style={{ background: card2 }}
                  >
                    <div
                      className="flex items-center justify-center mb-0.5"
                      style={{ color: "#B9752B" }}
                    >
                      {s.icon}
                    </div>
                    <p
                      className="font-bold text-xs truncate"
                      style={{ color: text }}
                    >
                      {s.val}
                    </p>
                    <p className="text-[13px]" style={{ color: textDim }}>
                      {s.label}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* IRL Venue Location Card */}
            {category === "irl" && (
              <div
                className="rounded-2xl p-4"
                style={{
                  background: dark ? "#141A13" : "#F3F8F1",
                  border: "1px solid #ADC6A355",
                }}
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <MapPin size={14} style={{ color: "#5A8A52" }} />
                  <p
                    className="text-[13px] font-bold uppercase tracking-wider"
                    style={{ color: "#5A8A52" }}
                  >
                    Event Venue
                  </p>
                </div>
                <p className="text-xs font-semibold" style={{ color: text }}>
                  {campaignRow?.irl_location ||
                    "Check organizer instructions for venue details"}
                </p>
                {campaignRow?.require_photo && (
                  <p className="text-[13px] mt-1.5" style={{ color: textSub }}>
                    Live photo proof at the venue is required for verification.
                  </p>
                )}
              </div>
            )}

            {/* Social Requirements Card */}
            {category === "social" &&
              (campaignRow?.required_hashtags ||
                campaignRow?.tag_accounts ||
                campaignRow?.follow_handle) && (
                <div
                  className="rounded-2xl overflow-hidden"
                  style={{ background: card, border: `1px solid ${border}` }}
                >
                  <div
                    className="px-4 py-2.5 flex items-center gap-1.5"
                    style={{
                      background: hdBg,
                      borderBottom: `1px solid ${border}`,
                    }}
                  >
                    <Zap size={11} style={{ color: "#3B82F6" }} />
                    <p
                      className="text-[12px] font-bold uppercase tracking-wider"
                      style={{ color: textDim }}
                    >
                      Post Requirements
                    </p>
                  </div>
                  <div className="p-4 space-y-2 text-xs">
                    {campaignRow.required_hashtags && (
                      <p style={{ color: textSub }}>
                        <span style={{ color: textDim }}>Hashtags: </span>
                        <strong style={{ color: text }}>
                          {campaignRow.required_hashtags}
                        </strong>
                      </p>
                    )}
                    {campaignRow.tag_accounts && (
                      <p style={{ color: textSub }}>
                        <span style={{ color: textDim }}>Tag accounts: </span>
                        <strong style={{ color: text }}>
                          {campaignRow.tag_accounts}
                        </strong>
                      </p>
                    )}
                    {campaignRow.follow_handle && (
                      <p style={{ color: textSub }}>
                        <span style={{ color: textDim }}>Follow: </span>
                        <strong style={{ color: text }}>
                          @{campaignRow.follow_handle.replace(/^@/, "")}
                        </strong>
                      </p>
                    )}
                  </div>
                </div>
              )}

            {/* Judging Rubric Card (Hackathon / Contest / any campaign with rubric) */}
            {rubricItems.length > 0 && (
              <div
                className="rounded-2xl overflow-hidden"
                style={{ background: card, border: `1px solid ${border}` }}
              >
                <div
                  className="px-4 py-2.5 flex items-center gap-1.5"
                  style={{
                    background: hdBg,
                    borderBottom: `1px solid ${border}`,
                  }}
                >
                  <Shield size={11} style={{ color: "#B9752B" }} />
                  <p
                    className="text-[12px] font-bold uppercase tracking-wider"
                    style={{ color: textDim }}
                  >
                    AI Judging Rubric
                  </p>
                </div>
                <div className="p-4 space-y-2.5">
                  {rubricItems.map((item, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl p-3"
                      style={{ background: card2 }}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span
                          className="text-xs font-semibold"
                          style={{ color: text }}
                        >
                          {item.name}
                        </span>
                        <span
                          className="text-[12px] font-bold px-2 py-0.5 rounded-full"
                          style={{
                            background: "#B9752B20",
                            color: "#B9752B",
                          }}
                        >
                          {item.weight}%
                        </span>
                      </div>
                      <p
                        className="text-[13px] leading-relaxed"
                        style={{ color: textSub }}
                      >
                        {item.description}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Prize Tiers Card */}
            {(prizeTiers.length > 0 || payoutMode !== "equal_verified") && (
              <div
                className="rounded-2xl overflow-hidden"
                style={{ background: card, border: `1px solid ${border}` }}
              >
                <div
                  className="px-4 py-2.5 flex items-center gap-1.5"
                  style={{
                    background: hdBg,
                    borderBottom: `1px solid ${border}`,
                  }}
                >
                  <Trophy size={11} style={{ color: "#B9752B" }} />
                  <p
                    className="text-[12px] font-bold uppercase tracking-wider"
                    style={{ color: textDim }}
                  >
                    Prize Structure · {payoutMeta.label}
                  </p>
                </div>
                <div className="p-4 space-y-2">
                  <p className="text-[13px]" style={{ color: textSub }}>
                    {payoutMeta.desc}
                  </p>
                  {prizeTiers.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      {prizeTiers.map((tier) => {
                        const tierXlm = (poolXlm * tier.pct) / 100;
                        return (
                          <div
                            key={tier.rank}
                            className="flex items-center justify-between rounded-xl px-3 py-2"
                            style={{ background: card2 }}
                          >
                            <span
                              className="text-xs font-semibold"
                              style={{ color: text }}
                            >
                              {tier.label}
                            </span>
                            <span
                              className="text-xs font-mono font-semibold"
                              style={{ color: "#B9752B" }}
                            >
                              {tier.pct}% ({formatXlm(tierXlm)} XLM)
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {payoutMode === "lucky_draw" && campaignRow?.num_winners && (
                    <p className="text-xs font-semibold" style={{ color: text }}>
                      {campaignRow.num_winners} winner
                      {campaignRow.num_winners === 1 ? "" : "s"} will share{" "}
                      {formatXlm(poolXlm)} XLM
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Entry Criteria Card */}
            {requiresMinXlm && (
              <div
                className="rounded-2xl px-4 py-3.5"
                style={{
                  background: "#B9752B14",
                  border: "1px solid #B9752B33",
                }}
              >
                <p
                  className="text-[12px] font-bold uppercase tracking-wider mb-1"
                  style={{ color: "#B9752B" }}
                >
                  Entry Requirement
                </p>
                <p className="text-xs" style={{ color: textSub }}>
                  Hold at least{" "}
                  <strong style={{ color: text }}>
                    {campaignRow?.min_xlm} XLM
                  </strong>{" "}
                  in your Stellar account.
                  {authenticated && balanceXlm !== null && (
                    <span
                      style={{
                        color: meetsMinXlm ? "#5A8A52" : "#F87171",
                      }}
                    >
                      {" "}
                      (Your balance: {formatXlm(balanceXlm)} XLM)
                    </span>
                  )}
                </p>
              </div>
            )}

            {/* Creator Admin Shortcut */}
            {isCreator && (
              <Link
                href={`/campaigns/${campaignId}`}
                className="flex items-center gap-2 text-xs font-semibold px-4 py-3 rounded-2xl transition-opacity hover:opacity-80"
                style={{
                  background: "#B9752B18",
                  border: "1px solid #B9752B38",
                  color: "#B9752B",
                }}
              >
                <Shield size={14} />
                You created this campaign. Open Admin Console
                <ArrowRight size={13} className="ml-auto" />
              </Link>
            )}
          </div>

          {/* ── RIGHT COLUMN: Participation & Post-Submission Status ── */}
          <div className="lg:col-span-3">
            <div className="sticky top-20 space-y-4">
              {/* Signed-in Identity Card */}
              {authenticated && (
                <div
                  className="rounded-2xl p-4 flex items-center gap-3"
                  style={{ background: card, border: `1px solid ${border}` }}
                >
                  {avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={avatarUrl}
                      alt={identityLabel}
                      className="w-9 h-9 rounded-full object-cover shrink-0"
                    />
                  ) : (
                    <div
                      className="w-9 h-9 rounded-full flex items-center justify-center font-bold text-sm shrink-0"
                      style={{ background: "#B9752B22", color: "#B9752B" }}
                    >
                      {identityLabel.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p
                      className="text-sm font-semibold truncate"
                      style={{ color: text }}
                    >
                      {identityLabel}
                    </p>
                    <p
                      className="text-xs font-mono truncate"
                      style={{ color: textDim }}
                    >
                      {activating
                        ? "Activating Stellar account…"
                        : stellarAddress
                          ? shortAddr(stellarAddress)
                          : "Provisioning wallet…"}
                      {balanceXlm !== null && ` · ${formatXlm(balanceXlm)} XLM`}
                    </p>
                  </div>
                  {twitter && (
                    <span
                      className="shrink-0 text-[13px] px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 font-medium"
                      style={{ background: "#3B82F618", color: "#3B82F6" }}
                    >
                      <XLogo size={10} /> @{twitter}
                    </span>
                  )}
                </div>
              )}

              {/* Main Interactive Panel */}
              <div
                className="rounded-2xl overflow-hidden"
                style={{ background: card, border: `1px solid ${border}` }}
              >
                {/* 1. Signed Out State */}
                {ready && !authenticated && (
                  <div className="p-7 text-center">
                    <div
                      className="w-12 h-12 rounded-2xl mx-auto mb-4 flex items-center justify-center"
                      style={{
                        background: "#B9752B1A",
                        border: "1px solid #B9752B38",
                      }}
                    >
                      <Sparkles size={20} style={{ color: "#B9752B" }} />
                    </div>
                    <h3
                      className="font-bold mb-2 text-base"
                      style={{ color: text }}
                    >
                      Sign In to Participate
                    </h3>
                    <p
                      className="text-xs mb-5 max-w-sm mx-auto leading-relaxed"
                      style={{ color: textSub }}
                    >
                      Sign in with Email, Google, or X. Questa creates your
                      Stellar account automatically so you can submit entries
                      and receive XLM payouts with zero gas fees.
                    </p>
                    <button
                      type="button"
                      onClick={() => privyActions.login()}
                      className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-sm font-semibold transition-opacity hover:opacity-90 cursor-pointer"
                      style={{
                        background: "#B9752B",
                        color: "#FFF8F0",
                        boxShadow: "0 4px 16px rgba(185,117,43,0.35)",
                      }}
                    >
                      Sign In to Participate <ArrowRight size={14} />
                    </button>
                  </div>
                )}

                {/* 2. Creator Guard */}
                {authenticated && isCreator && (
                  <div className="p-7 text-center">
                    <div
                      className="w-12 h-12 rounded-2xl mx-auto mb-4 flex items-center justify-center"
                      style={{
                        background: "#B9752B1A",
                        border: "1px solid #B9752B38",
                      }}
                    >
                      <Shield size={22} style={{ color: "#B9752B" }} />
                    </div>
                    <h3
                      className="font-bold mb-2 text-sm"
                      style={{ color: text }}
                    >
                      You created this campaign
                    </h3>
                    <p
                      className="text-xs mb-4 leading-relaxed"
                      style={{ color: textSub }}
                    >
                      Campaign creators cannot submit entries to their own
                      quests. Manage submissions, AI judging, and XLM payouts in
                      the Admin Console.
                    </p>
                    <Link
                      href={`/campaigns/${campaignId}`}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-xl transition-opacity hover:opacity-80"
                      style={{
                        background: "#B9752B20",
                        border: "1px solid #B9752B40",
                        color: "#B9752B",
                      }}
                    >
                      Open Admin Console <ArrowRight size={12} />
                    </Link>
                  </div>
                )}

                {/* 3. Post-Submission Live Status + Payout Card */}
                {authenticated && !isCreator && mySubmission && (
                  <div className="p-6 space-y-5">
                    {/* Paid Banner */}
                    {isPaid && (
                      <div
                        className="rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center gap-3 justify-between"
                        style={{
                          background: dark ? "#122114" : "#EBF5EA",
                          border: "1px solid #ADC6A370",
                        }}
                      >
                        <div className="flex items-center gap-3">
                          <div
                            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                            style={{ background: "#ADC6A335", color: "#5A8A52" }}
                          >
                            <Coins size={18} />
                          </div>
                          <div>
                            <p
                              className="text-sm font-bold"
                              style={{ color: "#5A8A52" }}
                            >
                              Paid +{formatXlm(paidXlm)} XLM
                            </p>
                            <p className="text-xs" style={{ color: textSub }}>
                              Settled directly to your Stellar account
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          {payoutTxHash && (
                            <a
                              href={stellarTxUrl(payoutTxHash)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity hover:opacity-80"
                              style={{
                                background: card,
                                color: "#B9752B",
                                border: `1px solid ${border}`,
                              }}
                            >
                              Stellar Expert <ExternalLink size={11} />
                            </a>
                          )}
                          <Link
                            href="/profile"
                            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity hover:opacity-85"
                            style={{
                              background: "#B9752B",
                              color: "#FFF8F0",
                            }}
                          >
                            <Wallet size={11} /> Withdraw in Profile
                          </Link>
                        </div>
                      </div>
                    )}

                    {/* AI Review Status Header */}
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-2.5">
                        {effectiveVerdict === null ? (
                          <div
                            className="w-9 h-9 rounded-xl flex items-center justify-center"
                            style={{ background: "#B9752B20", color: "#B9752B" }}
                          >
                            <Loader2 size={18} className="animate-spin" />
                          </div>
                        ) : effectiveVerdict === "approve" ||
                          (normalizedOverride === null &&
                            mySubmission.verified) ? (
                          <div
                            className="w-9 h-9 rounded-xl flex items-center justify-center"
                            style={{ background: "#ADC6A330", color: "#5A8A52" }}
                          >
                            <CheckCircle2 size={18} />
                          </div>
                        ) : effectiveVerdict === "reject" ? (
                          <div
                            className="w-9 h-9 rounded-xl flex items-center justify-center"
                            style={{ background: "#F8717120", color: "#F87171" }}
                          >
                            <XCircle size={18} />
                          </div>
                        ) : (
                          <div
                            className="w-9 h-9 rounded-xl flex items-center justify-center"
                            style={{ background: "#F59E0B20", color: "#F59E0B" }}
                          >
                            <AlertTriangle size={18} />
                          </div>
                        )}

                        <div>
                          <h3
                            className="text-sm font-bold"
                            style={{ color: text }}
                          >
                            {effectiveVerdict === null
                              ? "Pending AI Review"
                              : effectiveVerdict === "approve" ||
                                  (normalizedOverride === null &&
                                    mySubmission.verified)
                                ? `Approved${
                                    typeof mySubmission.agent_score === "number"
                                      ? ` (Score ${Math.round(mySubmission.agent_score)}%)`
                                      : ""
                                  }`
                                : effectiveVerdict === "reject"
                                  ? `Rejected${
                                      typeof mySubmission.agent_score === "number"
                                        ? ` (Score ${Math.round(mySubmission.agent_score)}%)`
                                        : ""
                                    }`
                                  : `Flagged for Review${
                                      typeof mySubmission.agent_score === "number"
                                        ? ` (Score ${Math.round(mySubmission.agent_score)}%)`
                                        : ""
                                    }`}
                          </h3>
                          <p className="text-[13px]" style={{ color: textDim }}>
                            Submitted{" "}
                            {new Date(
                              mySubmission.submitted_at,
                            ).toLocaleString()}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void loadCampaignData({ silent: true })}
                        disabled={refreshingStatus}
                        className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-medium transition-opacity hover:opacity-80 cursor-pointer"
                        style={{
                          background: card2,
                          color: textSub,
                          border: `1px solid ${border}`,
                        }}
                      >
                        <RefreshCw
                          size={12}
                          className={refreshingStatus ? "animate-spin" : ""}
                        />
                        Refresh
                      </button>
                    </div>

                    {/* AI Reasoning */}
                    {mySubmission.agent_reasoning && (
                      <div
                        className="rounded-xl p-4"
                        style={{
                          background: card2,
                          border: `1px solid ${border}`,
                        }}
                      >
                        <div className="flex items-center gap-1.5 mb-1.5">
                          <Bot size={13} style={{ color: "#B9752B" }} />
                          <p
                            className="text-[13px] font-bold uppercase tracking-wider"
                            style={{ color: textDim }}
                          >
                            AI Verifier Reasoning
                          </p>
                        </div>
                        <p
                          className="text-xs leading-relaxed"
                          style={{ color: text }}
                        >
                          {mySubmission.agent_reasoning}
                        </p>
                      </div>
                    )}

                    {/* Rubric Score Breakdown */}
                    {mySubmission.rubric_scores &&
                      Object.keys(mySubmission.rubric_scores).length > 0 && (
                        <div className="space-y-1.5">
                          <p
                            className="text-[13px] font-bold uppercase tracking-wider"
                            style={{ color: textDim }}
                          >
                            Rubric Breakdown
                          </p>
                          <div className="grid grid-cols-2 gap-2">
                            {Object.entries(mySubmission.rubric_scores).map(
                              ([k, v]) => (
                                <div
                                  key={k}
                                  className="rounded-xl px-3 py-2 flex items-center justify-between"
                                  style={{
                                    background: card2,
                                    border: `1px solid ${border}`,
                                  }}
                                >
                                  <span
                                    className="text-xs truncate"
                                    style={{ color: textSub }}
                                  >
                                    {k}
                                  </span>
                                  <span
                                    className="text-xs font-bold font-mono"
                                    style={{ color: "#B9752B" }}
                                  >
                                    {Math.round(v)}%
                                  </span>
                                </div>
                              ),
                            )}
                          </div>
                        </div>
                      )}

                    {/* Submitted Evidence Summary */}
                    <div
                      className="rounded-xl p-4 space-y-2 text-xs"
                      style={{
                        background: card2,
                        border: `1px solid ${border}`,
                      }}
                    >
                      <p
                        className="text-[12px] font-bold uppercase tracking-wider"
                        style={{ color: textDim }}
                      >
                        Your Submitted Proof
                      </p>

                      {category === "irl" && (
                        <div className="flex items-center gap-1.5">
                          <QrCode
                            size={13}
                            style={{
                              color: mySubmission.checkin_verified
                                ? "#5A8A52"
                                : "#F59E0B",
                            }}
                          />
                          <span style={{ color: text }}>
                            Check-in code:{" "}
                            <strong>
                              {mySubmission.checkin_verified
                                ? "Verified"
                                : "Unverified"}
                            </strong>
                          </span>
                        </div>
                      )}

                      {mySubmission.post_url && (
                        <a
                          href={mySubmission.post_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-1.5 hover:opacity-75 truncate"
                          style={{ color: "#B9752B" }}
                        >
                          <ExternalLink size={12} className="shrink-0" />
                          <span className="truncate">
                            {mySubmission.post_url}
                          </span>
                        </a>
                      )}

                      {mySubmission.repo_url && (
                        <a
                          href={mySubmission.repo_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-1.5 hover:opacity-75 truncate"
                          style={{ color: "#B9752B" }}
                        >
                          <GitBranch size={12} className="shrink-0" />
                          <span className="truncate">
                            {mySubmission.repo_url}
                          </span>
                        </a>
                      )}

                      {mySubmission.demo_url &&
                        mySubmission.demo_url !== mySubmission.post_url && (
                          <a
                            href={mySubmission.demo_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1.5 hover:opacity-75 truncate"
                            style={{ color: "#B9752B" }}
                          >
                            <Globe size={12} className="shrink-0" />
                            <span className="truncate">
                              {mySubmission.demo_url}
                            </span>
                          </a>
                        )}

                      {mySubmission.pitch_text && (
                        <p
                          className="leading-relaxed whitespace-pre-wrap pt-1"
                          style={{ color: textSub }}
                        >
                          {mySubmission.pitch_text}
                        </p>
                      )}

                      {mySubmission.photo_url && (
                        <div className="pt-2">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={mySubmission.photo_url}
                            alt="Submitted proof"
                            className="rounded-xl max-h-56 object-cover border"
                            style={{ borderColor: border }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* 4. Campaign Ended (not submitted) */}
                {authenticated && !isCreator && !mySubmission && isEnded && (
                  <div className="p-7 text-center">
                    <div
                      className="w-12 h-12 rounded-2xl mx-auto mb-4 flex items-center justify-center"
                      style={{
                        background: "#6B728018",
                        border: "1px solid #6B728038",
                      }}
                    >
                      <Clock size={22} style={{ color: textDim }} />
                    </div>
                    <h3
                      className="font-bold mb-2 text-sm"
                      style={{ color: text }}
                    >
                      Campaign has ended
                    </h3>
                    <p
                      className="text-xs leading-relaxed"
                      style={{ color: textSub }}
                    >
                      This quest is no longer accepting new submissions.
                    </p>
                  </div>
                )}

                {/* 5. Campaign Full (not submitted) */}
                {authenticated &&
                  !isCreator &&
                  !mySubmission &&
                  !isEnded &&
                  isFull && (
                    <div className="p-7 text-center">
                      <Users
                        size={28}
                        className="mx-auto mb-3"
                        style={{ color: textDim }}
                      />
                      <h3
                        className="font-bold mb-1 text-sm"
                        style={{ color: text }}
                      >
                        Quest Full
                      </h3>
                      <p className="text-xs" style={{ color: textSub }}>
                        All participant spots have been filled.
                      </p>
                    </div>
                  )}

                {/* 6. Active Submission Flows (4 Categories) */}
                {authenticated &&
                  !isCreator &&
                  !mySubmission &&
                  !isEnded &&
                  !isFull && (
                    <div className="p-5 sm:p-6 space-y-5">
                      {/* Inline Link-X Banner — ONLY for Social Quests */}
                      {needsLinkedX && (
                        <div
                          className="rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          style={{
                            background: "#3B82F614",
                            border: "1px solid #3B82F640",
                          }}
                        >
                          <div className="flex items-start gap-2.5">
                            <XLogo size={16} />
                            <div>
                              <p
                                className="text-xs font-bold"
                                style={{ color: text }}
                              >
                                Link your X account to submit a Social Quest
                              </p>
                              <p
                                className="text-[13px] mt-0.5"
                                style={{ color: textSub }}
                              >
                                Only Social Quests require a linked X handle for
                                post verification.
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleLinkTwitter()}
                            disabled={linkingX}
                            className="shrink-0 px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-opacity hover:opacity-85 disabled:opacity-50 cursor-pointer"
                            style={{
                              background: "#180E02",
                              color: "#FFF8F0",
                            }}
                          >
                            {linkingX ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <XLogo size={12} />
                            )}
                            Link X via Privy
                          </button>
                        </div>
                      )}

                      {/* Min XLM Blocked Banner */}
                      {!meetsMinXlm && (
                        <div
                          className="rounded-xl p-3.5 flex items-center gap-2.5"
                          style={{
                            background: "#F8717118",
                            border: "1px solid #F8717140",
                          }}
                        >
                          <AlertTriangle
                            size={15}
                            style={{ color: "#F87171" }}
                            className="shrink-0"
                          />
                          <p className="text-xs" style={{ color: "#F87171" }}>
                            Requires at least {campaignRow?.min_xlm} XLM (you
                            currently have {formatXlm(balanceXlm ?? 0)} XLM).
                            Fund your Stellar account in{" "}
                            <Link href="/profile" className="underline">
                              Profile
                            </Link>
                            .
                          </p>
                        </div>
                      )}

                      {/* ── CATEGORY A: SOCIAL QUEST ── */}
                      {category === "social" &&
                        (campaignRow?.quest_type === "follow" ||
                        campaignRow?.quest_type === "like_repost" ? (
                          <div className="space-y-4">
                            {(() => {
                              const isFollow =
                                campaignRow?.quest_type === "follow";
                              const cleanHandle = (
                                campaignRow?.follow_handle ?? ""
                              ).replace(/^@/, "");
                              const actionUrl = isFollow
                                ? cleanHandle
                                  ? `https://x.com/intent/follow?screen_name=${encodeURIComponent(cleanHandle)}`
                                  : "https://x.com"
                                : campaignRow?.target_tweet_url ||
                                  (cleanHandle
                                    ? `https://x.com/${encodeURIComponent(cleanHandle)}`
                                    : "https://x.com");

                              return (
                                <>
                                  <div
                                    className="rounded-xl p-4 space-y-3"
                                    style={{
                                      background: card2,
                                      border: `1px solid ${border}`,
                                    }}
                                  >
                                    <div className="flex items-center justify-between gap-3 flex-wrap">
                                      <div>
                                        <p
                                          className="text-xs font-bold"
                                          style={{ color: text }}
                                        >
                                          {isFollow
                                            ? `1. Follow ${cleanHandle ? `@${cleanHandle}` : "the account"} on X`
                                            : "1. Like and repost on X"}
                                        </p>
                                        <p
                                          className="text-[13px] mt-0.5"
                                          style={{ color: textDim }}
                                        >
                                          {isFollow
                                            ? "Open X and follow the account using your linked X profile."
                                            : "Open the target post on X, like it, and repost it from your linked account."}
                                        </p>
                                      </div>

                                      <a
                                        href={actionUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={() => setDidSocialAction(true)}
                                        className="inline-flex items-center gap-1.5 text-xs px-4 py-2 rounded-xl font-semibold transition-opacity hover:opacity-85 shrink-0"
                                        style={{
                                          background: "#180E02",
                                          color: "#FFF8F0",
                                        }}
                                      >
                                        <XLogo size={12} />
                                        {isFollow
                                          ? cleanHandle
                                            ? `Follow @${cleanHandle}`
                                            : "Open X"
                                          : "Open Post on X"}
                                        <ExternalLink size={11} />
                                      </a>
                                    </div>
                                  </div>

                                  <div
                                    className="rounded-xl p-4 space-y-3"
                                    style={{
                                      background: card2,
                                      border: `1px solid ${border}`,
                                    }}
                                  >
                                    <p
                                      className="text-xs font-bold"
                                      style={{ color: text }}
                                    >
                                      2. Confirm completion
                                    </p>
                                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                                      <input
                                        type="checkbox"
                                        checked={socialConfirmed}
                                        onChange={(e) => {
                                          setSocialConfirmed(e.target.checked);
                                          setSubmitError("");
                                        }}
                                        className="mt-0.5 accent-[#B9752B]"
                                      />
                                      <span
                                        className="text-xs leading-relaxed"
                                        style={{ color: textSub }}
                                      >
                                        {isFollow
                                          ? `I followed ${cleanHandle ? `@${cleanHandle}` : "the required account"} on X${twitter ? ` as @${twitter}` : ""}.`
                                          : `I liked and reposted the target post on X${twitter ? ` as @${twitter}` : ""}.`}
                                      </span>
                                    </label>
                                    {didSocialAction && !socialConfirmed && (
                                      <p
                                        className="text-[12px]"
                                        style={{ color: textDim }}
                                      >
                                        Check the box above once you have finished on X, then submit your entry.
                                      </p>
                                    )}
                                  </div>
                                </>
                              );
                            })()}
                          </div>
                        ) : (
                          <div className="space-y-5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <StepDot n={1} current={socialStep} dark={dark} />
                              <StepDot n={2} current={socialStep} dark={dark} />
                              <StepDot n={3} current={socialStep} dark={dark} />
                            </div>
                            <span
                              className="text-[13px] font-medium"
                              style={{ color: textDim }}
                            >
                              Step {socialStep} of 3
                            </span>
                          </div>

                          {/* Step 1: AI Post Generator */}
                          <div
                            className="rounded-xl p-4 space-y-3"
                            style={{
                              background: card2,
                              border: `1px solid ${border}`,
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div>
                                <p
                                  className="text-xs font-bold"
                                  style={{ color: text }}
                                >
                                  1. Draft with AI Post Generator
                                </p>
                                <p
                                  className="text-[13px]"
                                  style={{ color: textDim }}
                                >
                                  Uses the campaign&apos;s knowledge base and
                                  required hashtags
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleGenerateSocialPost()}
                                disabled={generating}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-opacity hover:opacity-85 disabled:opacity-50 cursor-pointer"
                                style={{
                                  background: "#B9752B",
                                  color: "#FFF8F0",
                                }}
                              >
                                {generating ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : (
                                  <Sparkles size={12} />
                                )}
                                {generatedPost ? "Regenerate" : "Generate Post"}
                              </button>
                            </div>

                            <textarea
                              value={generatedPost}
                              onChange={(e) => setGeneratedPost(e.target.value)}
                              rows={4}
                              placeholder="Click Generate Post or write your own post"
                              className="w-full rounded-xl p-3 text-xs leading-relaxed focus:outline-none resize-none"
                              style={{
                                background: card,
                                border: `1px solid ${border2}`,
                                color: text,
                              }}
                            />

                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <button
                                type="button"
                                onClick={handleCopyPost}
                                disabled={!generatedPost}
                                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-medium disabled:opacity-40 cursor-pointer"
                                style={{
                                  background: card,
                                  color: textSub,
                                  border: `1px solid ${border}`,
                                }}
                              >
                                {copiedPost ? (
                                  <>
                                    <Check size={12} /> Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy size={12} /> Copy Text
                                  </>
                                )}
                              </button>

                              {/* Step 2: Open X */}
                              <button
                                type="button"
                                onClick={handleOpenXIntent}
                                className="inline-flex items-center gap-1.5 text-xs px-4 py-2 rounded-xl font-semibold transition-opacity hover:opacity-85 cursor-pointer"
                                style={{
                                  background: "#180E02",
                                  color: "#FFF8F0",
                                }}
                              >
                                <XLogo size={12} /> 2. Open X &amp; Post
                                <ExternalLink size={11} />
                              </button>
                            </div>
                          </div>

                          {/* Step 3: Paste URL -> Verify via oEmbed -> Submit */}
                          <div
                            className="rounded-xl p-4 space-y-3"
                            style={{
                              background: card2,
                              border: `1px solid ${border}`,
                            }}
                          >
                            <p
                              className="text-xs font-bold"
                              style={{ color: text }}
                            >
                              3. Paste Post URL &amp; Verify via oEmbed
                            </p>

                            <div className="flex gap-2">
                              <input
                                type="url"
                                value={postUrl}
                                onChange={(e) => {
                                  setPostUrl(e.target.value);
                                  setVerifiedTweet(null);
                                  setVerifyError("");
                                  if (socialStep < 3) setSocialStep(3);
                                }}
                                placeholder="https://x.com/username/status/..."
                                className="flex-1 rounded-xl px-3 py-2 text-xs focus:outline-none"
                                style={{
                                  background: card,
                                  border: `1px solid ${border2}`,
                                  color: text,
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => void handleVerifyTweet()}
                                disabled={verifyingTweet || !postUrl.trim()}
                                className="px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                                style={{
                                  background: card,
                                  color: "#B9752B",
                                  border: "1px solid #B9752B50",
                                }}
                              >
                                {verifyingTweet ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : (
                                  <CheckCircle2 size={12} />
                                )}
                                Verify
                              </button>
                            </div>

                            {verifyError && (
                              <p className="text-xs" style={{ color: "#F87171" }}>
                                {verifyError}
                              </p>
                            )}

                            {verifiedTweet && (
                              <div
                                className="rounded-xl p-3 space-y-1"
                                style={{
                                  background: "#ADC6A31A",
                                  border: "1px solid #ADC6A355",
                                }}
                              >
                                <p
                                  className="text-[13px] font-semibold flex items-center gap-1"
                                  style={{ color: "#5A8A52" }}
                                >
                                  <CheckCircle2 size={12} /> Post verified
                                  {verifiedTweet.author_name
                                    ? ` · ${verifiedTweet.author_name}`
                                    : ""}
                                </p>
                                {verifiedTweet.text && (
                                  <p
                                    className="text-xs leading-relaxed line-clamp-3"
                                    style={{ color: textSub }}
                                  >
                                    {verifiedTweet.text}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                        ))}

                      {/* ── CATEGORY B: HACKATHON / BUILDER CONTEST ── */}
                      {category === "hackathon" && (
                        <div className="space-y-4">
                          <div>
                            <h3
                              className="text-sm font-bold mb-0.5"
                              style={{ color: text }}
                            >
                              Submit Hackathon Project
                            </h3>
                            <p className="text-xs" style={{ color: textDim }}>
                              Our AI Judge inspects your GitHub repository,
                              README, and pitch against the campaign rubric.
                            </p>
                          </div>

                          <div className="space-y-3">
                            <div>
                              <label
                                className="block text-xs font-semibold mb-1.5"
                                style={{ color: text }}
                              >
                                Project Title *
                              </label>
                              <input
                                type="text"
                                value={projectTitle}
                                onChange={(e) => setProjectTitle(e.target.value)}
                                placeholder="Project name"
                                className="w-full rounded-xl px-3.5 py-2.5 text-xs focus:outline-none"
                                style={{
                                  background: card2,
                                  border: `1px solid ${border2}`,
                                  color: text,
                                }}
                              />
                            </div>

                            <div>
                              <label
                                className="block text-xs font-semibold mb-1.5"
                                style={{ color: text }}
                              >
                                GitHub Repository URL *
                              </label>
                              <div className="relative">
                                <GitBranch
                                  size={14}
                                  className="absolute left-3 top-1/2 -translate-y-1/2"
                                  style={{ color: textDim }}
                                />
                                <input
                                  type="url"
                                  value={repoUrl}
                                  onChange={(e) => setRepoUrl(e.target.value)}
                                  placeholder="https://github.com/username/repo"
                                  className="w-full rounded-xl pl-9 pr-3.5 py-2.5 text-xs focus:outline-none"
                                  style={{
                                    background: card2,
                                    border: `1px solid ${border2}`,
                                    color: text,
                                  }}
                                />
                              </div>
                            </div>

                            <div>
                              <label
                                className="block text-xs font-semibold mb-1.5"
                                style={{ color: text }}
                              >
                                Live Demo / Pitch Video URL
                              </label>
                              <div className="relative">
                                <Globe
                                  size={14}
                                  className="absolute left-3 top-1/2 -translate-y-1/2"
                                  style={{ color: textDim }}
                                />
                                <input
                                  type="url"
                                  value={demoUrl}
                                  onChange={(e) => setDemoUrl(e.target.value)}
                                  placeholder="Demo or video URL"
                                  className="w-full rounded-xl pl-9 pr-3.5 py-2.5 text-xs focus:outline-none"
                                  style={{
                                    background: card2,
                                    border: `1px solid ${border2}`,
                                    color: text,
                                  }}
                                />
                              </div>
                            </div>

                            <div>
                              <div className="flex items-center justify-between gap-2 mb-1.5">
                                <label
                                  className="text-xs font-semibold"
                                  style={{ color: text }}
                                >
                                  Pitch Writeup *
                                </label>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handlePolishPitch("hackathon")
                                  }
                                  disabled={polishingPitch}
                                  className="inline-flex items-center gap-1 text-[13px] font-semibold px-2.5 py-1 rounded-lg transition-opacity hover:opacity-85 disabled:opacity-50 cursor-pointer"
                                  style={{
                                    background: "#B9752B1E",
                                    color: "#B9752B",
                                    border: "1px solid #B9752B40",
                                  }}
                                >
                                  {polishingPitch ? (
                                    <Loader2
                                      size={11}
                                      className="animate-spin"
                                    />
                                  ) : (
                                    <Sparkles size={11} />
                                  )}
                                  Polish Pitch with AI
                                </button>
                              </div>
                              <textarea
                                value={pitchText}
                                onChange={(e) => setPitchText(e.target.value)}
                                rows={5}
                                placeholder="Describe your project"
                                className="w-full rounded-xl p-3.5 text-xs leading-relaxed focus:outline-none resize-none"
                                style={{
                                  background: card2,
                                  border: `1px solid ${border2}`,
                                  color: text,
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* ── CATEGORY C: CREATIVE / OPEN CONTEST ── */}
                      {category === "contest" && (
                        <div className="space-y-4">
                          <div>
                            <h3
                              className="text-sm font-bold mb-0.5"
                              style={{ color: text }}
                            >
                              Submit Creative Entry
                            </h3>
                            <p className="text-xs" style={{ color: textDim }}>
                              Share a link to your work and/or upload an image
                              (up to 5 MB), plus a short description.
                            </p>
                          </div>

                          <div className="space-y-3">
                            <div>
                              <label
                                className="block text-xs font-semibold mb-1.5"
                                style={{ color: text }}
                              >
                                Submission URL (optional if uploading an image)
                              </label>
                              <input
                                type="url"
                                value={contestUrl}
                                onChange={(e) => setContestUrl(e.target.value)}
                                placeholder="Link to your submission"
                                className="w-full rounded-xl px-3.5 py-2.5 text-xs focus:outline-none"
                                style={{
                                  background: card2,
                                  border: `1px solid ${border2}`,
                                  color: text,
                                }}
                              />
                            </div>

                            {/* Drag-and-drop / File Picker */}
                            <div>
                              <label
                                className="block text-xs font-semibold mb-1.5"
                                style={{ color: text }}
                              >
                                Upload Image (JPEG, PNG, WebP, GIF · max 5 MB)
                              </label>
                              <div
                                onDragOver={(e) => {
                                  e.preventDefault();
                                  setDragOver(true);
                                }}
                                onDragLeave={() => setDragOver(false)}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  setDragOver(false);
                                  const f = e.dataTransfer.files?.[0] ?? null;
                                  handleSelectPhoto(f);
                                }}
                                onClick={() => fileInputRef.current?.click()}
                                className="rounded-xl p-5 text-center cursor-pointer transition-colors"
                                style={{
                                  background: dragOver ? "#B9752B14" : card2,
                                  border: `1.5px dashed ${
                                    dragOver ? "#B9752B" : border2
                                  }`,
                                }}
                              >
                                <input
                                  ref={fileInputRef}
                                  type="file"
                                  accept="image/jpeg,image/png,image/webp,image/gif"
                                  className="hidden"
                                  onChange={(e) =>
                                    handleSelectPhoto(
                                      e.target.files?.[0] ?? null,
                                    )
                                  }
                                />
                                {photoPreview ? (
                                  <div
                                    className="relative inline-block"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={photoPreview}
                                      alt="Selected preview"
                                      className="max-h-48 rounded-xl object-contain mx-auto"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleSelectPhoto(null)}
                                      className="absolute -top-2 -right-2 w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
                                      style={{
                                        background: "#180E02",
                                        color: "#FFF8F0",
                                      }}
                                      aria-label="Remove image"
                                    >
                                      <X size={12} />
                                    </button>
                                  </div>
                                ) : (
                                  <div className="space-y-1.5">
                                    <Upload
                                      size={20}
                                      className="mx-auto"
                                      style={{ color: "#B9752B" }}
                                    />
                                    <p
                                      className="text-xs font-medium"
                                      style={{ color: text }}
                                    >
                                      Drag &amp; drop an image here, or click to
                                      browse
                                    </p>
                                    <p
                                      className="text-[13px]"
                                      style={{ color: textDim }}
                                    >
                                      Up to 5 MB · SHA-256 hashed for duplicate
                                      protection
                                    </p>
                                  </div>
                                )}
                              </div>
                              {photoError && (
                                <p
                                  className="text-xs mt-1.5"
                                  style={{ color: "#F87171" }}
                                >
                                  {photoError}
                                </p>
                              )}
                            </div>

                            <div>
                              <div className="flex items-center justify-between gap-2 mb-1.5">
                                <label
                                  className="text-xs font-semibold"
                                  style={{ color: text }}
                                >
                                  Creative Description *
                                </label>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handlePolishPitch("contest")
                                  }
                                  disabled={polishingPitch}
                                  className="inline-flex items-center gap-1 text-[13px] font-semibold px-2.5 py-1 rounded-lg transition-opacity hover:opacity-85 disabled:opacity-50 cursor-pointer"
                                  style={{
                                    background: "#B9752B1E",
                                    color: "#B9752B",
                                    border: "1px solid #B9752B40",
                                  }}
                                >
                                  {polishingPitch ? (
                                    <Loader2
                                      size={11}
                                      className="animate-spin"
                                    />
                                  ) : (
                                    <Sparkles size={11} />
                                  )}
                                  Polish with AI
                                </button>
                              </div>
                              <textarea
                                value={contestDesc}
                                onChange={(e) => setContestDesc(e.target.value)}
                                rows={4}
                                placeholder="Describe your entry"
                                className="w-full rounded-xl p-3.5 text-xs leading-relaxed focus:outline-none resize-none"
                                style={{
                                  background: card2,
                                  border: `1px solid ${border2}`,
                                  color: text,
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* ── CATEGORY D: IRL TASK / EVENT BOUNTY ── */}
                      {category === "irl" && (
                        <div className="space-y-4">
                          <div>
                            <h3
                              className="text-sm font-bold mb-0.5"
                              style={{ color: text }}
                            >
                              IRL Event Check-In &amp; Proof
                            </h3>
                            <p className="text-xs" style={{ color: textDim }}>
                              Enter the venue Check-In Code and snap a live
                              photo to verify attendance.
                            </p>
                          </div>

                          <div className="space-y-3">
                            {/* Check-In Code */}
                            <div>
                              <div className="flex items-center justify-between gap-2 mb-1.5">
                                <label
                                  className="text-xs font-semibold"
                                  style={{ color: text }}
                                >
                                  Check-In Code
                                  {campaignRow?.checkin_code_hash ? " *" : ""}
                                </label>
                                {checkinFromUrl && (
                                  <span
                                    className="text-[12px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
                                    style={{
                                      background: "#ADC6A32A",
                                      color: "#5A8A52",
                                    }}
                                  >
                                    <QrCode size={10} /> Auto-filled from QR
                                    scan
                                  </span>
                                )}
                              </div>
                              <input
                                type="text"
                                value={checkinCode}
                                onChange={(e) =>
                                  setCheckinCode(e.target.value.toUpperCase())
                                }
                                placeholder="Check-in code"
                                className="w-full rounded-xl px-3.5 py-2.5 text-sm font-mono tracking-widest uppercase focus:outline-none"
                                style={{
                                  background: card2,
                                  border: `1px solid ${border2}`,
                                  color: text,
                                }}
                              />
                            </div>

                            {/* Mobile Camera Capture / Photo Proof */}
                            <div>
                              <label
                                className="block text-xs font-semibold mb-1.5"
                                style={{ color: text }}
                              >
                                Photo Proof{" "}
                                {campaignRow?.require_photo
                                  ? "(Required · max 5 MB)"
                                  : "(Optional · max 5 MB)"}
                              </label>
                              <div
                                className="rounded-xl p-4 text-center"
                                style={{
                                  background: card2,
                                  border: `1.5px dashed ${border2}`,
                                }}
                              >
                                <input
                                  ref={fileInputRef}
                                  type="file"
                                  accept="image/*"
                                  capture="environment"
                                  className="hidden"
                                  onChange={(e) =>
                                    handleSelectPhoto(
                                      e.target.files?.[0] ?? null,
                                    )
                                  }
                                />
                                {photoPreview ? (
                                  <div className="relative inline-block">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={photoPreview}
                                      alt="IRL proof preview"
                                      className="max-h-52 rounded-xl object-contain mx-auto"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleSelectPhoto(null)}
                                      className="absolute -top-2 -right-2 w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
                                      style={{
                                        background: "#180E02",
                                        color: "#FFF8F0",
                                      }}
                                      aria-label="Remove photo"
                                    >
                                      <X size={12} />
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      fileInputRef.current?.click()
                                    }
                                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-85 cursor-pointer"
                                    style={{
                                      background: "#ADC6A32A",
                                      color: "#5A8A52",
                                      border: "1px solid #ADC6A355",
                                    }}
                                  >
                                    <Camera size={15} />
                                    Snap Photo or Upload Proof
                                  </button>
                                )}
                              </div>
                              {photoError && (
                                <p
                                  className="text-xs mt-1.5"
                                  style={{ color: "#F87171" }}
                                >
                                  {photoError}
                                </p>
                              )}
                            </div>

                            {/* Optional Short Note */}
                            <div>
                              <label
                                className="block text-xs font-semibold mb-1.5"
                                style={{ color: text }}
                              >
                                Short Note (Optional)
                              </label>
                              <textarea
                                value={irlNote}
                                onChange={(e) => setIrlNote(e.target.value)}
                                rows={2}
                                placeholder="Add a short note"
                                className="w-full rounded-xl p-3 text-xs leading-relaxed focus:outline-none resize-none"
                                style={{
                                  background: card2,
                                  border: `1px solid ${border2}`,
                                  color: text,
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Error display */}
                      {submitError && (
                        <div
                          className="rounded-xl p-3 flex items-start gap-2"
                          style={{
                            background: "#F8717118",
                            border: "1px solid #F8717140",
                          }}
                        >
                          <AlertTriangle
                            size={14}
                            style={{ color: "#F87171" }}
                            className="shrink-0 mt-0.5"
                          />
                          <p className="text-xs" style={{ color: "#F87171" }}>
                            {submitError}
                          </p>
                        </div>
                      )}

                      {/* Primary Submit CTA */}
                      <button
                        type="button"
                        onClick={() => void submitEntry()}
                        disabled={submitting || entryBlocked || activating}
                        className="w-full py-3 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition-opacity hover:opacity-90 disabled:opacity-45 cursor-pointer"
                        style={{
                          background: "#B9752B",
                          color: "#FFF8F0",
                          boxShadow: "0 4px 16px rgba(185,117,43,0.28)",
                        }}
                      >
                        {submitting ? (
                          <>
                            <Loader2 size={15} className="animate-spin" />
                            Submitting Entry…
                          </>
                        ) : (
                          <>
                            Submit Entry <ArrowRight size={15} />
                          </>
                        )}
                      </button>
                    </div>
                  )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Privy Wrapper Bridge ──────────────────────────────────────────────────────

function QuestDetailWithPrivy({ campaignId }: { campaignId: number }) {
  const { login, linkTwitter, getAccessToken } = usePrivy();
  return (
    <QuestDetailInner
      campaignId={campaignId}
      privyActions={{ login, linkTwitter, getAccessToken }}
    />
  );
}

function QuestDetailNoPrivy({ campaignId }: { campaignId: number }) {
  const { toast } = useToast();
  return (
    <QuestDetailInner
      campaignId={campaignId}
      privyActions={{
        login: () =>
          toast.warning("Privy authentication is not configured in this environment."),
        linkTwitter: () =>
          toast.warning("Privy authentication is not configured in this environment."),
        getAccessToken: async () => null,
      }}
    />
  );
}

export default function QuestDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const campaignId = Number(id);

  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center">
          <Loader2
            size={24}
            className="animate-spin"
            style={{ color: "#B9752B" }}
          />
        </div>
      }
    >
      {isPrivyConfigured ? (
        <QuestDetailWithPrivy campaignId={campaignId} />
      ) : (
        <QuestDetailNoPrivy campaignId={campaignId} />
      )}
    </Suspense>
  );
}
