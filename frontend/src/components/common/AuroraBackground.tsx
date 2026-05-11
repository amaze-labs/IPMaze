/**
 * Decorative background. Only a very subtle, uniform dot grid — no aurora
 * orbs (they caused a visible "swimming" effect: since the orbs are
 * `position: fixed` and animate, they stayed put while the page scrolled,
 * and as cards passed in front of them the perceived background colour
 * shifted, which read as broken).
 *
 * The component is kept (and the name kept "AuroraBackground") so we can
 * bring the orbs back later with a single edit if we change our mind.
 */
export function AuroraBackground() {
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 grid-pattern opacity-50" />
  );
}
