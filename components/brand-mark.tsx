/** Generic Tread mark. Inline SVG so the logo stays readable in review and needs no image host. */
export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
      <rect width="32" height="32" rx="8" fill="#0f172a" />
      <path d="M8 10h16v3.2h-6.2V24h-3.6V13.2H8V10z" fill="#f8fafc" />
    </svg>
  );
}
