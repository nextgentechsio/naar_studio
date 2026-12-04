import { cx } from "@/app/components/ui/primitives";

// --------------------------------------------------
// PROVIDER LOGOS (the sidebar's Create links), so each
// platform is recognisable at a glance. Drawn in the
// row's own text colour (no tile), so the whole row reads
// as one: Replicate and ElevenLabs marks from Simple Icons
// (CC0), Higgsfield's squiggle cut from its app icon
// (public/brand/providers/higgsfield-mark.png, a mask).
// Decorative: the platform's name is always next to it.
// --------------------------------------------------

export type ProviderLogoName = "replicate" | "higgsfield" | "elevenlabs";

const MARKS: Record<Exclude<ProviderLogoName, "higgsfield">, string> = {
  replicate: "M24 10.262v2.712h-9.518V24h-3.034V10.262zm0-5.131v2.717H8.755V24H5.722V5.131zM24 0v2.717H3.034V24H0V0z",
  elevenlabs: "M4.6035 0v24h4.9317V0zm9.8613 0v24h4.9317V0z",
};

const HIGGSFIELD_MASK = "url(/brand/providers/higgsfield-mark.png) center / contain no-repeat";

export default function ProviderLogo({
  name,
  size = 16,
  className,
}: {
  name: ProviderLogoName;
  size?: number;
  className?: string;
}) {
  if (name === "higgsfield") {
    return (
      <span
        aria-hidden
        className={cx("inline-block shrink-0 bg-current", className)}
        style={{ width: size, height: size, mask: HIGGSFIELD_MASK, WebkitMask: HIGGSFIELD_MASK }}
      />
    );
  }

  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      width={size * 0.8}
      height={size * 0.8}
      fill="currentColor"
      className={cx("shrink-0", className)}
    >
      <path d={MARKS[name]} />
    </svg>
  );
}
