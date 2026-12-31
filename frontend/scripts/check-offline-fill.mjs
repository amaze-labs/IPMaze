#!/usr/bin/env node
// Fails when a page reads an endpoint the offline copy is never filled with
// (#537): offline, that page is blank unless it happened to be opened online.
// Every endpoint function a `queryFn` calls is either called by
// src/lib/offlinePrefetch.ts or listed here with the reason it isn't.
// Run by `npm run build`; it reads the sources only, no `dist` needed.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = new URL("../src/", import.meta.url).pathname;
const NOT_FILLED = {
  getAccountDeletion: "deleting the account needs a connection, never saved (offlineCache.ts)",
  getHost: "read when the host editor opens, and a change needs a connection",
  getInLineOverview: "its page has no route until its API is there (#749)",
  getMfaStatus: "account security, never saved (offlineCache.ts)",
  getPasswordPolicy: "changing a password needs a connection",
  getTenant: "workspace administration needs a connection",
  getTokenLimits: "creating or limiting a token needs a connection, never saved (offlineCache.ts)",
  listApiTokenAddresses: "credentials, never saved (offlineCache.ts)",
  listApiTokens: "credentials, never saved (offlineCache.ts)",
  listAuditActions: "workspace administration needs a connection",
  listInLineOverview: "its page has no route until its API is there (#749)",
  listMyInvitations: "answering an invitation needs a connection",
  listPasskeys: "account security, never saved (offlineCache.ts)",
  listTenantAudit: "workspace administration needs a connection",
  listTenantInvitations: "workspace administration needs a connection",
  listTenantMembers: "workspace administration needs a connection",
  listTenantTokenAddresses: "credentials, never saved (offlineCache.ts)",
  listTenantTokens: "credentials, never saved (offlineCache.ts)",
  lookupEmailLink: "confirming an email needs a connection",
  lookupInvitationLink: "answering an invitation needs a connection",
  previewTokenLimits: "creating or limiting a token needs a connection, never saved (offlineCache.ts)",
};

const fill = readFileSync(join(SRC, "lib/offlinePrefetch.ts"), "utf8").replace(/^import[^;]*;/gm, "");
const filled = new Set(fill.match(/\b\w+\b/g));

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
