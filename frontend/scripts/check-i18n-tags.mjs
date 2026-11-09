#!/usr/bin/env node
// Fails when a translation names a <Trans> component after a void HTML
// element (#366). `<Trans>` parses the string with html-parse-stringify,
// which closes a void tag at once: `<link>Sign in</link>` renders an empty
// <a> with "Sign in" after it, outside the link — nothing fails, the link just
// stops working. Its lookup is case-sensitive today, but the check is not: a
// component name never needs to look like an HTML element. Run by
// `npm run build`; it reads the catalogs only, no `dist` needed.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("../src/i18n/locales/", import.meta.url).pathname;
const VOID = ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"];
// Opening, closing and self-closing forms, with or without attributes.
const TAG = new RegExp(`</?(${VOID.join("|")})(?=[\\s/>])[^>]*>`, "gi");

function* strings(obj, prefix = "") {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") yield* strings(v, key);
    else if (typeof v === "string") yield [key, v];
  }
}

const failures = [];
let checked = 0;
for (const lang of readdirSync(ROOT).sort()) {
  for (const file of readdirSync(join(ROOT, lang)).filter((f) => f.endsWith(".json")).sort()) {
    const ns = file.slice(0, -5);
    for (const [key, value] of strings(JSON.parse(readFileSync(join(ROOT, lang, file), "utf8")))) {
      checked++;
      const tags = [...new Set(value.match(TAG) ?? [])];
      if (tags.length) failures.push(`${lang}/${ns}:${key} uses ${tags.join(" ")}`);
    }
  }
}

if (failures.length) {
  console.error(
    "void HTML elements used as <Trans> tags — rename the component (e.g. <anchor>) in the catalogs AND in components={{…}}:\n  " +
      failures.join("\n  "),
  );
  process.exit(1);
}
console.log(`i18n tags ok (${checked} strings checked, no void elements)`);
