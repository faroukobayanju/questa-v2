"use client";

import Link from "next/link";
import { usePrivy } from "@privy-io/react-auth";
import { LogOut, Loader2 } from "lucide-react";
import { isPrivyConfigured } from "@/components/Providers";
import { useAuthStore } from "@/store/auth";

interface AccountMenuProps {
  variant?: "dark" | "light";
}

function shortAddress(addr: string): string {
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 5)}…${addr.slice(-4)}`;
}

function initialsFor(label: string): string {
  const clean = label.trim().replace(/^@/, "");
  if (!clean) return "Q";
  const parts = clean.split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function AccountMenuInner({ variant = "dark" }: AccountMenuProps) {
  const { login, logout } = usePrivy();
  const {
    ready,
    authenticated,
    displayName,
    avatarUrl,
    email,
    stellarAddress,
    balanceXlm,
    activating,
  } = useAuthStore();

  const isLight = variant === "light";

  if (!ready) {
    return (
      <div
        className="h-9 w-24 rounded-full animate-pulse"
        style={{
          background: isLight ? "rgba(0,0,0,0.06)" : "rgba(255,255,255,0.08)",
        }}
        aria-label="Loading account"
      />
    );
  }

  if (!authenticated) {
    return (
      <button
        type="button"
        onClick={() => login()}
        className="px-4 py-2 rounded-full text-xs sm:text-sm font-semibold transition-all hover:opacity-90 cursor-pointer shrink-0"
        style={{
          background: "#B9752B",
          color: "#FFF8F0",
          boxShadow: "0 2px 10px rgba(185, 117, 43, 0.30)",
        }}
      >
        Sign In
      </button>
    );
  }

  const label =
    displayName?.trim() ||
    (email ? email.split("@")[0] : null) ||
    (stellarAddress ? shortAddress(stellarAddress) : "Account");

  const pillBg = isLight
    ? "rgba(24, 14, 2, 0.06)"
    : "rgba(255, 255, 255, 0.08)";
  const pillBorder = isLight
    ? "1px solid rgba(24, 14, 2, 0.12)"
    : "1px solid rgba(255, 255, 255, 0.12)";
  const pillText = isLight ? "#180E02" : "#F5F0E8";
  const subText = isLight ? "#6B4C2A" : "#B8A990";

  return (
    <div className="flex items-center gap-1.5 shrink-0">
      <Link
        href="/profile"
        className="flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-full transition-opacity hover:opacity-85 max-w-[190px] sm:max-w-[230px]"
        style={{
          background: pillBg,
          border: pillBorder,
          color: pillText,
        }}
        title="Open Profile & Stellar Wallet Hub"
      >
        {avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={avatarUrl}
            alt={label}
            className="w-6 h-6 rounded-full object-cover shrink-0 border border-amber-500/30"
          />
        ) : (
          <span
            className="w-6 h-6 rounded-full flex items-center justify-center text-[12px] font-bold shrink-0"
            style={{
              background: "linear-gradient(135deg, #B9752B, #D4862F)",
              color: "#FFF8F0",
            }}
          >
            {initialsFor(label)}
          </span>
        )}
        <span className="text-xs font-medium truncate">{label}</span>
        {activating ? (
          <Loader2
            size={12}
            className="animate-spin shrink-0"
            style={{ color: "#B9752B" }}
          />
        ) : balanceXlm !== null ? (
          <span
            className="hidden sm:inline text-[13px] font-mono shrink-0 pl-1 border-l"
            style={{
              color: subText,
              borderColor: isLight
                ? "rgba(24,14,2,0.12)"
                : "rgba(255,255,255,0.12)",
            }}
          >
            {balanceXlm >= 1000
              ? `${(balanceXlm / 1000).toFixed(1)}k`
              : balanceXlm.toFixed(1)}{" "}
            XLM
          </span>
        ) : null}
      </Link>

      <button
        type="button"
        onClick={() => void logout()}
        aria-label="Sign out"
        title="Sign out"
        className="w-8 h-8 rounded-full flex items-center justify-center transition-opacity hover:opacity-80 cursor-pointer shrink-0"
        style={{
          background: pillBg,
          border: pillBorder,
          color: subText,
        }}
      >
        <LogOut size={14} />
      </button>
    </div>
  );
}

export default function AccountMenu(props: AccountMenuProps) {
  if (!isPrivyConfigured) {
    return (
      <Link
        href="/profile"
        className="px-4 py-2 rounded-full text-xs sm:text-sm font-semibold transition-all hover:opacity-90 shrink-0"
        style={{
          background: "#B9752B",
          color: "#FFF8F0",
        }}
      >
        Sign In
      </Link>
    );
  }
  return <AccountMenuInner {...props} />;
}
