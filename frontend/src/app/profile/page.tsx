"use client";

import { useState, useEffect, useRef, Suspense } from "react";
import Link from "next/link";
import { usePrivy } from "@privy-io/react-auth";
import { useSignRawHash } from "@privy-io/react-auth/extended-chains";
import { StrKey } from "@stellar/stellar-sdk";
import {
  Copy,
  Check,
  Wallet,
  Loader2,
  LogOut,
  ExternalLink,
  RefreshCw,
  Droplets,
  Send,
  ChevronDown,
  ChevronUp,
  User,
  Mail,
  Upload,
  Trophy,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import AppNav from "@/components/AppNav";
import { isPrivyConfigured } from "@/components/Providers";
import { useToast } from "@/components/Toast";
import { useAuthStore } from "@/store/auth";
import { useTheme } from "@/store/theme";
import { toastMessage } from "@/lib/errors";
import { signAndSponsorTx } from "@/lib/privy-stellar";
import {
  buildSendXlmTx,
  queryVaultPayouts,
  stellarAccountUrl,
  stellarTxUrl,
  stroopsToXlm,
} from "@/lib/stellar";
import {
  getCampaigns,
  getWalletSubmissions,
  type CampaignRow,
  type ProfileRow,
} from "@/lib/supabase";

// ── Constants & Types ─────────────────────────────────────────────────────────

const BASE_RESERVE_XLM = 1;
const MAX_AVATAR_BYTES = 300 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

interface RewardItem {
  submissionId: number;
  campaignId: number;
  title: string;
  category: string;
  payoutStroops: number;
  amountXlm: number;
  txHash: string | null;
  onChainVerified: boolean;
  submittedAt: string;
}

function XIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.741l7.73-8.835L1.254 2.25H8.08l4.253 5.622 5.911-5.622zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

function initialsFor(name: string): string {
  const clean = name.trim();
  if (!clean) return "Q";
  const parts = clean.split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

// ── Main Profile Content (requires PrivyProvider) ─────────────────────────────

function ProfileContent() {
  const { dark } = useTheme();
  const { toast } = useToast();
  const {
    user,
    login,
    logout,
    linkTwitter,
    unlinkTwitter,
    getAccessToken,
  } = usePrivy();
  const { signRawHash } = useSignRawHash();

  const {
    ready,
    authenticated,
    stellarAddress,
    email,
    twitter,
    displayName,
    avatarUrl,
    balanceXlm,
    activating,
    setAuthState,
    refreshBalance,
  } = useAuthStore();

  // Account form state
  const [nameInput, setNameInput] = useState("");
  const [avatarInput, setAvatarInput] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [savedProfile, setSavedProfile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Wallet actions state
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [refreshingBal, setRefreshingBal] = useState(false);
  const [fundingFaucet, setFundingFaucet] = useState(false);

  // Send / Withdraw XLM state
  const [sendOpen, setSendOpen] = useState(false);
  const [sendDest, setSendDest] = useState("");
  const [sendAmount, setSendAmount] = useState("");
  const [sendMemo, setSendMemo] = useState("");
  const [sendingXlm, setSendingXlm] = useState(false);
  const [sendError, setSendError] = useState("");
  const [lastTx, setLastTx] = useState<{ hash: string; explorerUrl: string } | null>(null);

  // Social link state
  const [unlinkingX, setUnlinkingX] = useState(false);
  const lastSyncedTwitterRef = useRef<string | null>(null);

  // Earned rewards state
  const [rewards, setRewards] = useState<RewardItem[]>([]);
  const [loadingRewards, setLoadingRewards] = useState(false);

  // Hydrate form fields when store profile loads
  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setNameInput(displayName ?? "");
      setAvatarInput(avatarUrl ?? "");
    });
    return () => {
      cancelled = true;
    };
  }, [displayName, avatarUrl]);

  // Sync Privy-linked Twitter handle to /api/profile whenever it updates
  const privyTwitterUsername = user?.twitter?.username
    ? user.twitter.username.replace(/^@/, "")
    : null;
  const activeTwitter = privyTwitterUsername || twitter || null;

  useEffect(() => {
    if (!authenticated || !stellarAddress || !privyTwitterUsername) return;
    if (privyTwitterUsername === twitter) return;
    if (lastSyncedTwitterRef.current === privyTwitterUsername) return;
    lastSyncedTwitterRef.current = privyTwitterUsername;

    (async () => {
      try {
        const token = await getAccessToken();
        if (!token) return;
        const res = await fetch("/api/profile", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ twitter: privyTwitterUsername }),
        });
        if (res.ok) {
          const data = (await res.json()) as { profile?: ProfileRow };
          setAuthState({
            twitter: data.profile?.twitter ?? privyTwitterUsername,
          });
        }
      } catch {
        // Non-fatal; will sync on next profile refresh
      }
    })();
  }, [authenticated, stellarAddress, privyTwitterUsername, twitter, getAccessToken, setAuthState]);

  // Load earned rewards from Supabase submissions + verify against Soroban payouts
  useEffect(() => {
    let cancelled = false;
    if (!stellarAddress) {
      Promise.resolve().then(() => {
        if (!cancelled) setRewards([]);
      });
      return () => {
        cancelled = true;
      };
    }

    (async () => {
      setLoadingRewards(true);
      try {
        const [subs, campaigns] = await Promise.all([
          getWalletSubmissions(stellarAddress),
          getCampaigns({ limit: 200 }),
        ]);

        const campaignMap = new Map<number, CampaignRow>(
          campaigns.map((c) => [c.campaign_id, c]),
        );

        const paidSubs = subs.filter((s) => (s.payout_stroops ?? 0) > 0);
        const uniqueCampaignIds = Array.from(
          new Set(paidSubs.map((s) => s.campaign_id)),
        );

        // Best-effort on-chain verification via Soroban get_payouts
        const onChainVerifiedMap = new Map<number, boolean>();
        await Promise.all(
          uniqueCampaignIds.map(async (cid) => {
            try {
              const payouts = await queryVaultPayouts(cid);
              const matched = payouts.some(
                (p) => p.recipient === stellarAddress && p.amount > BigInt(0),
              );
              onChainVerifiedMap.set(cid, matched);
            } catch {
              onChainVerifiedMap.set(cid, false);
            }
          }),
        );

        const items: RewardItem[] = paidSubs.map((s) => {
          const camp = campaignMap.get(s.campaign_id);
          const stroops = s.payout_stroops ?? 0;
          return {
            submissionId: s.id,
            campaignId: s.campaign_id,
            title: camp?.title ?? `Campaign #${s.campaign_id}`,
            category: camp?.category ?? "quest",
            payoutStroops: stroops,
            amountXlm: stroopsToXlm(stroops),
            txHash: camp?.distribute_tx_hash ?? s.tx_hash ?? null,
            onChainVerified: onChainVerifiedMap.get(s.campaign_id) ?? false,
            submittedAt: s.submitted_at,
          };
        });

        if (!cancelled) setRewards(items);
      } catch {
        if (!cancelled) setRewards([]);
      } finally {
        if (!cancelled) setLoadingRewards(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [stellarAddress]);

  // ── Handlers ────────────────────────────────────────────────────────────────

  const handleCopyAddress = () => {
    if (!stellarAddress) return;
    navigator.clipboard.writeText(stellarAddress);
    setCopiedAddr(true);
    toast.success("Stellar address copied to clipboard.");
    setTimeout(() => setCopiedAddr(false), 1800);
  };

  const handleRefreshBalance = async () => {
    if (!stellarAddress || refreshingBal) return;
    setRefreshingBal(true);
    try {
      await refreshBalance();
    } finally {
      setRefreshingBal(false);
    }
  };

  const handleFundFaucet = async () => {
    if (!stellarAddress || fundingFaucet) return;
    setFundingFaucet(true);
    try {
      const token = await getAccessToken();
      if (!token) {
        toast.error("Please sign in again to fund your testnet wallet.");
        return;
      }
      const res = await fetch("/api/stellar/faucet", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        funded?: boolean;
        balanceXlm?: number;
        error?: string;
      };
      if (!res.ok || !data.funded) {
        toast.error(data.error || "Could not fund testnet XLM right now.");
        return;
      }
      if (typeof data.balanceXlm === "number") {
        setAuthState({ balanceXlm: data.balanceXlm });
      } else {
        await refreshBalance();
      }
      toast.success("Testnet XLM funded! Your balance has been updated.");
    } catch (err) {
      toast.error(toastMessage(err));
    } finally {
      setFundingFaucet(false);
    }
  };

  const handleAvatarFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      toast.error("Please choose a PNG, JPEG, WebP, or GIF image.");
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      toast.error("Avatar image must be 300 KB or smaller.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setAvatarInput(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stellarAddress || savingProfile) return;
    setSavingProfile(true);
    try {
      const token = await getAccessToken();
      if (!token) {
        toast.error("Please sign in again to save your profile.");
        return;
      }
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          display_name: nameInput.trim() || null,
          avatar_url: avatarInput.trim() || null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        profile?: ProfileRow;
        error?: string;
      };
      if (!res.ok) {
        toast.error(data.error || "Failed to save profile.");
        return;
      }
      setAuthState({
        displayName: data.profile?.display_name ?? (nameInput.trim() || null),
        avatarUrl: data.profile?.avatar_url ?? (avatarInput.trim() || null),
      });
      setSavedProfile(true);
      toast.success("Profile saved.");
      setTimeout(() => setSavedProfile(false), 2200);
    } catch (err) {
      toast.error(toastMessage(err));
    } finally {
      setSavingProfile(false);
    }
  };

  const maxSendableXlm =
    balanceXlm !== null ? Math.max(0, balanceXlm - BASE_RESERVE_XLM) : 0;
  const flooredMaxSendableXlm = Math.floor(maxSendableXlm * 1e4) / 1e4;

  const handleSendXlm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stellarAddress || sendingXlm) return;

    setSendError("");
    setLastTx(null);

    const dest = sendDest.trim();
    if (!StrKey.isValidEd25519PublicKey(dest)) {
      setSendError("Enter a valid Stellar G... public key.");
      return;
    }
    if (dest === stellarAddress) {
      setSendError("Destination address cannot be your own wallet.");
      return;
    }

    const amt = Number(sendAmount.trim());
    if (!Number.isFinite(amt) || amt <= 0) {
      setSendError("Enter an XLM amount greater than 0.");
      return;
    }
    if (balanceXlm === null || amt > maxSendableXlm) {
      setSendError(
        `Amount exceeds your sendable balance (${flooredMaxSendableXlm.toFixed(4)} XLM, keeping ${BASE_RESERVE_XLM} XLM base reserve).`,
      );
      return;
    }

    setSendingXlm(true);
    try {
      const { xdr, txHashHex } = await buildSendXlmTx({
        from: stellarAddress,
        to: dest,
        amountXlm: sendAmount.trim(),
        memo: sendMemo.trim() || undefined,
      });

      const result = await signAndSponsorTx(
        xdr,
        txHashHex,
        stellarAddress,
        signRawHash,
        getAccessToken,
      );

      setLastTx({ hash: result.txHash, explorerUrl: result.explorerUrl });
      setSendDest("");
      setSendAmount("");
      setSendMemo("");
      toast.success(`Sent ${amt} XLM with 0 gas fees!`);
      await refreshBalance();
    } catch (err) {
      const msg = toastMessage(err);
      setSendError(msg);
      toast.error(msg);
    } finally {
      setSendingXlm(false);
    }
  };

  const handleUnlinkTwitter = async () => {
    if (unlinkingX) return;
    setUnlinkingX(true);
    try {
      if (user?.twitter?.subject) {
        await unlinkTwitter(user.twitter.subject);
      }
      const token = await getAccessToken();
      if (token) {
        await fetch("/api/profile", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ twitter: null }),
        });
      }
      lastSyncedTwitterRef.current = null;
      setAuthState({ twitter: null });
      toast.info("X account unlinked.");
    } catch (err) {
      toast.error(toastMessage(err));
    } finally {
      setUnlinkingX(false);
    }
  };

  // ── Palette (warm-cream / dark-amber) ───────────────────────────────────────

  const bg        = dark ? "#0D0A07" : "#F5F0E8";
  const border    = dark ? "#2A2018" : "#E2DAC8";
  const text      = dark ? "#F0EAE0" : "#180E02";
  const textMuted = dark ? "#7A6855" : "#8C6A3A";
  const inputBg   = dark ? "#100D0A" : "#FAF7F2";
  const inputBdr  = dark ? "#2A2018" : "#DDD6C5";
  const labelClr  = dark ? "#B8A990" : "#6B4C2A";
  const sectionHd = dark ? "#1C1510" : "#EDE8DF";

  const glassCard: React.CSSProperties = {
    background: dark
      ? "linear-gradient(135deg, rgba(255,255,255,0.04) 0%, rgba(255,255,255,0.015) 100%)"
      : "linear-gradient(135deg, rgba(255,255,255,0.82) 0%, rgba(255,255,255,0.52) 100%)",
    backdropFilter: "blur(20px)",
    WebkitBackdropFilter: "blur(20px)",
    border: dark
      ? "1px solid rgba(255,255,255,0.07)"
      : "1px solid rgba(255,255,255,0.75)",
    boxShadow: dark
      ? "0 8px 32px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.06)"
      : "0 8px 32px rgba(0,0,0,0.07), inset 0 1px 0 rgba(255,255,255,0.95)",
    borderRadius: "16px",
    overflow: "hidden",
  };

  const hdStyle: React.CSSProperties = {
    background: dark ? "rgba(0,0,0,0.25)" : "rgba(255,255,255,0.35)",
    borderBottom: dark
      ? "1px solid rgba(255,255,255,0.06)"
      : "1px solid rgba(0,0,0,0.05)",
  };

  const totalEarnedStroops = rewards.reduce((acc, r) => acc + r.payoutStroops, 0);
  const totalEarnedXlm = stroopsToXlm(totalEarnedStroops);

  return (
    <div style={{ background: bg, minHeight: "100vh" }}>
      <AppNav />

      <div className="max-w-2xl mx-auto px-4 py-10">
        <div className="flex items-start justify-between gap-4 mb-8">
          <div>
            <h1
              className="mb-1"
              style={{
                fontSize: "clamp(24px, 3vw, 32px)",
                fontWeight: 600,
                color: text,
                letterSpacing: "-0.02em",
              }}
            >
              Profile &amp; Stellar Wallet Hub
            </h1>
            <p className="text-sm" style={{ color: textMuted }}>
              {authenticated
                ? "Manage your Questa identity, embedded Stellar wallet, and XLM rewards."
                : "Sign in with email, Google, or X to access your embedded Stellar wallet."}
            </p>
          </div>
          {authenticated && (
            <button
              type="button"
              onClick={() => void logout()}
              className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium transition-opacity hover:opacity-80 cursor-pointer"
              style={{
                background: dark ? "rgba(255,255,255,0.06)" : "rgba(24,14,2,0.06)",
                border: `1px solid ${border}`,
                color: textMuted,
              }}
            >
              <LogOut size={13} />
              Sign Out
            </button>
          )}
        </div>

        {/* Loading Privy state */}
        {!ready && (
          <div className="flex items-center justify-center py-16">
            <Loader2 size={24} className="animate-spin" style={{ color: "#B9752B" }} />
          </div>
        )}

        {/* Logged-out CTA */}
        {ready && !authenticated && (
          <div className="p-8 text-center" style={glassCard}>
            <div
              className="w-12 h-12 rounded-2xl mx-auto mb-4 flex items-center justify-center"
              style={{ background: "#B9752B20", color: "#B9752B" }}
            >
              <Sparkles size={22} />
            </div>
            <h2 className="text-lg font-semibold mb-2" style={{ color: text }}>
              Sign in to Questa
            </h2>
            <p className="text-sm max-w-md mx-auto mb-6" style={{ color: textMuted }}>
              We automatically provision an embedded Stellar wallet for your account — no browser
              extension needed, and all transaction gas is sponsored.
            </p>
            <button
              type="button"
              onClick={() => login()}
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-full text-sm font-semibold transition-opacity hover:opacity-90 cursor-pointer"
              style={{ background: "#B9752B", color: "#FFF8F0" }}
            >
              Sign In
            </button>
          </div>
        )}

        {/* Authenticated Hub */}
        {ready && authenticated && (
          <div className="space-y-5">
            {/* ── 1. Account & Profile Card ── */}
            <form onSubmit={handleSaveProfile} style={glassCard}>
              <div className="px-6 py-4 flex items-center justify-between" style={hdStyle}>
                <div className="flex items-center gap-2">
                  <User size={13} style={{ color: textMuted }} />
                  <p className="text-xs font-bold uppercase tracking-wider" style={{ color: textMuted }}>
                    Account &amp; Profile
                  </p>
                </div>
                {email && (
                  <span
                    className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium max-w-[220px] truncate"
                    style={{
                      background: dark ? "rgba(185,117,43,0.16)" : "rgba(185,117,43,0.12)",
                      color: "#B9752B",
                      border: "1px solid rgba(185,117,43,0.28)",
                    }}
                    title={email}
                  >
                    <Mail size={11} className="shrink-0" />
                    <span className="truncate">{email}</span>
                  </span>
                )}
              </div>

              <div className="px-6 py-5 space-y-4">
                {/* Avatar preview + uploader */}
                <div className="flex items-center gap-4">
                  {avatarInput ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={avatarInput}
                      alt="Profile avatar"
                      className="w-14 h-14 rounded-2xl object-cover shrink-0 border"
                      style={{ borderColor: border }}
                    />
                  ) : (
                    <div
                      className="w-14 h-14 rounded-2xl flex items-center justify-center text-base font-bold shrink-0"
                      style={{
                        background: "linear-gradient(135deg, #B9752B, #D4862F)",
                        color: "#FFF8F0",
                      }}
                    >
                      {initialsFor(nameInput || email || "Q")}
                    </div>
                  )}

                  <div className="flex-1 min-w-0 space-y-2">
                    <label className="block text-xs font-medium" style={{ color: labelClr }}>
                      Avatar URL or Upload
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={avatarInput}
                        onChange={(e) => setAvatarInput(e.target.value)}
                        placeholder="https://… or upload an image (≤ 300 KB)"
                        className="flex-1 min-w-0 rounded-lg px-3 py-2 text-xs focus:outline-none"
                        style={{
                          background: inputBg,
                          border: `1px solid ${inputBdr}`,
                          color: text,
                        }}
                      />
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={handleAvatarFileChange}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-opacity hover:opacity-80 cursor-pointer"
                        style={{
                          background: sectionHd,
                          border: `1px solid ${border}`,
                          color: text,
                        }}
                      >
                        <Upload size={12} />
                        Upload
                      </button>
                    </div>
                  </div>
                </div>

                {/* Display Name */}
                <div>
                  <label
                    htmlFor="profile-display-name"
                    className="block text-xs font-medium mb-1.5"
                    style={{ color: labelClr }}
                  >
                    Display Name
                  </label>
                  <input
                    id="profile-display-name"
                    type="text"
                    maxLength={60}
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="e.g. Ada Builder"
                    className="w-full rounded-lg px-3.5 py-2.5 text-sm focus:outline-none"
                    style={{
                      background: inputBg,
                      border: `1px solid ${inputBdr}`,
                      color: text,
                    }}
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-1">
                  <button
                    type="submit"
                    disabled={!stellarAddress || savingProfile}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    style={{ background: "#B9752B", color: "#FFF8F0" }}
                  >
                    {savingProfile ? (
                      <>
                        <Loader2 size={14} className="animate-spin" /> Saving…
                      </>
                    ) : savedProfile ? (
                      <>
                        <Check size={14} /> Saved!
                      </>
                    ) : (
                      "Save Profile"
                    )}
                  </button>
                </div>
              </div>
            </form>

            {/* ── 2. Stellar Wallet & Balance Card ── */}
            <div style={glassCard}>
              <div className="px-6 py-4 flex items-center justify-between" style={hdStyle}>
                <div className="flex items-center gap-2">
                  <Wallet size={13} style={{ color: textMuted }} />
                  <p className="text-xs font-bold uppercase tracking-wider" style={{ color: textMuted }}>
                    Stellar Embedded Wallet
                  </p>
                </div>
                <span
                  className="text-[11px] font-medium px-2.5 py-0.5 rounded-full"
                  style={{
                    background: "#ADC6A328",
                    color: dark ? "#ADC6A3" : "#3E6137",
                    border: "1px solid #ADC6A344",
                  }}
                >
                  Stellar Testnet · 0 Gas
                </span>
              </div>

              <div className="px-6 py-5 space-y-5">
                {/* Balance header + Refresh + Fund Testnet XLM */}
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                  <div>
                    <p className="text-xs font-medium mb-1" style={{ color: textMuted }}>
                      Available Balance
                    </p>
                    <div className="flex items-baseline gap-2">
                      {activating && balanceXlm === null ? (
                        <span className="inline-flex items-center gap-2 text-lg font-semibold" style={{ color: textMuted }}>
                          <Loader2 size={16} className="animate-spin" style={{ color: "#B9752B" }} />
                          Activating wallet…
                        </span>
                      ) : (
                        <>
                          <span
                            className="text-3xl font-bold tracking-tight font-mono"
                            style={{ color: text }}
                          >
                            {balanceXlm !== null
                              ? balanceXlm.toLocaleString(undefined, {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 4,
                                })
                              : "0.00"}
                          </span>
                          <span className="text-sm font-semibold" style={{ color: "#B9752B" }}>
                            XLM
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleRefreshBalance}
                      disabled={!stellarAddress || refreshingBal}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
                      style={{
                        background: sectionHd,
                        border: `1px solid ${border}`,
                        color: text,
                      }}
                    >
                      <RefreshCw size={13} className={refreshingBal ? "animate-spin" : ""} />
                      Refresh
                    </button>

                    <button
                      type="button"
                      onClick={handleFundFaucet}
                      disabled={!stellarAddress || fundingFaucet}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-40 cursor-pointer"
                      style={{
                        background: "#B9752B",
                        color: "#FFF8F0",
                      }}
                    >
                      {fundingFaucet ? (
                        <>
                          <Loader2 size={13} className="animate-spin" /> Funding…
                        </>
                      ) : (
                        <>
                          <Droplets size={13} /> Fund Testnet XLM
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Full G... Address row */}
                <div>
                  <p className="text-xs font-medium mb-1.5 flex items-center gap-1.5" style={{ color: labelClr }}>
                    <span className="w-2 h-2 rounded-full shrink-0 inline-block" style={{ background: "#4ADE80" }} />
                    Stellar Public Address (G…)
                  </p>
                  <div className="flex items-center gap-2">
                    <div
                      className="flex-1 min-w-0 rounded-lg px-3.5 py-2.5 text-xs sm:text-sm font-mono break-all"
                      style={{
                        background: inputBg,
                        border: `1px solid ${inputBdr}`,
                        color: stellarAddress ? text : textMuted,
                      }}
                    >
                      {stellarAddress ?? (activating ? "Provisioning embedded Stellar wallet…" : "Not provisioned yet")}
                    </div>
                    {stellarAddress && (
                      <>
                        <button
                          type="button"
                          onClick={handleCopyAddress}
                          aria-label="Copy Stellar address"
                          title="Copy Stellar address"
                          className="shrink-0 w-9 h-9 rounded-lg flex items-center justify-center transition-opacity hover:opacity-80 cursor-pointer"
                          style={{
                            background: copiedAddr ? "#ADC6A322" : sectionHd,
                            border: `1px solid ${border}`,
                            color: copiedAddr ? "#5A7A52" : textMuted,
                          }}
                        >
                          {copiedAddr ? <Check size={14} /> : <Copy size={14} />}
                        </button>
                        <a
                          href={stellarAccountUrl(stellarAddress)}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="View on Stellar Expert"
                          title="View on Stellar Expert"
                          className="shrink-0 h-9 px-2.5 rounded-lg inline-flex items-center gap-1 text-xs font-medium transition-opacity hover:opacity-80"
                          style={{
                            background: sectionHd,
                            border: `1px solid ${border}`,
                            color: "#B9752B",
                          }}
                        >
                          <ExternalLink size={13} />
                          <span className="hidden sm:inline">Explorer</span>
                        </a>
                      </>
                    )}
                  </div>
                </div>

                {/* Collapsible Send / Withdraw XLM */}
                <div
                  className="rounded-xl overflow-hidden"
                  style={{
                    background: dark ? "rgba(0,0,0,0.22)" : "rgba(24,14,2,0.03)",
                    border: `1px solid ${border}`,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setSendOpen((o) => !o)}
                    className="w-full flex items-center justify-between px-4 py-3 text-left cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold" style={{ color: text }}>
                      <Send size={14} style={{ color: "#B9752B" }} />
                      Send / Withdraw XLM
                    </span>
                    <span style={{ color: textMuted }}>
                      {sendOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </span>
                  </button>

                  {sendOpen && (
                    <form
                      onSubmit={handleSendXlm}
                      className="px-4 pb-4 pt-1 space-y-3 border-t"
                      style={{ borderColor: border }}
                    >
                      <p className="text-[11px]" style={{ color: textMuted }}>
                        Transfer XLM to any Stellar address. Gas fees are sponsored (0 XLM fee),
                        and {BASE_RESERVE_XLM} XLM is kept as the Stellar account base reserve.
                      </p>

                      <div>
                        <label className="block text-xs font-medium mb-1" style={{ color: labelClr }}>
                          Destination Stellar Address
                        </label>
                        <input
                          type="text"
                          value={sendDest}
                          onChange={(e) => setSendDest(e.target.value)}
                          placeholder="G…"
                          className="w-full rounded-lg px-3 py-2 text-xs font-mono focus:outline-none"
                          style={{
                            background: inputBg,
                            border: `1px solid ${inputBdr}`,
                            color: text,
                          }}
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-xs font-medium" style={{ color: labelClr }}>
                              Amount (XLM)
                            </label>
                            <button
                              type="button"
                              onClick={() =>
                                setSendAmount(
                                  flooredMaxSendableXlm > 0
                                    ? flooredMaxSendableXlm.toFixed(4)
                                    : "",
                                )
                              }
                              className="text-[11px] font-medium hover:underline cursor-pointer"
                              style={{ color: "#B9752B" }}
                            >
                              Max: {(Math.floor(maxSendableXlm * 1e2) / 1e2).toFixed(2)} XLM
                            </button>
                          </div>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={sendAmount}
                            onChange={(e) => setSendAmount(e.target.value)}
                            placeholder="10"
                            className="w-full rounded-lg px-3 py-2 text-xs font-mono focus:outline-none"
                            style={{
                              background: inputBg,
                              border: `1px solid ${inputBdr}`,
                              color: text,
                            }}
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-medium mb-1" style={{ color: labelClr }}>
                            Memo (optional)
                          </label>
                          <input
                            type="text"
                            maxLength={28}
                            value={sendMemo}
                            onChange={(e) => setSendMemo(e.target.value)}
                            placeholder="Withdrawal note"
                            className="w-full rounded-lg px-3 py-2 text-xs focus:outline-none"
                            style={{
                              background: inputBg,
                              border: `1px solid ${inputBdr}`,
                              color: text,
                            }}
                          />
                        </div>
                      </div>

                      {sendError && (
                        <p className="text-xs" style={{ color: "#F87171" }}>
                          {sendError}
                        </p>
                      )}

                      {lastTx && (
                        <div
                          className="rounded-lg px-3 py-2.5 text-xs flex items-center justify-between gap-2"
                          style={{
                            background: "#4ADE8014",
                            border: "1px solid #4ADE8033",
                            color: dark ? "#4ADE80" : "#166534",
                          }}
                        >
                          <span className="truncate">
                            Transfer confirmed ({lastTx.hash.slice(0, 10)}…)
                          </span>
                          <a
                            href={lastTx.explorerUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="shrink-0 inline-flex items-center gap-1 font-semibold underline"
                          >
                            Stellar Expert <ExternalLink size={11} />
                          </a>
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={!stellarAddress || sendingXlm}
                        className="w-full py-2.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 cursor-pointer"
                        style={{ background: "#B9752B", color: "#FFF8F0" }}
                      >
                        {sendingXlm ? (
                          <>
                            <Loader2 size={13} className="animate-spin" /> Signing &amp; Sponsoring…
                          </>
                        ) : (
                          <>
                            <Send size={13} /> Send XLM (0 Gas)
                          </>
                        )}
                      </button>
                    </form>
                  )}
                </div>
              </div>
            </div>

            {/* ── 3. Social Link Card (X / Twitter via Privy) ── */}
            <div style={glassCard}>
              <div className="px-6 py-4 flex items-center justify-between" style={hdStyle}>
                <p className="text-xs font-bold uppercase tracking-wider" style={{ color: textMuted }}>
                  Social Link (X / Twitter)
                </p>
                <span className="text-[11px]" style={{ color: textMuted }}>
                  Optional
                </span>
              </div>

              <div className="px-6 py-5">
                <p className="text-xs mb-4 leading-relaxed" style={{ color: textMuted }}>
                  Linking X is <strong style={{ color: text }}>only required for Social Quests</strong>.
                  Hackathons, Contests, and IRL Events work without linking X.
                </p>

                {activeTwitter ? (
                  <div
                    className="flex items-center justify-between px-4 py-3 rounded-xl"
                    style={{
                      background: dark ? "#0D0D0D" : "#FAF7F2",
                      border: `1px solid ${border}`,
                    }}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                        style={{ background: "#000", color: "#FFF" }}
                      >
                        <XIcon size={13} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate" style={{ color: text }}>
                          @{activeTwitter}
                        </p>
                        <p className="text-xs" style={{ color: textMuted }}>
                          Linked via Privy
                        </p>
                      </div>
                      <span
                        className="text-xs px-2 py-0.5 rounded-full font-medium shrink-0"
                        style={{
                          background: "#4ADE8022",
                          color: dark ? "#4ADE80" : "#166534",
                          border: "1px solid #4ADE8033",
                        }}
                      >
                        Connected
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={handleUnlinkTwitter}
                      disabled={unlinkingX}
                      className="flex items-center gap-1.5 text-xs transition-opacity hover:opacity-70 disabled:opacity-40 cursor-pointer shrink-0 ml-2"
                      style={{ color: textMuted }}
                    >
                      {unlinkingX ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <LogOut size={12} />
                      )}
                      Unlink
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => linkTwitter()}
                    className="w-full flex items-center justify-center gap-2.5 py-3 text-sm font-semibold rounded-xl transition-all hover:opacity-90 cursor-pointer"
                    style={{ background: "#000", color: "#FFF", border: "1px solid #2A2A2A" }}
                  >
                    <XIcon size={14} /> Link X (Twitter)
                  </button>
                )}
              </div>
            </div>

            {/* ── 4. Earned Rewards Card ── */}
            <div style={glassCard}>
              <div className="px-6 py-4 flex items-center justify-between" style={hdStyle}>
                <div className="flex items-center gap-2">
                  <Trophy size={13} style={{ color: textMuted }} />
                  <p className="text-xs font-bold uppercase tracking-wider" style={{ color: textMuted }}>
                    Earned XLM Rewards
                  </p>
                </div>
                <span
                  className="text-xs font-bold font-mono"
                  style={{ color: dark ? "#4ADE80" : "#166534" }}
                >
                  {totalEarnedXlm.toFixed(4)} XLM earned
                </span>
              </div>

              <div className="px-6 py-5">
                {loadingRewards ? (
                  <div className="flex items-center justify-center py-6">
                    <Loader2 size={18} className="animate-spin" style={{ color: "#B9752B" }} />
                  </div>
                ) : rewards.length === 0 ? (
                  <div
                    className="rounded-xl py-8 px-4 text-center"
                    style={{
                      background: dark ? "rgba(0,0,0,0.2)" : "rgba(24,14,2,0.03)",
                      border: `1px dashed ${border}`,
                    }}
                  >
                    <p className="text-xs font-medium mb-1" style={{ color: text }}>
                      No XLM payouts yet
                    </p>
                    <p className="text-xs mb-4" style={{ color: textMuted }}>
                      Complete a Hackathon, IRL Event, Contest, or Social Quest to earn XLM.
                    </p>
                    <Link
                      href="/quests"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold transition-opacity hover:opacity-90"
                      style={{ background: "#B9752B", color: "#FFF8F0" }}
                    >
                      Browse Quests
                    </Link>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {rewards.map((r) => (
                      <div
                        key={r.submissionId}
                        className="flex items-center justify-between gap-3 rounded-xl px-4 py-3"
                        style={{
                          background: dark ? "#0D0D0D" : "#FAF7F2",
                          border: `1px solid ${border}`,
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <Link
                              href={`/quests/${r.campaignId}`}
                              className="text-xs sm:text-sm font-medium truncate hover:underline"
                              style={{ color: text }}
                            >
                              {r.title}
                            </Link>
                            {r.onChainVerified && (
                              <span
                                className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full shrink-0"
                                style={{
                                  background: "#4ADE801A",
                                  color: dark ? "#4ADE80" : "#166534",
                                }}
                                title="Verified on-chain in Soroban vault"
                              >
                                <ShieldCheck size={10} /> On-chain
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5 text-[11px]" style={{ color: textMuted }}>
                            <span className="capitalize">{r.category}</span>
                            <span>·</span>
                            <span>Quest #{r.campaignId}</span>
                            {r.txHash && (
                              <>
                                <span>·</span>
                                <a
                                  href={stellarTxUrl(r.txHash)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 hover:underline"
                                  style={{ color: "#B9752B" }}
                                >
                                  Stellar Expert <ExternalLink size={10} />
                                </a>
                              </>
                            )}
                          </div>
                        </div>

                        <span
                          className="text-xs sm:text-sm font-bold font-mono shrink-0"
                          style={{ color: dark ? "#4ADE80" : "#166534" }}
                        >
                          +{r.amountXlm.toFixed(4)} XLM
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ProfileUnconfiguredFallback() {
  const { dark } = useTheme();
  const bg = dark ? "#0D0A07" : "#F5F0E8";
  const text = dark ? "#F0EAE0" : "#180E02";
  const textMuted = dark ? "#7A6855" : "#8C6A3A";

  return (
    <div style={{ background: bg, minHeight: "100vh" }}>
      <AppNav />
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <h1 className="text-2xl font-semibold mb-2" style={{ color: text }}>
          Profile &amp; Stellar Wallet Hub
        </h1>
        <p className="text-sm" style={{ color: textMuted }}>
          Configure <code>NEXT_PUBLIC_PRIVY_APP_ID</code> to enable Privy sign-in and your
          embedded Stellar wallet.
        </p>
      </div>
    </div>
  );
}

export default function ProfilePage() {
  return (
    <Suspense
      fallback={
        <div
          className="min-h-screen flex items-center justify-center"
          style={{ background: "#F5F0E8" }}
        >
          <div className="w-6 h-6 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      {isPrivyConfigured ? <ProfileContent /> : <ProfileUnconfiguredFallback />}
    </Suspense>
  );
}
