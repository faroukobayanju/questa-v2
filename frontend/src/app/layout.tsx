import type { Metadata } from "next";
import { Outfit } from "next/font/google";
import { Providers } from "@/components/Providers";
import Reveal from "@/components/Reveal";
import "./globals.css";

// Outfit is the closest publicly available match to TikTok Sans Medium —
// same geometric grotesque proportions, identical weight axis.
const outfit = Outfit({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
  variable: "--font-outfit",
  display: "swap",
});

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: "QUESTA v2 — AI-Powered Quests on Stellar",
  description:
    "AI-verified Social Quests, Hackathons, Contests, and IRL Check-Ins with gasless Privy Stellar wallets and instant XLM payouts on Soroban.",
  applicationName: "QUESTA",
  // Single logo file served from public/questa-logo.png drives the tab favicon,
  // the link-share preview (Open Graph), and the X/Twitter card.
  icons: {
    icon: "/questa-logo.png",
    shortcut: "/questa-logo.png",
    apple: "/questa-logo.png",
  },
  openGraph: {
    type: "website",
    siteName: "QUESTA",
    title: "QUESTA v2 — AI-Powered Quests on Stellar",
    description:
      "AI-verified Social Quests, Hackathons, Contests, and IRL Check-Ins with gasless Privy Stellar wallets and instant XLM payouts on Soroban.",
    url: APP_URL,
    images: [{ url: "/questa-logo.png", width: 1254, height: 1254, alt: "QUESTA" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "QUESTA v2 — AI-Powered Quests on Stellar",
    description:
      "AI-verified Social Quests, Hackathons, Contests, and IRL Check-Ins with gasless Privy Stellar wallets and instant XLM payouts on Soroban.",
    images: ["/questa-logo.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${outfit.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <Providers>{children}</Providers>
        <Reveal />
      </body>
    </html>
  );
}
