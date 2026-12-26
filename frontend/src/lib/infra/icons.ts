/**
 * Device icons of the logical view (#301), as Excalidraw image files: a
 * router (a disc with four arrows), a switch (a box with arrows both ways)
 * and an access point (a disc with Wi-Fi arcs), in the blue of the classic
 * network-diagram symbols; and the radio of a router with an integrated
 * access point (#630), a small orange disc that sits on the router's. InfraCanvas adds them to the scene's files next
 * to the logo, so every export carries them.
 */

import { COL } from "@/lib/infra/draw";

export const ICON = { router: "ipmaze-icon-router", switch: "ipmaze-icon-switch", ap: "ipmaze-icon-ap", radio: "ipmaze-icon-radio" } as const;
export type IconKind = keyof typeof ICON;

const FILL = "#2f6db5", EDGE = "#1e3a6e";

const BODY: Record<IconKind, string> = {
  router: `<circle cx="32" cy="32" r="29" fill="${FILL}" stroke="${EDGE}" stroke-width="2"/>
    <g fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="M15 15l11 11M26 18v8h-8"/><path d="M49 49L38 38M38 46v-8h8"/>
    <path d="M38 26l11-11M41 15h8v8"/><path d="M26 38L15 49M15 41v8h8"/></g>`,
  switch: `<rect x="3" y="13" width="58" height="38" rx="6" fill="${FILL}" stroke="${EDGE}" stroke-width="2"/>
    <g fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round">
    <path d="M14 23h32M40 18l6 5-6 5"/><path d="M50 32H18M24 27l-6 5 6 5"/><path d="M14 41h32M40 36l6 5-6 5"/></g>`,
  ap: `<circle cx="32" cy="32" r="29" fill="${FILL}" stroke="${EDGE}" stroke-width="2"/>
    <g fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round">
    <path d="M15 29a24 24 0 0 1 34 0"/><path d="M21 36a15 15 0 0 1 22 0"/></g><circle cx="32" cy="44" r="4" fill="#fff"/>`,
  radio: `<circle cx="32" cy="32" r="29" fill="${COL.appl}" stroke="#fff" stroke-width="6"/>
    <g fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round">
    <path d="M16 28a23 23 0 0 1 32 0"/><path d="M23 37a13 13 0 0 1 18 0"/></g><circle cx="32" cy="46" r="4" fill="#fff"/>`,
};

/** The icons as SVG sources, keyed by file id. */
export function iconSvgs(): Record<string, string> {
  return Object.fromEntries(
    (Object.keys(ICON) as IconKind[]).map((k) => [ICON[k], `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${BODY[k]}</svg>`])
  );
}
