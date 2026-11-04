// Typed keys (#330): `t("…")` is checked against the English catalogs, so
// `npm run typecheck` fails on a missing or misspelled key.
import "i18next";

import type { en } from "./resources";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    resources: typeof en;
  }
}
