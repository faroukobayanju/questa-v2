"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, Download, QrCode } from "lucide-react";

export interface QrCodeCardProps {
  url: string;
  size?: number;
  title?: string;
  subtitle?: string;
  filename?: string;
  dark?: boolean;
  showActions?: boolean;
  className?: string;
}

export default function QrCodeCard({
  url,
  size = 240,
  title,
  subtitle,
  filename = "questa-qr.png",
  dark = true,
  showActions = true,
  className = "",
}: QrCodeCardProps) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;

    QRCode.toDataURL(url, {
      width: Math.max(size * 2, 480),
      margin: 2,
      errorCorrectionLevel: "M",
      color: {
        dark: "#180E02",
        light: "#FFFDF9",
      },
    })
      .then((generated) => {
        if (!cancelled) {
          setDataUrl(generated);
          setError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError("Could not generate QR code.");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [url, size]);

  const activeDataUrl = url ? dataUrl : null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleDownload = () => {
    if (!activeDataUrl) return;
    const link = document.createElement("a");
    link.href = activeDataUrl;
    link.download = filename.endsWith(".png") ? filename : `${filename}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const bg = dark ? "#161210" : "#FFFFFF";
  const border = dark ? "#2A2018" : "#DDD6C5";
  const text = dark ? "#F5F0E8" : "#180E02";
  const muted = dark ? "#B8A990" : "#8C6A3A";
  const btnBg = dark ? "#1C1510" : "#EDE8DF";

  return (
    <div
      className={`rounded-2xl p-5 flex flex-col items-center gap-4 ${className}`}
      style={{ background: bg, border: `1px solid ${border}` }}
    >
      {(title || subtitle) && (
        <div className="text-center">
          {title && (
            <p className="text-sm font-semibold" style={{ color: text }}>
              {title}
            </p>
          )}
          {subtitle && (
            <p className="text-xs mt-0.5" style={{ color: muted }}>
              {subtitle}
            </p>
          )}
        </div>
      )}

      {/* Crisp high-contrast QR container */}
      <div
        className="rounded-2xl p-3.5 shadow-lg flex items-center justify-center"
        style={{
          background: "#FFFDF9",
          border: "2px solid #B9752B44",
          width: size + 28,
          height: size + 28,
          maxWidth: "100%",
        }}
      >
        {error ? (
          <div className="flex flex-col items-center gap-2 text-center px-4">
            <QrCode size={28} style={{ color: "#8C6A3A" }} />
            <p className="text-xs" style={{ color: "#8C6A3A" }}>
              {error}
            </p>
          </div>
        ) : activeDataUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activeDataUrl}
            alt={`QR code for ${url}`}
            width={size}
            height={size}
            className="w-full h-full object-contain rounded-lg"
          />
        ) : (
          <div
            className="w-full h-full rounded-lg animate-pulse"
            style={{ background: "#EDE8DF" }}
          />
        )}
      </div>

      {showActions && (
        <div className="flex items-center gap-2 w-full">
          <button
            type="button"
            onClick={handleCopy}
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80 cursor-pointer"
            style={{
              background: copied ? "#ADC6A328" : btnBg,
              border: `1px solid ${copied ? "#ADC6A366" : border}`,
              color: copied ? "#7DB573" : text,
            }}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? "Link Copied" : "Copy Link"}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={!dataUrl}
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
            style={{
              background: "#B9752B",
              color: "#FFF8F0",
            }}
          >
            <Download size={13} />
            Download PNG
          </button>
        </div>
      )}
    </div>
  );
}
