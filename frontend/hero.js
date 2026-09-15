import { heroui } from "@heroui/react";

// HeroUI's Tailwind plugin. Tailwind 4 has no implicit `tailwind.config.js`,
// so the plugin is loaded from CSS with `@plugin "../../hero.js"` in
// `src/styles/globals.css` — this file only carries its options.
//
// These palettes are the STATIC fallback: ThemeContext overwrites the
// `--heroui-primary-*` variables at runtime with the user's accent, so the
// violet below is what the app looks like before a choice is made.
export default heroui({
  defaultTheme: "dark",
  layout: {
    // 8px / 16px / 24px — matches Tailwind rounded-md / rounded-2xl / rounded-3xl
    radius: { small: "0.5rem", medium: "1rem", large: "1.5rem" },
  },
  themes: {
    dark: {
      colors: {
        background: "#000000",
        foreground: "#FAFAFA",
        primary: {
          DEFAULT: "#8B5CF6",
          foreground: "#FFFFFF",
          50: "#F3EEFF",
          100: "#E5D9FF",
          200: "#CAB3FF",
          300: "#AE8DFF",
          400: "#9268FF",
          500: "#8B5CF6",
          600: "#7C3AED",
          700: "#6D28D9",
          800: "#5B21B6",
          900: "#4C1D95",
        },
        secondary: { DEFAULT: "#06B6D4", foreground: "#FFFFFF" },
        success: { DEFAULT: "#10B981", foreground: "#FFFFFF" },
        warning: { DEFAULT: "#F59E0B", foreground: "#000000" },
        danger: { DEFAULT: "#F43F5E", foreground: "#FFFFFF" },
        focus: "#8B5CF6",
        content1: "#0A0A0F",
        content2: "#111118",
        content3: "#1A1A24",
        default: {
          DEFAULT: "#1A1A24",
          foreground: "#9CA3AF",
          50: "#0A0A0F",
          100: "#111118",
          200: "#1A1A24",
          300: "#2A2A38",
          400: "#9CA3AF",
          500: "#D1D5DB",
          600: "#E5E7EB",
          700: "#F3F4F6",
          800: "#F9FAFB",
          900: "#FFFFFF",
        },
      },
    },
    light: {
      colors: {
        background: "#FAFAFC",
        foreground: "#0A0A0F",
        primary: {
          DEFAULT: "#7C3AED",
          foreground: "#FFFFFF",
          50: "#F3EEFF",
          100: "#E5D9FF",
          200: "#CAB3FF",
          300: "#AE8DFF",
          400: "#9268FF",
          500: "#8B5CF6",
          600: "#7C3AED",
          700: "#6D28D9",
          800: "#5B21B6",
          900: "#4C1D95",
        },
        secondary: { DEFAULT: "#0891B2", foreground: "#FFFFFF" },
        success: { DEFAULT: "#059669", foreground: "#FFFFFF" },
        warning: { DEFAULT: "#D97706", foreground: "#FFFFFF" },
        danger: { DEFAULT: "#DC2626", foreground: "#FFFFFF" },
        focus: "#7C3AED",
        content1: "#FFFFFF",
        content2: "#F4F4F8",
        content3: "#E5E7EB",
        default: {
          DEFAULT: "#E5E7EB",
          foreground: "#374151",
          50: "#F9FAFB",
          100: "#F3F4F6",
          200: "#E5E7EB",
          300: "#D1D5DB",
          400: "#9CA3AF",
          500: "#6B7280",
          600: "#4B5563",
          700: "#374151",
          800: "#1F2937",
          900: "#111827",
        },
      },
    },
  },
});
