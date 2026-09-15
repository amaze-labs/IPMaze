// Asserts that the built CSS still routes colour through the two indirections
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

// `--accent-*` are full CSS colours consumed straight by our own gradients and
// glows; `--heroui-*` are raw HSL triplets HeroUI's utilities re-wrap.
const required = [
  [".bg-gradient-primary", "--accent-500"],
  [".bg-gradient-primary-vivid", "--accent-300"],
  [".bg-gradient-text", "--accent-300"],
  [".shadow-glow", "--accent-500"],
  [".shadow-glow-sm", "--accent-500"],
  [".bg-primary", "hsl(var(--heroui-primary)"],
  [".text-primary", "hsl(var(--heroui-primary)"],
  [".text-primary-foreground", "var(--heroui-primary-foreground)"],
];

const failures = [];
for (const [selector, needle] of required) {
  const rule = new RegExp(`\\${selector}\\{[^}]*\\}`).exec(css);
  if (!rule) failures.push(`${selector} is not in the built CSS at all`);
  else if (!rule[0].includes(needle))
    failures.push(`${selector} no longer reads ${needle}: ${rule[0]}`);
}

if (failures.length) {
  console.error("accent wiring broken:\n  " + failures.join("\n  "));
  process.exit(1);
}
console.log(`accent wiring ok (${required.length} rules checked)`);
