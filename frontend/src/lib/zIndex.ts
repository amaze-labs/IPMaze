// Canonical z-index scale for IPMaze. Documentation-only: layers use
// Tailwind utility classes (`z-10`, `z-50`, `z-[60]`, …) directly, this
// file just pins the meaning of each step so future contributors stay
// inside the same ladder instead of inventing ad-hoc values.
//
//   -z-10  background ornament (e.g. AuroraBackground)
//    z-0   default flow
//    z-10  sticky sidebar (desktop aside)
//    z-20  in-page sticky headers (e.g. IP map table header)
//    z-50  mobile drawer
//   z-[60] command palette (hand-rolled, not a HeroUI overlay)
//   z-[70] toasts (reserved — no usage yet)
//   z-[100000] HeroUI 3 overlays — modal backdrop + dialog, popovers,
//          tooltips. Not ours to pick: HeroUI sets it from
//          `var(--z-index-overlay)`; listed so nothing lands between.
//   z-[100001] PWA update prompt — must sit above modals so the user
//          sees it even while a Settings / search palette is open
//
// Anything new that has to layer above existing content should pick the
// first step *above* the surface it covers, never a free integer.

export const Z_BACKGROUND = "-z-10";
export const Z_BASE = "z-0";
export const Z_STICKY_SIDEBAR = "z-10";
export const Z_STICKY_IN_PAGE = "z-20";
export const Z_MOBILE_DRAWER = "z-50";
export const Z_COMMAND_PALETTE = "z-[60]";
export const Z_OVERLAY = "z-[100000]";
export const Z_TOAST = "z-[70]";
export const Z_PWA_UPDATE_PROMPT = "z-[100001]";
