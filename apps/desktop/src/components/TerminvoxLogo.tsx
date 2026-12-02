import { useId } from "react";

export function TerminvoxLogo({
  width = 24,
  height = 14,
  tone = "brand",
}: {
  width?: number;
  height?: number;
  tone?: "brand" | "danger" | "warning";
}) {
  const gradId = useId();
  const chevronColor =
    tone === "danger" ? "var(--tvx-danger)" : tone === "warning" ? "var(--tvx-warning)" : "var(--tvx-text)";

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 28 16"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      {tone === "brand" && (
        <defs>
          <linearGradient id={gradId} x1="10" y1="8" x2="27" y2="8" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#10B981" />
            <stop offset="55%" stopColor="#2DD4BF" />
            <stop offset="100%" stopColor="#38BDF8" />
          </linearGradient>
        </defs>
      )}
      <path
        d="M1.8 4.2L6.6 8L1.8 11.8"
        stroke={chevronColor}
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9.6 11.2H12.2C14.1 11.2 15.1 3.4 17.3 3.4C19.5 3.4 20.6 12.6 22.8 12.6C24.2 12.6 24.9 8.2 26.6 8.2"
        stroke={tone === "brand" ? `url(#${gradId})` : chevronColor}
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
