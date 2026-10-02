// Asserts that the built CSS still routes colour through the indirections
// ThemeContext writes at runtime. Both are easy to break silently — a Tailwind
// upgrade that inlines theme colours, or an edit to the `@theme` / `@utility`
// blocks in globals.css — and nothing else in the build would fail. Run after
// `vite build`; see #131.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = "dist/assets";
const css = readdirSync(dir)
  .filter((f) => f.endsWith(".css"))
  .map((f) => readFileSync(join(dir, f), "utf8"))
  .join("\n");

// `--accent-*` feed our own gradients and glows; `--accent` and
// `--accent-foreground` are HeroUI 3's accent, which our `primary` utilities
// alias; `--primary-*` is the numbered scale behind the `*-primary-<n>` utilities;
// `--link-color` is the accent as text, written by ThemeContext too.
const required = [
  [".bg-gradient-primary", "--accent-500"],
  [".bg-gradient-primary-vivid", "--accent-300"],
  [".bg-gradient-text", "--accent-300"],
  [".shadow-glow", "--accent-500"],
  [".shadow-glow-sm", "--accent-500"],
  [".bg-primary", "var(--accent)"],
  [".text-primary", "var(--accent)"],
  [".text-primary-foreground", "var(--accent-foreground)"],
  [".text-link", "var(--link-color)"],
  [".button--primary", "var(--accent)"],
];

// The minifier merges rules with identical bodies into one selector list
// (`.bg-primary,.bg-primary\/10{…}`), so match on the list, not the text.
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1].split(","),
  text: m[0],
}));

const failures = [];
for (const [selector, needle] of required) {
  const matching = rules.filter((r) => r.selectors.includes(selector));
  if (!matching.length) failures.push(`${selector} is not in the built CSS at all`);
  else if (!matching.some((r) => r.text.includes(needle)))
    failures.push(`${selector} no longer reads ${needle}: ${matching[0].text}`);
}

if (failures.length) {
  console.error("accent wiring broken:\n  " + failures.join("\n  "));
  process.exit(1);
}
console.log(`accent wiring ok (${required.length} rules checked)`);
