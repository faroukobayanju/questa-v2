"use client";

import { useEffect, useRef } from "react";
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { useCreateWallet } from "@privy-io/react-auth/extended-chains";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@/components/Toast";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { extractStellarWallet } from "@/lib/privy-stellar";
import { fetchXlmBalance } from "@/lib/stellar";
import type { ProfileRow } from "@/lib/supabase";
import { useAuthStore } from "@/store/auth";

const queryClient = new QueryClient();
const PRIVY_APP_ID = (process.env.NEXT_PUBLIC_PRIVY_APP_ID || "").trim();

export const isPrivyConfigured = PRIVY_APP_ID.length > 0;

function StellarWalletSync() {
  const { ready, authenticated, user, getAccessToken } = usePrivy();
  const { createWallet } = useCreateWallet();

  // Guards prevent duplicate embedded-wallet creation or duplicate activation calls
  const creatingForUserRef = useRef<string | null>(null);
  const activatingKeyRef = useRef<string | null>(null);
  const activatedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    useAuthStore.getState().setAccessTokenGetter(getAccessToken);
    return () => {
      useAuthStore.getState().setAccessTokenGetter(null);
    };
  }, [getAccessToken]);

  useEffect(() => {
    const store = useAuthStore.getState();

    if (!ready) {
      store.setAuthState({ ready: false, privyConfigured: true });
      return;
    }

    if (!authenticated || !user) {
      creatingForUserRef.current = null;
      activatingKeyRef.current = null;
      activatedKeyRef.current = null;
      store.reset({ ready: true, privyConfigured: true });
      return;
    }

    let cancelled = false;
    const abortController = new AbortController();
    let startedActivationKey: string | null = null;

    const email = user.email?.address ?? user.google?.email ?? null;
    const privyTwitter = user.twitter?.username
      ? user.twitter.username.replace(/^@/, "")
      : null;
    const existingWallet = extractStellarWallet(
      (user.linkedAccounts as unknown[]) ?? [],
    );

    store.setAuthState({
      ready: true,
      authenticated: true,
      privyConfigured: true,
      privyUserId: user.id,
      email,
      ...(privyTwitter ? { twitter: privyTwitter } : {}),
      ...(existingWallet ? { stellarAddress: existingWallet.address } : {}),
    });

    async function provisionAndActivate() {
      let address = existingWallet?.address ?? null;

      // 1. Provision embedded Stellar wallet once if missing
      if (!address) {
        if (creatingForUserRef.current === user!.id) return;
        creatingForUserRef.current = user!.id;
        useAuthStore.getState().setAuthState({ activating: true });

        try {
          const created = await createWallet({ chainType: "stellar" });
          const createdAddr =
            created?.wallet &&
            typeof created.wallet.address === "string" &&
            created.wallet.address.startsWith("G")
              ? created.wallet.address
              : null;

          if (!createdAddr) {
            creatingForUserRef.current = null;
            if (
              useAuthStore.getState().privyUserId === user!.id &&
              !activatingKeyRef.current
            ) {
              useAuthStore.getState().setAuthState({ activating: false });
            }
            return;
          }

          address = createdAddr;
          if (useAuthStore.getState().privyUserId === user!.id) {
            useAuthStore.getState().setAuthState({
              stellarAddress: createdAddr,
              ...(cancelled && !activatingKeyRef.current
                ? { activating: false }
                : {}),
            });
          }
        } catch (err) {
          console.warn("[StellarWalletSync] createWallet failed:", err);
          // Allow retry on next render if user still lacks a wallet
          creatingForUserRef.current = null;
          if (
            useAuthStore.getState().privyUserId === user!.id &&
            !activatingKeyRef.current
          ) {
            useAuthStore.getState().setAuthState({ activating: false });
          }
          return;
        }
      }

      if (!address || cancelled) return;

      // 2. Activate Stellar account on-chain (idempotent) & hydrate profile + balance
      const activationKey = `${user!.id}:${address}`;
      if (
        activatedKeyRef.current === activationKey ||
        activatingKeyRef.current === activationKey
      ) {
        return;
      }
      activatingKeyRef.current = activationKey;
      startedActivationKey = activationKey;

      useAuthStore.getState().setAuthState({ activating: true });

      try {
        const token = await getAccessToken();
        if (!token || cancelled) {
          if (activatingKeyRef.current === activationKey) {
            activatingKeyRef.current = null;
          }
          if (!cancelled) {
            useAuthStore.getState().setAuthState({ activating: false });
          }
          return;
        }

        const res = await fetch("/api/stellar/activate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          signal: abortController.signal,
        });

        if (res.ok) {
          const data = (await res.json()) as {
            address?: string;
            activated?: boolean;
            balanceXlm?: number;
            profile?: ProfileRow | null;
          };

          activatedKeyRef.current = activationKey;
          if (activatingKeyRef.current === activationKey) {
            activatingKeyRef.current = null;
          }

          if (!cancelled) {
            const p = data.profile ?? null;
            useAuthStore.getState().setAuthState({
              stellarAddress: data.address ?? address,
              balanceXlm:
                typeof data.balanceXlm === "number" ? data.balanceXlm : null,
              displayName: p?.display_name ?? null,
              avatarUrl: p?.avatar_url ?? null,
              twitter: p?.twitter
                ? p.twitter.replace(/^@/, "")
                : (privyTwitter ?? null),
              email: p?.email ?? email,
              activating: false,
            });
          }
          return;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          if (activatingKeyRef.current === activationKey) {
            activatingKeyRef.current = null;
          }
          return;
        }
        console.warn("[StellarWalletSync] /api/stellar/activate failed:", err);
      }

      if (activatingKeyRef.current === activationKey) {
        activatingKeyRef.current = null;
      }

      // Fallback: hydrate balance & profile even if activation endpoint errored
      try {
        const [bal] = await Promise.all([
          fetchXlmBalance(address).catch(() => null),
          useAuthStore.getState().refreshProfile(getAccessToken),
        ]);
        if (!cancelled) {
          useAuthStore.getState().setAuthState({
            balanceXlm: bal,
            activating: false,
          });
        }
      } catch {
        if (!cancelled) {
          useAuthStore.getState().setAuthState({ activating: false });
        }
      }
    }

    void provisionAndActivate();

    return () => {
      cancelled = true;
      abortController.abort();
      if (startedActivationKey && activatingKeyRef.current === startedActivationKey) {
        activatingKeyRef.current = null;
      }
    };
  }, [ready, authenticated, user, createWallet, getAccessToken]);

  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if (!isPrivyConfigured) {
      useAuthStore.getState().setAuthState({
        ready: true,
        authenticated: false,
        privyConfigured: false,
      });
    }
  }, []);

  const core = (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ErrorBoundary>{children}</ErrorBoundary>
      </ToastProvider>
    </QueryClientProvider>
  );

  if (!isPrivyConfigured) {
    return core;
  }

  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        // Omit loginMethods so Privy renders only the methods enabled in the Privy Dashboard.
        appearance: {
          theme: "dark",
          accentColor: "#B9752B",
        },
      }}
    >
      <StellarWalletSync />
      {core}
    </PrivyProvider>
  );
}
