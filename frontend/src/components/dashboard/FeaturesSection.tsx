"use client";

import { useTheme } from "@/store/theme";

const FEATURES = [
  {
    title: "AI Verification",
    body: "The Verifier Agent scores social quests, hackathons, contests, and IRL check-ins against your rubric and flags spam, duplicate proof, and sybil wallets.",
    detail: [
      { label: "Engine",    value: "DeepSeek AI"  },
      { label: "Detection", value: "Sybil + Spam" },
    ],
  },
  {
    title: "Campaign Copilot",
    body: "View live participation trends, rubric performance, and suggested adjustments in your campaign dashboard.",
    detail: [
      { label: "Insights",  value: "Live analytics" },
      { label: "Available", value: "Creators only"  },
    ],
  },
  {
    title: "Quest Concierge",
    body: "A chat assistant on each quest page answers questions, explains requirements, and helps participants submit.",
    detail: [
      { label: "Interface", value: "Chat (AI)"  },
      { label: "Context",   value: "Per-quest"  },
    ],
  },
  {
    title: "Fast XLM Payouts",
    body: "Earn native XLM for verified entries. Payouts settle on Stellar in ~5 seconds with an on-chain transaction record.",
    detail: [
      { label: "Network",  value: "Stellar (~5s)" },
      { label: "Payouts",  value: "Automated XLM" },
    ],
  },
  {
    title: "Gasless Sign In",
    body: "Sign in with email, Google, or X via Privy. Questa creates an embedded Stellar wallet for you and covers gas fees with Stellar Fee-Bump.",
    detail: [
      { label: "Auth",     value: "Privy Embedded" },
      { label: "Gas Fees", value: "0 XLM (Sponsored)" },
    ],
  },
  {
    title: "Soroban Escrow",
    body: "Campaign budgets live in a Soroban smart contract on Stellar. No manual custody. Payouts settle directly from the contract using verification hashes.",
    detail: [
      { label: "Architecture", value: "Soroban Vault"  },
      { label: "Distribution", value: "Smart contract" },
    ],
  },
];

export default function FeaturesSection() {
  const { dark } = useTheme();

  const bg      = dark ? "#0D0A07" : "#F5F0E8";
  const h2Color = dark ? "#F0EAE0" : "#1A0D00";
  const bodyTxt = dark ? "#B8A990" : "#6B4C2A";

  const glassCard: React.CSSProperties = {
    background: dark
      ? "linear-gradient(135deg, rgba(255,255,255,0.055) 0%, rgba(255,255,255,0.02) 100%)"
      : "linear-gradient(135deg, rgba(255,255,255,0.75) 0%, rgba(255,255,255,0.45) 100%)",
    backdropFilter:       "blur(20px)",
    WebkitBackdropFilter: "blur(20px)",
    border: dark
      ? "1px solid rgba(255,255,255,0.09)"
      : "1px solid rgba(255,255,255,0.65)",
    boxShadow: dark
      ? "0 8px 32px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.07)"
      : "0 8px 32px rgba(0,0,0,0.07), inset 0 1px 0 rgba(255,255,255,0.9)",
    borderRadius: "18px",
    padding:      "24px",
  };

  const glassInner: React.CSSProperties = {
    background: dark
      ? "rgba(0,0,0,0.25)"
      : "rgba(255,255,255,0.4)",
    backdropFilter:       "blur(8px)",
    WebkitBackdropFilter: "blur(8px)",
    border: dark
      ? "1px solid rgba(255,255,255,0.06)"
      : "1px solid rgba(0,0,0,0.05)",
    borderRadius: "12px",
    padding:      "12px",
    marginTop:    "auto",
  };

  const meshBg = dark
    ? "radial-gradient(ellipse 80% 50% at 20% 40%, rgba(185,117,43,0.08) 0%, transparent 60%), radial-gradient(ellipse 60% 40% at 80% 70%, rgba(173,198,163,0.06) 0%, transparent 60%)"
    : "radial-gradient(ellipse 80% 50% at 20% 40%, rgba(185,117,43,0.10) 0%, transparent 60%), radial-gradient(ellipse 60% 40% at 80% 70%, rgba(173,198,163,0.12) 0%, transparent 60%)";

  return (
    <section
      className="px-4 md:px-8 lg:px-16 py-20 relative overflow-hidden"
      style={{ background: bg }}
    >
      <div className="absolute inset-0 pointer-events-none" style={{ background: meshBg }} />

      <div data-reveal className="text-center mb-14 relative">
        <h2
          className="mb-3"
          style={{ fontSize: "clamp(32px, 5vw, 52px)", fontWeight: 600, letterSpacing: "-0.02em", color: h2Color }}
        >
          Built for Stellar
        </h2>
        <p className="text-base max-w-xl mx-auto" style={{ color: bodyTxt }}>
          Run hackathons, IRL events, contests, and social quests with ~5s XLM payouts.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 relative">
        {FEATURES.map((f, i) => (
          <div
            key={f.title}
            data-reveal
            data-delay={String((i % 3) + 1)}
            className="flex flex-col gap-4"
            style={glassCard}
          >
            <div>
              <h3 className="font-semibold text-base mb-2" style={{ color: h2Color }}>{f.title}</h3>
              <p className="text-sm leading-relaxed" style={{ color: bodyTxt }}>{f.body}</p>
            </div>
            <div className="space-y-2" style={glassInner}>
              {f.detail.map((d) => (
                <div key={d.label} className="flex items-center justify-between">
                  <span className="text-xs" style={{ color: dark ? "rgba(255,255,255,0.35)" : "rgba(0,0,0,0.4)" }}>{d.label}</span>
                  <span className="text-xs font-medium" style={{ color: "#C4720A" }}>{d.value}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
