import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";

type ThemeMode = "dark" | "light";
/** What the user picked: a fixed theme, or whatever the OS says. */
export type ThemePreference = ThemeMode | "system";
export interface AccentColor {
  name: string;
  hex: string;
}

interface ThemeContextValue {
  /** The theme actually drawn — "system" already resolved. */
  theme: ThemeMode;
  isDark: boolean;
  preference: ThemePreference;
  setPreference: (pref: ThemePreference) => void;
  accent: AccentColor;
  setAccent: (accent: AccentColor) => void;
}

const DEFAULT_ACCENT: AccentColor = { name: "Violet", hex: "#8B5CF6" };

export const ACCENT_PRESETS: AccentColor[] = [
  { name: "Violet", hex: "#8B5CF6" },
  { name: "Indigo", hex: "#6366F1" },
  { name: "Blue", hex: "#3B82F6" },
  { name: "Cyan", hex: "#06B6D4" },
  { name: "Teal", hex: "#14B8A6" },
  { name: "Green", hex: "#10B981" },
  { name: "Amber", hex: "#F59E0B" },
  { name: "Pink", hex: "#EC4899" },
  { name: "Rose", hex: "#F43F5E" },
];

const THEME_KEY = "ipmaze.theme";
const ACCENT_KEY = "ipmaze.accent";

// Lightness + saturation profiles taken from the original violet palette.
// The hue rotates with the user's pick; the "feel" (chroma curve) stays the
// same so every preset reads as a proper UI palette and not as a single
// flat tint.
const L_PROFILE = [97, 92, 82, 72, 62, 52, 45, 38, 30, 22];
const S_PROFILE = [80, 80, 75, 72, 70, 70, 72, 75, 80, 85];
// Dark mode keeps that curve up to 500 — our own accents are dark-first
// (`text-primary-300` and friends have to read as BRIGHT on a dark
// surface) — but mirrors the 600-900 end, the way HeroUI 2's dark theme
// did. Text written as `text-primary-600` is meant as "the readable
// accent": at the light-mode value (L 45%) that is 2.1:1 on the app's dark
// surface — a label that reads as disabled. Mirrored (L 72%) the same
// label measures 6.0:1 (#126).
const L_PROFILE_DARK = [97, 92, 82, 72, 62, 52, 72, 82, 92, 97];
const SCALE_KEYS = [
  "50",
  "100",
  "200",
  "300",
  "400",
  "500",
  "600",
  "700",
  "800",
  "900",
] as const;
function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const m = hex.replace("#", "").match(/^([0-9a-f]{6})$/i);
  if (!m) return { h: 262, s: 83, l: 58 }; // violet fallback
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h *= 60;
  }
  return { h, s: s * 100, l: l * 100 };
}

/** WCAG relative luminance of an HSL triplet, 0 (black) → 1 (white). */
function luminance(h: number, s: number, l: number): number {
  const sat = s / 100;
  const lig = l / 100;
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = lig - c / 2;
  const [r, g, b] = (
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x]
  ).map((v) => {
    const srgb = v + m;
    return srgb <= 0.03928
      ? srgb / 12.92
      : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Label colour for solid accent surfaces. HeroUI defaults to white, which
 * is right for violet (6.8:1) and wrong for a light accent — white on the
 * green preset measures 1.8:1. Pick whichever of white / near-black wins
 * against the accent itself.
 */
function accentForeground(h: number, s: number, l: number): string {
  const bg = luminance(h, s, l);
  const onWhite = 1.05 / (bg + 0.05);
  const onBlack = (bg + 0.05) / (luminance(0, 0, 8) + 0.05);
  return onWhite >= onBlack ? "hsl(0 0% 100%)" : "hsl(0 0% 8%)";
}

/**
 * `--link-color` (`text-link`, globals.css): the accent as TEXT on the theme's
 * ground (#168). Dark reads the bright 300 step. Light starts at the 600
 * step — 8:1 for violet, but only 2-3:1 for the green, teal, cyan and amber
 * presets — and darkens it until it clears 4.5:1 on the near-white ground
 * (4.8 against pure white leaves that margin).
 */
function linkColor(h: number, mode: ThemeMode): string {
  if (mode === "dark") return "var(--primary-300)";
  const s = S_PROFILE[6];
  let l = L_PROFILE[6];
  while (l > 15 && 1.05 / (luminance(h, s, l) + 0.05) < 4.8) l -= 1;
  return `hsl(${h.toFixed(2)} ${s}% ${l}%)`;
}

function applyAccent(accent: AccentColor, mode: ThemeMode): void {
  const { h } = hexToHsl(accent.hex);
  const hue = h.toFixed(2);
  const root = document.documentElement;
  const lightness = mode === "dark" ? L_PROFILE_DARK : L_PROFILE;
  SCALE_KEYS.forEach((k, i) => {
    // `--primary-*` backs the `*-primary-<n>` utilities (see globals.css)
    // and follows the theme's end of the curve.
    root.style.setProperty(
      `--primary-${k}`,
      `hsl(${hue} ${S_PROFILE[i]}% ${lightness[i]}%)`
    );
    // `--accent-*` is consumed directly by our gradients and glows. It
    // deliberately stays on the unmirrored curve: `gradient-primary` runs
    // accent-500 → accent-700 and would wash out in dark mode if 700
    // followed the mirrored end.
    root.style.setProperty(
      `--accent-${k}`,
      `hsl(${hue} ${S_PROFILE[i]}% ${L_PROFILE[i]}%)`
    );
  });
  // HeroUI 3's single accent token — solid buttons, focus rings, the
  // selected tab, `bg-primary` — stays on the unmirrored 500 in BOTH
  // themes: solid accent is the same colour everywhere, only the scale
  // around it moves. Its `-hover` / `-soft` variants are derived from it
  // in HeroUI's own CSS with color-mix().
  root.style.setProperty(
    "--accent",
    `hsl(${hue} ${S_PROFILE[5]}% ${L_PROFILE[5]}%)`
  );
  root.style.setProperty(
    "--accent-foreground",
    accentForeground(h, S_PROFILE[5], L_PROFILE[5])
  );
  root.style.setProperty("--link-color", linkColor(h, mode));
}

const DARK_QUERY = "(prefers-color-scheme: dark)";

function systemTheme(): ThemeMode {
  if (typeof window === "undefined" || !window.matchMedia) return "dark";
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

// A browser with no stored pick follows the device (#324). public/theme-init.js
// applies the same rule before the first paint (#326) — keep the two in step. An explicit
// "light" / "dark" is kept; a browser that ever opened IPMaze holds one
// already, since the effect below writes the preference on the first load.
function readInitialPreference(): ThemePreference {
  if (typeof window === "undefined") return "system";
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

function readInitialAccent(): AccentColor {
  if (typeof window === "undefined") return DEFAULT_ACCENT;
  try {
    const raw = window.localStorage.getItem(ACCENT_KEY);
    if (!raw) return DEFAULT_ACCENT;
    const parsed = JSON.parse(raw);
    if (
      typeof parsed?.name === "string" &&
      /^#[0-9a-f]{6}$/i.test(parsed?.hex)
    ) {
      return parsed as AccentColor;
    }
  } catch {
    /* fall through to default */
  }
  return DEFAULT_ACCENT;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] =
    useState<ThemePreference>(readInitialPreference);
  const [systemMode, setSystemMode] = useState<ThemeMode>(systemTheme);
  const theme: ThemeMode = preference === "system" ? systemMode : preference;
  // Apply the saved accent BEFORE the first paint. If we wait for the
  // `useEffect` below to fire, the first frame renders with the
  // theme's compiled-in violet, and the user-picked accent only takes
  // effect ~1 frame later — visible as a violet flash on every reload.
  // The initializer runs synchronously during the initial render, so
  // writing the CSS vars here lands them on `document.documentElement`
  // before React commits the DOM.
  const [accent, setAccentState] = useState<AccentColor>(() => {
    const initial = readInitialAccent();
    if (typeof document !== "undefined") {
      // `theme` above is initialised from the same synchronous read, so
      // the very first paint already gets the right end of the scale.
      applyAccent(initial, theme);
    }
    return initial;
  });

  // Follow the OS while "system" is picked; the listener is cheap enough to
  // keep for the app's lifetime, and it keeps `systemMode` current for the
  // moment the user switches to "system".
  useEffect(() => {
    if (!window.matchMedia) return;
    const mql = window.matchMedia(DARK_QUERY);
    const onChange = () => setSystemMode(mql.matches ? "dark" : "light");
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    // The installed app's status bar takes the theme colour (#485): it is
    // the page background of the theme now in use, read back from the CSS
    // so the two never drift. public/theme-init.js sets it before the first
    // paint.
    const background = getComputedStyle(root).getPropertyValue("--background").trim();
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && background) meta.setAttribute("content", background);
  }, [theme]);

  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_KEY, preference);
    } catch {
      /* private mode: the pick lasts for this tab */
    }
  }, [preference]);

  // Re-runs on a theme flip too: the 600-900 end of the scale differs
  // between light and dark, so the CSS vars have to be rewritten.
  useEffect(() => {
    applyAccent(accent, theme);
  }, [accent, theme]);

  useEffect(() => {
    window.localStorage.setItem(ACCENT_KEY, JSON.stringify(accent));
  }, [accent]);

  const setPreference = (pref: ThemePreference) => setPreferenceState(pref);
  const setAccent = (a: AccentColor) => setAccentState(a);

  return (
    <ThemeContext.Provider
      value={{
        theme,
        isDark: theme === "dark",
        preference,
        setPreference,
        accent,
        setAccent,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within ThemeProvider");
  return ctx;
}
