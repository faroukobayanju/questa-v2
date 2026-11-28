"use client";

import { useState, useEffect } from "react";
import {
  queryVaultStats,
  stroopsToXlm,
  type OnChainGlobalStats,
} from "@/lib/stellar";

const LIGHT: { color: string; bg: string }[] = [
  { color: "#B9752B", bg: "#B9752B18" },
  { color: "#5A7A52", bg: "#ADC6A320" },
  { color: "#180E02", bg: "#DDD6C5" },
  { color: "#B9752B", bg: "#ADC6A330" },
];

const DARK: { color: string; bg: string }[] = [
  { color: "#D4862F", bg: "#D4862F20" },
  { color: "#7DB573", bg: "#7DB57320" },
  { color: "#F0EAE0", bg: "#2A2018" },
  { color: "#D4862F", bg: "#ADC6A322" },
];

export default function HeroStats({ dark = false }: { dark?: boolean }) {
  const [stats, setStats] = useState<OnChainGlobalStats | null>(null);

  useEffect(() => {
    let cancelled = false;
    queryVaultStats()
      .then((s) => {
        if (!cancelled) setStats(s);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const xlmDistributed = stats
    ? stroopsToXlm(stats.total_rewards_distributed).toFixed(2)
    : "0";

  const rows = [
    {
      label: "Total Campaigns",
      value: stats ? String(stats.total_campaigns) : "0",
    },
    {
      label: "Winners Paid",
      value: stats ? String(stats.total_winners_paid) : "0",
    },
    {
      label: "XLM Distributed",
      value: xlmDistributed,
    },
    {
      label: "Finality",
      value: "~5s",
    },
  ];

  const COLORS = dark ? DARK : LIGHT;

  return (
    <div className="grid grid-cols-2 gap-3 my-8">
      {rows.map((s, i) => (
        <div
          key={s.label}
          data-reveal
          data-delay={String(i + 1)}
          className="rounded-xl px-4 py-3"
          style={{
            background: COLORS[i].bg,
            border: `1px solid ${COLORS[i].color}33`,
          }}
        >
          <p className="text-2xl font-bold" style={{ color: COLORS[i].color }}>
            {s.value}
          </p>
          <p
            className="text-xs mt-0.5"
            style={{ color: COLORS[i].color, opacity: 0.75 }}
          >
            {s.label}
          </p>
        </div>
      ))}
    </div>
  );
}
