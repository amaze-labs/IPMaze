import { PORT_SPEEDS, type PortMedia, type PortSpeed } from "@/api/schemas";
import i18n from "@/i18n";

type Media = PortMedia | null | undefined;
type Speed = PortSpeed | null | undefined;

/** The port types that take the same plug (#726): an SFP28 cage takes an SFP+
 *  module, an RJ45 socket doesn't. A cellular modem is in none. */
const FAMILIES: readonly (readonly PortMedia[])[] = [["RJ45"], ["SFP", "SFP+", "SFP28"], ["QSFP", "QSFP28"], ["USB"]];

export type MediaFit = "fits" | "unknown" | "other";

/** Whether a cable goes from one port type to another as it is. The ONE rule
 *  of every connect dialog, and only an advice: the API refuses no pair, a
 *  transceiver, an adapter or a breakout cable joins the others. A type not
 *  recorded goes with anything; `unknown` is the far one's. */
export function mediaFit(own: Media, far: Media): MediaFit {
  if (!far) return "unknown";
  if (!own) return "fits";
  return FAMILIES.some((f) => f.includes(own) && f.includes(far)) ? "fits" : "other";
}

/** "SFP+ · 10G", with what is recorded; "" when neither is. */
export const typeAndSpeed = (media: Media, speed: Speed) => [media, speed].filter(Boolean).join(" · ");

/** "2 × SFP+" for the ports of a bond, each one's type when they differ, ""
 *  while one is not recorded. */
export function memberTypes(ends: readonly { media?: Media; speed?: Speed }[]): string {
  if (ends.length === 1) return typeAndSpeed(ends[0].media, ends[0].speed);
  if (ends.some((e) => !e.media)) return "";
  const media = ends.map((e) => e.media as string);
  return media.every((m) => m === media[0]) ? `${media.length}\u00a0×\u00a0${media[0]}` : media.join(" + ");
}

/** What to expect from two ends that aren't cabled yet: the lower speed, null
 *  while one is not recorded. Once they are, the read models' `link_speed`. */
export function lowerSpeed(a: Speed, b: Speed): PortSpeed | null {
  if (!a || !b) return null;
  return PORT_SPEEDS.indexOf(a) <= PORT_SPEEDS.indexOf(b) ? a : b;
}

/** What a cable is called on its wire: "max 10G" when an end holds it back,
 *  the speed alone when both agree, null while one is not recorded. */
export function wireSpeed(speed: Speed, own: Speed, far: Speed): string | null {
  if (!speed) return null;
  return own === far ? speed : i18n.t("common:linkSpeed.max", { speed });
}
