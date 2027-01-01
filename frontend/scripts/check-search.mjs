// The browser's own search (src/lib/search.ts) finds what the API's does
// (#752): the cases both are held to, search-cases.json. The backend's half,
// and how the file is written, is backend/tests/test_search_cases.py.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const file = process.argv[2] ?? fileURLToPath(new URL("search-cases.json", import.meta.url));
const { lists, cases } = JSON.parse(readFileSync(file, "utf8"));

// Vite reads the TypeScript and the `@` paths, as it does for the app.
const vite = await createServer({
  configFile: false,
  logLevel: "error",
  appType: "custom",
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
});
// The API gives the lists in no order of their own: the answer can't need one.
const reversed = Object.fromEntries(Object.entries(lists).map(([name, rows]) => [name, rows.toReversed()]));
const failures = [];
try {
  const { searchLists } = await vite.ssrLoadModule("@/lib/search.ts");
  for (const { q, applianceKinds, inLineKinds, ...expected } of cases) {
    for (const given of [lists, reversed]) {
      const found = JSON.parse(JSON.stringify(searchLists(q, given, applianceKinds, inLineKinds)));
      if (!isDeepStrictEqual(found, expected)) failures.push({ q, found, expected });
    }
  }
} finally {
  await vite.close();
}
if (failures.length) {
  for (const { q, found, expected } of failures.slice(0, 5)) {
    console.error(`searching ${JSON.stringify(q)}, the browser finds\n${rows(found)}\nand not\n${rows(expected)}`);
  }
  console.error(`${new Set(failures.map((f) => f.q)).size} of ${cases.length} searches differ from the API's`);
  process.exit(1);
}
console.log(`search ok (${cases.length} searches, the same as the API's)`);

function rows({ address, hits }) {
  return [`  address ${address}`, ...hits.map((h) => `  ${JSON.stringify(h)}`)].join("\n");
}
