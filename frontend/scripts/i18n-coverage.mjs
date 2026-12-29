#!/usr/bin/env node
// Translation coverage (#330): how much of the English catalog each language
// has, written to the job summary on CI (stdout locally).
//
// A REPORT, not a gate, for what is merely missing: a missing key shows the
// English text, so an incomplete translation never blocks a release. It
// FAILS only on what is certainly a mistake:
//   - a key a translation has and English doesn't (a typo, or a key renamed
//     in English and left behind);
//   - a translated string whose {{placeholders}} or <tags> differ from the
//     English one (the value or the markup would silently vanish).
// Plural forms count by their base key: `hosts_one` / `hosts_other` in
// English are one entry, whatever forms (`_many`, …) a language adds.
import { readdirSync, readFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("../src/i18n/locales/", import.meta.url).pathname;
const PLURAL = /_(zero|one|two|few|many|other)$/;

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") flatten(v, key, out);
    else out[key] = String(v);
  }
  return out;
}

function load(lang) {
  const dir = join(ROOT, lang);
  const out = {};
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const ns = f.slice(0, -5);
    for (const [k, v] of Object.entries(flatten(JSON.parse(readFileSync(join(dir, f), "utf8"))))) out[`${ns}:${k}`] = v;
  }
  return out;
}

const base = (k) => k.replace(PLURAL, "");
const tokens = (s) => [...s.matchAll(/\{\{\s*([\w.]+)[^}]*\}\}|<\/?(\w+)\s*\/?>/g)].map((m) => m[1] ?? `<${m[2]}>`).sort().join(" ");

const en = load("en");
const enBase = new Map();
for (const [k, v] of Object.entries(en)) if (!enBase.has(base(k))) enBase.set(base(k), v);
const langs = readdirSync(ROOT).filter((d) => d !== "en" && !d.startsWith(".")).sort();

const rows = [];
const errors = [];
for (const lang of langs) {
  const tr = load(lang);
  const have = new Set();
  for (const [k, v] of Object.entries(tr)) {
    const b = base(k);
    if (!enBase.has(b)) {
      errors.push(`${lang} ${k}: not in English`);
      continue;
    }
    have.add(b);
    // Compare with the English form of the same plural category; one English
    // doesn't have (`_few`, `_many`) with `_other`, which carries the count.
    const ref = en[k] ?? en[`${b}_other`] ?? enBase.get(b);
    if (tokens(v) !== tokens(ref)) errors.push(`${lang} ${k}: placeholders/tags "${tokens(v)}" ≠ English "${tokens(ref)}"`);
  }
  const missing = [...enBase.keys()].filter((b) => !have.has(b));
  const pct = enBase.size ? Math.floor((have.size / enBase.size) * 1000) / 10 : 100;
  rows.push({ lang, have: have.size, missing });
  rows[rows.length - 1].pct = pct;
}

let md = `### Translation coverage\n\n${enBase.size} English strings.\n\n| Language | Translated | Coverage | Missing |\n|---|---:|---:|---:|\n`;
for (const r of rows) md += `| ${r.lang} | ${r.have} | ${r.pct}% | ${r.missing.length} |\n`;
for (const r of rows.filter((r) => r.missing.length)) {
  md += `\n<details><summary>${r.lang}: ${r.missing.length} missing</summary>\n\n${r.missing.map((k) => `- \`${k}\``).join("\n")}\n\n</details>\n`;
}
if (errors.length) md += `\n**${errors.length} error(s):**\n\n${errors.map((e) => `- ${e}`).join("\n")}\n`;

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
console.log(md);
process.exit(errors.length ? 1 : 0);
