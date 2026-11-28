import type { Metadata } from "next";
import { Providers } from "@/components/Providers";
import Reveal from "@/components/Reveal";
import "./globals.css";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: "Questa: AI-Verified Quests on Stellar",
  description:
    "AI-verified social quests, hackathons, contests, and IRL check-ins with fee-sponsored Privy Stellar wallets and XLM payouts on Soroban.",
  applicationName: "Questa",
  // Single logo file served from public/questa-logo.png drives the tab favicon,
  // the link-share preview (Open Graph), and the X/Twitter card.
  icons: {
    icon: "/questa-logo.png",
    shortcut: "/questa-logo.png",
    apple: "/questa-logo.png",
  },
  openGraph: {
    type: "website",
    siteName: "Questa",
    title: "Questa: AI-Verified Quests on Stellar",
    description:
      "AI-verified social quests, hackathons, contests, and IRL check-ins with fee-sponsored Privy Stellar wallets and XLM payouts on Soroban.",
    url: APP_URL,
    images: [{ url: "/questa-logo.png", width: 1254, height: 1254, alt: "Questa" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Questa: AI-Verified Quests on Stellar",
    description:
      "AI-verified social quests, hackathons, contests, and IRL check-ins with fee-sponsored Privy Stellar wallets and XLM payouts on Soroban.",
    images: ["/questa-logo.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700&display=swap"
        />
      </head>
      <body className="min-h-full flex flex-col">
        <Providers>{children}</Providers>
        <Reveal />
      </body>
    </html>
  );
}
