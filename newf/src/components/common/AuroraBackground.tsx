/**
 * Decorative background: dot grid + 3 soft aurora orbs slowly drifting.
 * Fixed, zero-cost on interaction (pointer-events-none).
 */
export function AuroraBackground() {
  return (
    <>
      {/* Dot grid with radial mask */}
      <div
        className="pointer-events-none fixed inset-0 -z-10 grid-pattern opacity-60"
        style={{
          maskImage:
            "radial-gradient(ellipse 80% 70% at 50% 30%, black 30%, transparent 85%)",
          WebkitMaskImage:
            "radial-gradient(ellipse 80% 70% at 50% 30%, black 30%, transparent 85%)",
        }}
      />

      {/* Aurora orbs */}
      <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div
          className="aurora-orb animate-aurora"
          style={{
            top: "-20%",
            left: "5%",
            width: "65vw",
            height: "65vw",
            background:
              "radial-gradient(circle, rgba(139,92,246,0.5) 0%, rgba(139,92,246,0) 70%)",
          }}
        />
        <div
          className="aurora-orb animate-aurora"
          style={{
            bottom: "-25%",
            right: "0%",
            width: "60vw",
            height: "60vw",
            background:
              "radial-gradient(circle, rgba(6,182,212,0.35) 0%, rgba(6,182,212,0) 70%)",
            animationDelay: "-9s",
          }}
        />
        <div
          className="aurora-orb animate-aurora"
          style={{
            top: "30%",
            right: "25%",
            width: "45vw",
            height: "45vw",
            background:
              "radial-gradient(circle, rgba(236,72,153,0.22) 0%, rgba(236,72,153,0) 70%)",
            animationDelay: "-4s",
          }}
        />
      </div>
    </>
  );
}
