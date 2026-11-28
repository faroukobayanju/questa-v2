"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTheme } from "@/store/theme";

const FAQS = [
  {
    q: "What is Questa?",
    a: "Questa is an AI-verified quest and campaign platform on Stellar. Organizers launch Hackathons, IRL Events, Contests, and Social Quests, participants submit proof, and XLM rewards settle automatically via Soroban smart contracts in ~5 seconds.",
  },
  {
    q: "Do I need a browser wallet extension?",
    a: "No! Sign in with your email, Google, or X account using Privy. Questa automatically provisions an embedded Stellar wallet for you and sponsors transaction gas via Stellar Fee-Bump.",
  },
  {
    q: "How do I create a campaign?",
    a: "Sign in, go to Campaigns → Create, pick a category (Hackathon, IRL Event, Contest, or Social Quest), configure your rubric and XLM reward pool, and deposit into the Soroban escrow vault.",
  },
  {
    q: "How are XLM rewards distributed?",
    a: "The AI Verifier Agent scores every submission against the campaign rubric, flags spam or sybil entries, and generates a verifiable reasoning hash. Once finalized, the Soroban vault distributes XLM directly to winners' Stellar addresses in ~5 seconds.",
  },
  {
    q: "What does the Verifier Agent do?",
    a: "The Verifier Agent evaluates GitHub repos, live demos, IRL check-in codes/photos, contest submissions, and social posts using DeepSeek AI — scoring quality, checking requirements, and filtering spam or duplicate entries automatically.",
  },
  {
    q: "Do I need to link my X (Twitter) account?",
    a: "Linking X is optional and only needed for Social Quests. Hackathons, Contests, and IRL Events work with just your Privy sign-in.",
  },
  {
    q: "Can I withdraw my earned XLM?",
    a: "Yes. Open your Profile Stellar Wallet Hub to view your full Stellar address, check your live XLM balance, fund testnet XLM in one click, or send XLM to any external Stellar address with zero gas fees.",
  },
];

export default function FAQSection() {
  const [open, setOpen] = useState<number | null>(0);
  const { dark } = useTheme();

  const bg      = dark ? "#0D0A07" : "#F5F0E8";
  const h2Color = dark ? "#F0EAE0" : "#1A0D00";
  const subTxt  = dark ? "#B8A990" : "#6B4C2A";
  const qColor  = dark ? "#F0EAE0" : "#1A0D00";
  const aColor  = dark ? "#B8A990" : "#6B4C2A";
  const chevron = dark ? "#B8A990" : "#8C6A3A";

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
    overflow: "hidden",
  };

  const meshBg = dark
    ? "radial-gradient(ellipse 70% 50% at 30% 60%, rgba(185,117,43,0.07) 0%, transparent 60%), radial-gradient(ellipse 50% 40% at 75% 30%, rgba(173,198,163,0.05) 0%, transparent 60%)"
    : "radial-gradient(ellipse 70% 50% at 30% 60%, rgba(185,117,43,0.10) 0%, transparent 60%), radial-gradient(ellipse 50% 40% at 75% 30%, rgba(173,198,163,0.12) 0%, transparent 60%)";

  return (
    <section className="px-4 md:px-8 lg:px-16 py-20 relative overflow-hidden" style={{ background: bg }}>
      <div className="absolute inset-0 pointer-events-none" style={{ background: meshBg }} />

      <div data-reveal className="text-center mb-12 relative">
        <h2
          className="mb-3"
          style={{ fontSize: "clamp(28px, 4vw, 44px)", fontWeight: 600, letterSpacing: "-0.02em", color: h2Color }}
        >
          Frequently Asked Questions
        </h2>
        <p className="text-sm max-w-lg mx-auto" style={{ color: subTxt }}>
          Everything you need to know about Questa on Stellar Testnet.
        </p>
      </div>

      <div className="max-w-2xl mx-auto space-y-3 relative">
        {FAQS.map((item, i) => (
          <div
            key={i}
            data-reveal
            data-delay={String(Math.min(i + 1, 5))}
            style={glassCard}
          >
            <button
              onClick={() => setOpen(open === i ? null : i)}
              className="w-full flex items-center justify-between px-5 py-4 text-left"
            >
              <span className="text-sm font-medium pr-4" style={{ color: qColor }}>{item.q}</span>
              <ChevronDown
                size={16}
                className="shrink-0 transition-transform duration-200"
                style={{ color: chevron, transform: open === i ? "rotate(180deg)" : "rotate(0deg)" }}
              />
            </button>

            <div
              className="overflow-hidden transition-all duration-200"
              style={{ maxHeight: open === i ? "300px" : "0" }}
            >
              <p className="text-sm leading-relaxed px-5 pb-5" style={{ color: aColor }}>{item.a}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
