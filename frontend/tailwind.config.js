import { heroui } from "@heroui/react";

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
    // Include ALL @heroui packages so component-specific classes (modal, tabs,
    // dropdown, etc.) are picked up by Tailwind's JIT — not just @heroui/theme.
    "./node_modules/@heroui/**/dist/**/*.{js,ts,jsx,tsx,mjs}",
  ],
  darkMode: "class",
  // `hoverOnlyWhenSupported` compiles every `hover:*` utility under
  // `@media (hover: hover) and (pointer: fine) { … }`. On touch
  // devices (iOS Safari, Android Chrome in mobile mode), the `:hover`
  // pseudo-class sticks AFTER a tap until the user taps somewhere
  // else — so a card stays "lit up" the entire time the finger is
  // scrolling the page. With this flag the hover styles simply do
  // not apply on `hover: none` devices, eliminating the stuck-hover
  // class of bugs without per-component refactors.
  future: {
    hoverOnlyWhenSupported: true,
  },
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "'Inter Variable'",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "sans-serif",
        ],
        mono: [
          "'JetBrains Mono Variable'",
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Consolas",
          "monospace",
        ],
      },
      backgroundImage: {
        // Gradients track the user-chosen accent via --accent-* CSS vars
        // injected by ThemeContext. The hex fallback keeps the original
        // violet look until the user picks something else (or in
        // contexts where the vars aren't applied yet, e.g. SSR).
        "gradient-primary":
          "linear-gradient(135deg, var(--accent-500, #8B5CF6) 0%, var(--accent-700, #6D28D9) 50%, #06B6D4 100%)",
        "gradient-primary-vivid":
          "linear-gradient(135deg, var(--accent-300, #A855F7) 0%, var(--accent-500, #6366F1) 100%)",
        "gradient-text":
          "linear-gradient(135deg, #FFFFFF 0%, var(--accent-300, #C4B5FD) 60%, #67E8F9 100%)",
      },
      boxShadow: {
        glow:
          "0 0 0 1px color-mix(in srgb, var(--accent-500, #8B5CF6) 40%, transparent), 0 8px 32px -4px color-mix(in srgb, var(--accent-500, #8B5CF6) 50%, transparent)",
        "glow-sm":
          "0 0 24px -4px color-mix(in srgb, var(--accent-500, #8B5CF6) 40%, transparent)",
        "glow-cyan": "0 0 0 1px rgba(6,182,212,0.4), 0 8px 32px -4px rgba(6,182,212,0.5)",
        inner: "inset 0 1px 0 0 rgba(255,255,255,0.06)",
      },
      animation: {
        "fade-in": "fadeIn 400ms ease-out",
        "slide-up": "slideUp 500ms cubic-bezier(0.22, 1, 0.36, 1)",
        aurora: "aurora 18s ease-in-out infinite",
        "pulse-glow": "pulseGlow 3s ease-in-out infinite",
        "scan-line": "scanLine 2s linear infinite",
      },
      keyframes: {
        fadeIn: { "0%": { opacity: 0 }, "100%": { opacity: 1 } },
        slideUp: {
          "0%": { opacity: 0, transform: "translateY(16px)" },
          "100%": { opacity: 1, transform: "translateY(0)" },
        },
        aurora: {
          "0%, 100%": { transform: "translate(0, 0) scale(1)" },
          "33%": { transform: "translate(30px, -50px) scale(1.1)" },
          "66%": { transform: "translate(-20px, 20px) scale(0.95)" },
        },
        pulseGlow: {
          "0%, 100%": { opacity: 0.5 },
          "50%": { opacity: 0.85 },
        },
        scanLine: {
          "0%": { transform: "translateY(-100%)" },
          "100%": { transform: "translateY(100%)" },
        },
      },
    },
  },
  plugins: [
    heroui({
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
    }),
  ],
};
