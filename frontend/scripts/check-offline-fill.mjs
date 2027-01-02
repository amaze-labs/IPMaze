#!/usr/bin/env node
// Fails when a page reads an endpoint the offline copy is never filled with
// (#537): offline, that page is blank unless it happened to be opened online.
// Every endpoint function a `queryFn` calls is either called by
// src/lib/offlinePrefetch.ts, or asks for a URL whose answer
// that file saves from a list (#755), or is listed here with the reason it isn't.
// Run by `npm run build`; it reads the sources only, no `dist` needed.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = new URL("../src/", import.meta.url).pathname;
const NOT_FILLED = {
  getAccountDeletion: "deleting the account needs a connection, never saved (offlineCache.ts)",
  getHost: "read when the host editor opens, and a change needs a connection",
  getMfaStatus: "account security, never saved (offlineCache.ts)",
  getPasswordPolicy: "changing a password needs a connection",
  getTenant: "workspace administration needs a connection",
  getTokenLimits: "creating or limiting a token needs a connection, never saved (offlineCache.ts)",
  listApiTokenAddresses: "credentials, never saved (offlineCache.ts)",
  listApiTokens: "credentials, never saved (offlineCache.ts)",
  listAppliancesOverviewAroundSite: "offline the Infrastructure page reads the whole list from the copy",
  listAppliancesWhere: "read by a form, and a change needs a connection",
  listAuditActions: "workspace administration needs a connection",
  listClusterHosts: "read by a form, and a change needs a connection",
  listHostApplianceLinks: "read by a form, and a change needs a connection",
  listHostBridges: "read by a form, and a change needs a connection",
  listHostInterfaces: "read by a form, and a change needs a connection",
  listHostsOverviewAround: "offline the host page reads the whole list from the copy",
  listHostsOverviewAroundSite: "offline the Infrastructure page reads the whole list from the copy",
  listHostsOverviewOn: "read when a network is about to be deleted, and a change needs a connection",
  listMyInvitations: "answering an invitation needs a connection",
  listPasskeys: "account security, never saved (offlineCache.ts)",
  listTenantAudit: "workspace administration needs a connection",
  listTenantInvitations: "workspace administration needs a connection",
  listTenantMembers: "workspace administration needs a connection",
  listTenantTokenAddresses: "credentials, never saved (offlineCache.ts)",
  listTenantTokens: "credentials, never saved (offlineCache.ts)",
  lookupEmailLink: "confirming an email needs a connection",
  lookupInvitationLink: "answering an invitation needs a connection",
  namesOf: "the copy's own lists name the records instead",
  previewTokenLimits: "creating or limiting a token needs a connection, never saved (offlineCache.ts)",
  search: "the copy's own lists are searched instead (offlineCache.ts)",
  searchChoices: "choosing in a form is a change, and a change needs a connection",
};

// Without the imports and the comments: a name there fills nothing.
const fill = readFileSync(join(SRC, "lib/offlinePrefetch.ts"), "utf8")
  .replace(/^import[^;]*;/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|\s)\/\/.*$/gm, "$1");
const filled = new Set(fill.match(/\b\w+\b/g));

// The answers saved from a list, as `/api/hosts/overview?host_id=${h.id}`: the
// endpoint function that asks for the same URL, whatever its `${…}`, is filled too.
const urls = (text) => [...text.matchAll(/`(\/api\/[^`]+)`/g)].map(([, url]) => url.replace(/\$\{[^}]*\}/g, "${}"));
const saved = new Set(urls(fill));
for (const file of readdirSync(join(SRC, "api/endpoints")).filter((f) => f.endsWith(".ts"))) {
  const text = readFileSync(join(SRC, "api/endpoints", file), "utf8");
  for (const fn of text.split(/^export /m)) {
    const name = fn.match(/^async function (\w+)/)?.[1];
    if (name && urls(fn).some((url) => saved.has(url))) filled.add(name);
  }
}

const failures = [];
const seen = new Set();
for (const file of readdirSync(SRC, { recursive: true }).filter((f) => /\.tsx?$/.test(f)).sort()) {
  const text = readFileSync(join(SRC, file), "utf8");
  for (const m of text.matchAll(/\bqueryFn\s*:\s*/g)) {
    const rest = text.slice(m.index + m[0].length);
    const where = `${file}:${text.slice(0, m.index).split("\n").length}`;
    // `queryFn: listX` or `queryFn: (…) => getX(…)`; anything else can't be
    // checked, so it is refused rather than passed.
    const name = rest.match(/^(?:(?:async\s*)?\([^)]*\)\s*=>\s*)?(\w+)\s*[(,}\n]/)?.[1];
    if (!name) failures.push(`${where} — write it as \`queryFn: () => endpoint(…)\``);
    else {
      seen.add(name);
      if (!filled.has(name) && !Object.hasOwn(NOT_FILLED, name)) failures.push(`${where} reads ${name}`);
    }
  }
}
for (const name of Object.keys(NOT_FILLED)) if (!seen.has(name)) failures.push(`${name} is excluded but no page reads it`);

if (failures.length) {
  console.error(
    "endpoints missing from the offline copy — add them to src/lib/offlinePrefetch.ts, or to NOT_FILLED with the reason:\n  " +
      failures.join("\n  "),
  );
  process.exit(1);
}
console.log(`offline fill ok (${seen.size} endpoints read by the pages)`);
