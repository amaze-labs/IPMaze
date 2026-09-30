/** Mirror of `SITE_EMOJI_MAX` in `backend/models.py` (code points). */
export const SITE_EMOJI_MAX = 16;

/** The curated grid in the site form: places, landscapes, gear, a few flags.
 *  Any other emoji can still be pasted in the free field. */
export const SITE_EMOJIS = [
  "🏠", "🏡", "🏢", "🏬", "🏭", "🏫", "🏥", "🏦", "🏨", "🏰",
  "🏗️", "🏘️", "🏔️", "⛰️", "🌲", "🌊", "🏝️", "🌋", "🏞️", "☁️",
  "🖥️", "💾", "🗄️", "📡", "🛰️", "🔌", "⚡", "🧪", "🔬", "🛠️",
  "🚀", "🧰", "🎮", "📦", "🔒", "🌐", "🇮🇹", "🇨🇭", "🇪🇺", "🏁",
] as const;

type GraphemeSegmenter = { segment(input: string): Iterable<unknown> };
type SegmenterCtor = new (locale?: string, options?: { granularity: "grapheme" }) => GraphemeSegmenter;

const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
const segmenter = Segmenter ? new Segmenter(undefined, { granularity: "grapheme" }) : null;

// An emoji grapheme carries a pictograph, a regional indicator (flags) or
// the keycap mark. Plain letters, digits and punctuation carry none.
const EMOJI_MARK = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

/** True when `value` (trimmed) is exactly ONE emoji grapheme. A first pass
 *  for the form; the API re-validates and is the one that decides. */
export function isSingleEmoji(value: string): boolean {
  const v = value.trim();
  if (!v || [...v].length > SITE_EMOJI_MAX || !EMOJI_MARK.test(v)) return false;
  return !segmenter || Array.from(segmenter.segment(v)).length === 1;
}

/** A site's name as the lists print it: its emoji first, when it has one. */
export function siteLabel(site: { name: string; icon_emoji?: string | null }): string {
  return site.icon_emoji ? `${site.icon_emoji} ${site.name}` : site.name;
}
