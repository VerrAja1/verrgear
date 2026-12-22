export type AlertPlatform = "sociabuzz" | "saweria";
export type AlertAnimation = "pop-zoom" | "slide-up";

export interface AlertCardConfig {
  backgroundUrl: string;
  badgeBgColor: string;
  badgeTextColor: string;
  donorColor: string;
  connectorText: string;
  messageColor: string;
  durationSec: number;
  animation: AlertAnimation;
}

export const DEFAULT_ALERT_CONFIG: AlertCardConfig = {
  backgroundUrl: "",
  badgeBgColor: "#facc15",
  badgeTextColor: "#0a0c18",
  donorColor: "#4ade80",
  connectorText: "dari",
  messageColor: "#ffffff",
  durationSec: 6,
  animation: "pop-zoom",
};

export interface CustomQueueTier {
  id: string;
  name: string;
  min_amount: number;
  priority_order: number;
  color: string;
}

export const DEFAULT_QUEUE_TIERS: CustomQueueTier[] = [
  { id: "tier-reguler", name: "Reguler", min_amount: 5000, priority_order: 1, color: "#38bdf8" },
  { id: "tier-vip", name: "VIP Fast-Track", min_amount: 15000, priority_order: 2, color: "#a855f7" },
  { id: "tier-sultan", name: "Sultan Carry", min_amount: 50000, priority_order: 3, color: "#facc15" },
];

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sanitizeColor(color: string, fallback: string): string {
  const trimmed = color.trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ? trimmed : fallback;
}

function sanitizeBgUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("data:image/")
  ) {
    return trimmed.replace(/"/g, "%22");
  }
  return "";
}

export function generateDonationAlertHtml(
  cfg: AlertCardConfig,
  platform: AlertPlatform,
): string {
  const badgeBg = sanitizeColor(cfg.badgeBgColor, "#facc15");
  const badgeText = sanitizeColor(cfg.badgeTextColor, "#0a0c18");
  const donorColor = sanitizeColor(cfg.donorColor, "#4ade80");
  const msgColor = sanitizeColor(cfg.messageColor, "#ffffff");
  const connector = escapeHtml(cfg.connectorText || "dari");
  const bgUrl = sanitizeBgUrl(cfg.backgroundUrl);
  const duration = Math.min(30, Math.max(2, Number(cfg.durationSec) || 6));

  const donorPlaceholder = platform === "sociabuzz" ? "{supporter}" : "{{donator}}";
  const amountPlaceholder = platform === "sociabuzz" ? "{amount}" : "{{amount}}";
  const messagePlaceholder = platform === "sociabuzz" ? "{message}" : "{{message}}";

  const keyframes =
    cfg.animation === "slide-up"
      ? `@keyframes vgEnter {
  0% { opacity: 0; transform: translateY(36px) scale(0.97); }
  70% { opacity: 1; transform: translateY(-4px) scale(1.01); }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}`
      : `@keyframes vgEnter {
  0% { opacity: 0; transform: scale(0.78); }
  65% { opacity: 1; transform: scale(1.04); }
  100% { opacity: 1; transform: scale(1); }
}`;

  const bgElement = bgUrl
    ? `  <img class="vg-bg" src="${bgUrl}" alt="" />`
    : `  <div class="vg-bg-fallback"></div>`;

  return `<!-- Custom Donation Alert (${platform === "sociabuzz" ? "SociaBuzz" : "Saweria"}) -->
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: transparent;
    font-family: 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }
  .vg-alert-card {
    position: relative;
    width: 100%;
    max-width: 600px;
    height: 260px;
    border-radius: 20px;
    overflow: hidden;
    background: #0a0c18;
    box-shadow: 0 20px 40px rgba(0, 0, 0, 0.6);
    animation: vgEnter 0.45s cubic-bezier(0.22, 1, 0.36, 1) forwards;
    --vg-duration: ${duration}s;
  }
  .vg-bg, .vg-bg-fallback {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .vg-bg-fallback {
    background: radial-gradient(circle at 50% 30%, #1e293b 0%, #0a0c18 100%);
  }
  .vg-gradient {
    position: absolute;
    inset: 0;
    background: linear-gradient(to top, rgba(10, 12, 24, 0.92) 0%, rgba(10, 12, 24, 0.4) 45%, transparent 100%);
  }
  .vg-content {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 20px 24px;
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
  }
  .vg-headline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px;
    font-size: 18px;
    line-height: 1.3;
  }
  .vg-badge {
    display: inline-flex;
    align-items: center;
    border-radius: 9999px;
    padding: 4px 16px;
    font-weight: 800;
    font-size: 15px;
    background: ${badgeBg};
    color: ${badgeText};
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  }
  .vg-connector {
    color: #ffffff;
    font-weight: 600;
  }
  .vg-donor {
    color: ${donorColor};
    font-weight: 800;
    text-shadow: 0 2px 10px rgba(0, 0, 0, 0.6);
  }
  .vg-message {
    color: ${msgColor};
    font-size: 16px;
    font-weight: 600;
    line-height: 1.4;
    max-width: 92%;
    word-break: break-word;
    text-shadow: 0 2px 8px rgba(0, 0, 0, 0.75);
  }
  ${keyframes}
</style>
<div class="vg-alert-card">
${bgElement}
  <div class="vg-gradient"></div>
  <div class="vg-content">
    <div class="vg-headline">
      <span class="vg-badge">${amountPlaceholder}</span>
      <span class="vg-connector">${connector}</span>
      <span class="vg-donor">${donorPlaceholder}</span>
    </div>
    <div class="vg-message">${messagePlaceholder}</div>
  </div>
</div>`;
}
