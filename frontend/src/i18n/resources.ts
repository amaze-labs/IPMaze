// The English catalogs (#330): the source language, bundled with the app and
// the shape every other language is typed against (`i18next.d.ts`). One
// namespace per area of the UI; a new area gets a new file here AND in
// NAMESPACES (index.ts). The other languages load on demand (index.ts).

import appliances from "./locales/en/appliances.json";
import auth from "./locales/en/auth.json";
import clusters from "./locales/en/clusters.json";
import common from "./locales/en/common.json";
import errors from "./locales/en/errors.json";
import gaps from "./locales/en/gaps.json";
import home from "./locales/en/home.json";
import hosts from "./locales/en/hosts.json";
import infrastructure from "./locales/en/infrastructure.json";
import inLine from "./locales/en/inLine.json";
import labels from "./locales/en/labels.json";
import layout from "./locales/en/layout.json";
import networks from "./locales/en/networks.json";
import pages from "./locales/en/pages.json";
import publicAddresses from "./locales/en/publicAddresses.json";
import scan from "./locales/en/scan.json";
import settings from "./locales/en/settings.json";
import sites from "./locales/en/sites.json";
import tenants from "./locales/en/tenants.json";
import tokenLimits from "./locales/en/tokenLimits.json";
import validation from "./locales/en/validation.json";
import vips from "./locales/en/vips.json";
import wifis from "./locales/en/wifis.json";

export const en = {
  appliances,
  auth,
  clusters,
  common,
  errors,
  gaps,
  home,
  hosts,
  infrastructure,
  inLine,
  labels,
  layout,
  networks,
  pages,
  publicAddresses,
  scan,
  settings,
  sites,
  tenants,
  tokenLimits,
  validation,
  vips,
  wifis,
} as const;

export type Namespace = keyof typeof en;
export const NAMESPACES = Object.keys(en) as Namespace[];
