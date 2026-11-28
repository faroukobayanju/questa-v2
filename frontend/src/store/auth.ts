import { create } from "zustand";
import { fetchXlmBalance } from "@/lib/stellar";
import { getProfile, type ProfileRow } from "@/lib/supabase";

export type AccessTokenGetter = () => Promise<string | null>;

export interface AuthData {
  ready: boolean;
  authenticated: boolean;
  privyConfigured: boolean;
  privyUserId: string | null;
  stellarAddress: string | null;
  email: string | null;
  twitter: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  balanceXlm: number | null;
  activating: boolean;
}

export interface AuthState extends AuthData {
  setAuthState: (patch: Partial<AuthData>) => void;
  setAccessTokenGetter: (getter: AccessTokenGetter | null) => void;
  reset: (opts?: { ready?: boolean; privyConfigured?: boolean }) => void;
  refreshBalance: () => Promise<number | null>;
  refreshProfile: (
    getAccessTokenOverride?: AccessTokenGetter,
  ) => Promise<ProfileRow | null>;
}

const INITIAL_DATA: AuthData = {
  ready: false,
  authenticated: false,
  privyConfigured: true,
  privyUserId: null,
  stellarAddress: null,
  email: null,
  twitter: null,
  displayName: null,
  avatarUrl: null,
  balanceXlm: null,
  activating: false,
};

let _accessTokenGetter: AccessTokenGetter | null = null;

export const useAuthStore = create<AuthState>()((set, get) => ({
  ...INITIAL_DATA,

  setAuthState: (patch) => set((state) => ({ ...state, ...patch })),

  setAccessTokenGetter: (getter) => {
    _accessTokenGetter = getter;
  },

  reset: (opts) =>
    set({
      ...INITIAL_DATA,
      ready: opts?.ready ?? true,
      privyConfigured: opts?.privyConfigured ?? get().privyConfigured,
    }),

  refreshBalance: async () => {
    const address = get().stellarAddress;
    if (!address) return null;
    try {
      const balanceXlm = await fetchXlmBalance(address);
      set({ balanceXlm });
      return balanceXlm;
    } catch {
      return get().balanceXlm;
    }
  },

  refreshProfile: async (getAccessTokenOverride) => {
    const state = get();
    const tokenGetter = getAccessTokenOverride ?? _accessTokenGetter;

    if (tokenGetter) {
      try {
        const token = await tokenGetter();
        if (token) {
          const res = await fetch("/api/profile", {
            method: "GET",
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${token}`,
            },
          });
          if (res.ok) {
            const payload = (await res.json()) as { profile?: ProfileRow | null };
            const p = payload.profile ?? null;
            if (p) {
              set({
                displayName: p.display_name ?? null,
                avatarUrl: p.avatar_url ?? null,
                twitter: p.twitter ? p.twitter.replace(/^@/, "") : null,
                email: p.email ?? get().email,
              });
            }
            return p;
          }
        }
      } catch {
        // Fall back to direct Supabase read below
      }
    }

    if (!state.stellarAddress) return null;
    try {
      const p = await getProfile(state.stellarAddress);
      if (p) {
        set({
          displayName: p.display_name ?? null,
          avatarUrl: p.avatar_url ?? null,
          twitter: p.twitter ? p.twitter.replace(/^@/, "") : null,
          email: p.email ?? get().email,
        });
      }
      return p;
    } catch {
      return null;
    }
  },
}));
