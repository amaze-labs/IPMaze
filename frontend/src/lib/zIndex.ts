// Canonical z-index scale for IPMaze. Documentation-only: layers use
// Tailwind utility classes (`z-10`, `z-50`, `z-[60]`, …) directly, this
// file just pins the meaning of each step so future contributors stay
// inside the same ladder instead of inventing ad-hoc values.
//
//   -z-10  background ornament (e.g. AuroraBackground)
//    z-0   default flow
//    z-10  sticky sidebar (desktop aside)
//    z-20  in-page sticky headers (e.g. IP map table header)
//    z-50  modal backdrop / mobile drawer
//   z-[60] modal content / command palette
//   z-[70] toasts (reserved — no usage yet)
//   z-[80] PWA update prompt — must sit above modals so the user
//          sees it even while a Settings / search palette is open
//
// Anything new that has to layer above existing content should pick the
// first step *above* the surface it covers, never a free integer.

export const Z_BACKGROUND = "-z-10";
export const Z_BASE = "z-0";
export const Z_STICKY_SIDEBAR = "z-10";
export const Z_STICKY_IN_PAGE = "z-20";
export const Z_MODAL_BACKDROP = "z-50";
export const Z_MODAL_CONTENT = "z-[60]";
export const Z_TOAST = "z-[70]";
export const Z_PWA_UPDATE_PROMPT = "z-[80]";
