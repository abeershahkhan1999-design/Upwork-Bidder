// Brand lockup: the Qualix mark + "Qualix Scout". To use the real logo,
// drop it in public/ as qualix-logo.svg (or .png) and set LOGO_SRC below.
const LOGO_SRC: string | null = null;

export function Logo({ size = 34 }: { size?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
      {LOGO_SRC ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={LOGO_SRC} alt="Qualix" width={size} height={size} style={{ borderRadius: 10, display: "block" }} />
      ) : (
        <span className="logo-mark" style={{ width: size, height: size }} aria-hidden>
          Q
        </span>
      )}
      <span style={{ fontFamily: "var(--font-heading)", fontWeight: 700, fontSize: 17, letterSpacing: "-0.02em" }}>
        Qualix Scout
      </span>
    </span>
  );
}
