import { z } from "zod";

import i18n from "@/i18n";

// =====================================================================
// TENANT
// =====================================================================

export const TENANT_ROLES = ["admin", "manager", "viewer"] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

export const TenantSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  // Members must use two-factor (#414).
  require_mfa: z.boolean().optional().default(false),
  // Every owner's account is about to be deleted, and it goes with them
  // (#681): read-only from the first day, gone on the second.
  read_only_from: z.string().nullable().optional().default(null),
  delete_after: z.string().nullable().optional().default(null),
  read_only: z.boolean().optional().default(false),
  created_at: z.string(),
  updated_at: z.string(),
});

// The sites an access is kept to (#742): a viewer's, a manager's or a service
// token's. Where there is no limit the whole is null; an empty list is an access
// whose sites were all deleted: it sees nothing.
export const SiteLimitSchema = z.object({
  site_ids: z.array(z.string().uuid()),
  wifi_passwords: z.boolean(),
});
export type SiteLimit = z.infer<typeof SiteLimitSchema>;

// GET /api/site-access: the caller's own, `site_ids` null = sees everything;
// `read_only_ids` = records of any kind they see and can't change, because a
// part of them is at a site they don't.
export const SiteAccessSchema = z.object({
  site_ids: z.array(z.string().uuid()).nullable(),
  read_only_ids: z.array(z.string().uuid()),
});

// A tenant the caller belongs to, annotated with the caller's role.
// Returned by GET /api/tenants (feeds the switcher).
export const TenantWithRoleSchema = TenantSchema.extend({
  role: z.enum(TENANT_ROLES),
  // An admin who can also delete it, and name other owners (#738).
  is_owner: z.boolean().optional().default(false),
  // The workspace requires two-factor and the caller hasn't turned it on
  // (#414): listed, but closed to them — never the active scope.
  mfa_blocked: z.boolean().optional().default(false),
  // When the access ends (#742), null = never.
  access_ends_at: z.string().nullable().optional(),
  // The only sites it reaches (#742), null = everything.
  sites: SiteLimitSchema.nullish(),
});

// A member row for the tenant members UI (role + identity).
export const TenantMemberSchema = z.object({
  user_id: z.string().uuid(),
  username: z.string(),
  full_name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  role: z.enum(TENANT_ROLES),
  is_owner: z.boolean().optional().default(false),
  avatar_base64: z.string().nullable().optional(),
  gravatar_url: z.string().nullable().optional(),
  // When the access ends (#742), null = never.
  access_ends_at: z.string().nullable().optional(),
  // The only sites it reaches (#742), null = everything.
  sites: SiteLimitSchema.nullish(),
});

export const TenantCreateSchema = z.object({
  name: z.string().min(1, { error: () => i18n.t("validation:nameRequired") }).max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }),
  description: z.string().max(500).optional().nullable(),
});

export const TenantUpdateSchema = TenantCreateSchema.partial();

// POST /api/tenants/{id}/invitations — invite by username OR email.
export const InvitationCreateSchema = z.object({
  identifier: z.string().min(1, { error: () => i18n.t("validation:identifierRequired") }),
  role: z.enum(TENANT_ROLES),
  // When the access ends (#742), null = never.
  access_ends_at: z.string().nullable().optional(),
  // The only sites it reaches (#742), null = everything.
  sites: SiteLimitSchema.nullish(),
});

// A pending invitation as the workspace's admin sees it.
export const TenantInvitationSchema = z.object({
  id: z.string().uuid(),
  identifier: z.string(),
  role: z.enum(TENANT_ROLES),
  invited_by: z.string().nullable(),
  created_at: z.string(),
  // Until when it can be accepted.
  expires_at: z.string(),
  // When the access it gives ends (#742), null = never.
  access_ends_at: z.string().nullable().optional(),
  // The only sites it reaches (#742), null = everything.
  sites: SiteLimitSchema.nullish(),
});

// An invitation as the invitee sees it (GET /api/invitations).
export const MyInvitationSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  tenant_name: z.string(),
  invited_by: z.string().nullable(),
  role: z.enum(TENANT_ROLES),
  expires_at: z.string(),
  // When the access ends (#742), null = never.
  access_ends_at: z.string().nullable().optional(),
  // The only sites they will see (#742), null = everything.
  site_names: z.array(z.string()).nullish(),
});

// POST /api/invitations/link/lookup — what the /invite page shows.
export const InvitationLinkSchema = z.object({
  tenant_name: z.string(),
  invited_by: z.string().nullable(),
  role: z.enum(TENANT_ROLES),
  email: z.string().nullable(),
  expires_at: z.string(),
  can_register: z.boolean(),
  bound: z.boolean(),
  // When the access ends (#742), null = never.
  access_ends_at: z.string().nullable().optional(),
  // The only sites they will see (#742), null = everything.
  site_names: z.array(z.string()).nullish(),
});

// What a token is limited to (#688), as the API stores it: an area left out is
// off, a property in no list is closed. `write`, `create` and `delete` are only
// a writing token's. Null instead of the whole = no limits. What there is to
// choose from is GET /api/token-limits.
export const TokenLimitsSchema = z.object({
  version: z.number(),
  areas: z.record(
    z.string(),
    z
      .object({
        show: z.array(z.string()).nullish(),
        alias: z.array(z.string()).nullish(),
        write: z.array(z.string()).nullish(),
        create: z.boolean().nullish(),
        delete: z.boolean().nullish(),
      })
      .nullish(),
  ),
});
export type TokenLimits = z.infer<typeof TokenLimitsSchema>;

export const TOKEN_LIMIT_KINDS = [
  "names", "notes", "location", "ids", "public", "secrets", "private", "details", "links",
] as const;
export type TokenLimitKind = (typeof TOKEN_LIMIT_KINDS)[number];
export const TOKEN_LIMIT_AREAS = [
  "sites", "networks", "hosts", "interfaces", "appliances", "ports", "lines", "wifis", "vips",
  "reservations", "groups", "overlays", "pages",
] as const;
export type TokenLimitArea = (typeof TOKEN_LIMIT_AREAS)[number];

export const TokenLimitCatalogueSchema = z.object({
  version: z.number(),
  areas: z.array(
    z.object({
      key: z.enum(TOKEN_LIMIT_AREAS),
      // What a token must write to create one of these.
      create_needs: z.array(z.string()),
      properties: z.array(
        z.object({ key: z.string(), kind: z.enum(TOKEN_LIMIT_KINDS), alias: z.boolean(), writable: z.boolean() }),
      ),
    }),
  ),
  purposes: z.array(
    z.object({
      key: z.enum(["agent", "free", "inventory", "monitoring", "sync", "everything"]),
      limits: TokenLimitsSchema.nullable(),
    }),
  ),
});
export type TokenLimitCatalogue = z.infer<typeof TokenLimitCatalogueSchema>;
export type TokenPurposeKey = TokenLimitCatalogue["purposes"][number]["key"];

// POST /api/token-limits/preview — one record as that token would get it.
export const TokenLimitPreviewSchema = z.object({ record: z.record(z.string(), z.unknown()).nullable() });

// Where a token was used from (#688), and the records of its scope that have
// the address: none = not recorded in IPMaze.
export const TokenAddressSchema = z.object({
  ip: z.string(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
  matches: z.array(
    z.object({ kind: z.enum(["host", "vip", "appliance", "site"]), id: z.string().uuid(), name: z.string() }),
  ),
});
export type TokenAddress = z.infer<typeof TokenAddressSchema>;

// Roles a service-account token may carry — manager/viewer only. `admin`
// is intentionally excluded (tokens are data-plane only). Mirrors the
// backend's ALLOWED_TOKEN_ROLES.
export const TOKEN_ROLES = ["manager", "viewer"] as const;
export type TokenRole = (typeof TOKEN_ROLES)[number];

// A tenant service-account token (#323). Only its hash is stored: the token
// itself is in the create response, once; the list says it by its hint.
export const TenantTokenSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  name: z.string(),
  role: z.enum(TOKEN_ROLES),
  hint: z.string(),
  limits: TokenLimitsSchema.nullish(),
  created_by: z.string().uuid().nullable().optional(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
  last_used_from: z.string().nullish(),
  expires_at: z.string().nullish(),
  // The only sites it reaches (#742), null = everything.
  sites: SiteLimitSchema.nullish(),
});
export const TenantTokenCreatedSchema = TenantTokenSchema.extend({ token: z.string() });

export const TenantTokenCreateSchema = z.object({
  name: z.string().min(1, { error: () => i18n.t("validation:nameRequired") }).max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }),
  role: z.enum(TOKEN_ROLES),
  limits: TokenLimitsSchema.nullish(),
  expires_at: z.string().nullish(),
  // The only sites it reaches (#742), null = everything.
  sites: SiteLimitSchema.nullish(),
});

// A user's personal `ipmz_` API token (#319). Only its hash is stored: the
// token itself is in the create response, once. Mirrors API_TOKEN_SCOPES.
export const API_TOKEN_SCOPES = ["read", "read-write"] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

// The workspaces a personal token is kept to (#741); null = every one, those
// joined later too. With nothing left in it the token works nowhere.
export const TokenWorkspacesSchema = z.object({
  personal: z.boolean(),
  tenant_ids: z.array(z.string().uuid()),
});
export type TokenWorkspaces = z.infer<typeof TokenWorkspacesSchema>;

export const ApiTokenSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  scope: z.enum(API_TOKEN_SCOPES),
  hint: z.string(),
  limits: TokenLimitsSchema.nullish(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
  last_used_from: z.string().nullish(),
  expires_at: z.string().nullish(),
  workspaces: TokenWorkspacesSchema.nullish(),
});
export const ApiTokenCreatedSchema = ApiTokenSchema.extend({ token: z.string() });

export const ApiTokenCreateSchema = z.object({
  name: z.string().trim().min(1, { error: () => i18n.t("validation:nameRequired") }).max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }),
  scope: z.enum(API_TOKEN_SCOPES),
  limits: TokenLimitsSchema.nullish(),
  expires_at: z.string().nullish(),
  workspaces: TokenWorkspacesSchema.nullish(),
});

export type ApiToken = z.infer<typeof ApiTokenSchema>;
export type ApiTokenCreated = z.infer<typeof ApiTokenCreatedSchema>;
export type ApiTokenCreate = z.infer<typeof ApiTokenCreateSchema>;

export type Tenant = z.infer<typeof TenantSchema>;
export type TenantWithRole = z.infer<typeof TenantWithRoleSchema>;
export type TenantMember = z.infer<typeof TenantMemberSchema>;
export type TenantCreate = z.infer<typeof TenantCreateSchema>;
export type TenantUpdate = z.infer<typeof TenantUpdateSchema>;
export type InvitationCreate = z.infer<typeof InvitationCreateSchema>;
export type TenantInvitation = z.infer<typeof TenantInvitationSchema>;
export type MyInvitation = z.infer<typeof MyInvitationSchema>;
export type InvitationLink = z.infer<typeof InvitationLinkSchema>;
export type TenantToken = z.infer<typeof TenantTokenSchema>;
export type TenantTokenCreated = z.infer<typeof TenantTokenCreatedSchema>;
export type TenantTokenCreate = z.infer<typeof TenantTokenCreateSchema>;

// Shared shape for the nullable tenant_id every owned resource now returns.
// `null` (or absent) means the row is in Personal scope.
const tenantIdField = z.string().uuid().nullable().optional();

// A site's colour (#247): a closed set, stored by the API (models.SITE_COLORS).
export const SITE_COLORS = ["blue", "yellow", "red", "lime", "stone", "slate"] as const;
export type SiteColor = (typeof SITE_COLORS)[number];

export const SiteSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  // Both or neither (#572): null = nobody placed the site.
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  image_base64: z.string().nullable().optional(),
  // One emoji shown instead of the photo; the API keeps the two exclusive.
  icon_emoji: z.string().nullable().optional(),
  download_mbps: z.number().min(0).nullable().optional(),
  upload_mbps: z.number().min(0).nullable().optional(),
  // Every public address that comes in at the site (#610), its lines' included.
  public_addresses: z.array(z.string()).default([]),
  // Opt-in alert (#190): true = an agent should report here, so a missing
  // or stale speedtest is a warning — see `speedtestAge`. `catch` keeps an
  // older backend (no flag in the payload) parsing, with the alert off.
  speedtest_expected: z.boolean().catch(false),
  // A cloud provider's region (#528): its VMs have no node, its servers no
  // cable, and the Gaps checks don't ask for them. `catch`: older backend.
  cloud: z.boolean().catch(false),
  // The provider's own words for where a cloud site is (#717). Optional:
  // an offline copy from before has neither.
  region: z.string().nullable().optional(),
  zone: z.string().nullable().optional(),
  // `catch`: an older backend (no field) or a row written around the API
  // draws as slate (`siteColorVar`).
  color: z.enum(SITE_COLORS).nullable().catch(null),
  // Read-only: refreshed by the speedtest agent on every cycle.
  current_public_ip: z.string().nullable().optional(),
  public_ip_updated_at: z.string().nullable().optional(),
  // Attached by the backend (list + detail). Lets the SPA fall back to
  // measured bandwidth on the Site card when the subscribed values
  // (download_mbps / upload_mbps) are unset.
  latest_speedtest: z
    .object({
      id: z.string().uuid(),
      site_id: z.string().uuid(),
      measured_at: z.string(),
      download_mbps: z.number(),
      upload_mbps: z.number(),
      ping_ms: z.number().nullable().optional(),
      server: z.string().nullable().optional(),
      isp: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});

export const SiteSpeedtestSchema = z.object({
  id: z.string().uuid(),
  site_id: z.string().uuid(),
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  measured_at: z.string(),
  download_mbps: z.number().min(0),
  upload_mbps: z.number().min(0),
  ping_ms: z.number().min(0).nullable().optional(),
  server: z.string().nullable().optional(),
  isp: z.string().nullable().optional(),
});

export type SiteSpeedtest = z.infer<typeof SiteSpeedtestSchema>;

export const SiteCreateSchema = z.object({
  name: z.string().min(1, { error: () => i18n.t("validation:nameRequired") }).max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }),
  description: z.string().max(500).optional().nullable(),
  latitude: z
    .number({ error: () => i18n.t("validation:latitudeNumber") })
    .min(-90, { error: () => i18n.t("validation:minValue", { n: -90 }) })
    .max(90, { error: () => i18n.t("validation:maxValue", { n: 90 }) })
    .optional()
    .nullable(),
  longitude: z
    .number({ error: () => i18n.t("validation:longitudeNumber") })
    .min(-180, { error: () => i18n.t("validation:minValue", { n: -180 }) })
    .max(180, { error: () => i18n.t("validation:maxValue", { n: 180 }) })
    .optional()
    .nullable(),
  image_base64: z.string().nullable().optional(),
  // Not validated here: the look is built outside the form (SiteLookField)
  // and the API decides what one emoji is.
  icon_emoji: z.string().nullable().optional(),
  download_mbps: z.number().min(0, { error: () => i18n.t("validation:nonNegative") }).optional().nullable(),
  upload_mbps: z.number().min(0, { error: () => i18n.t("validation:nonNegative") }).optional().nullable(),
  // Omitted = the API's default (false). Never null: the column is NOT NULL.
  speedtest_expected: z.boolean().optional(),
  // Omitted = the API's default (false). Never null.
  cloud: z.boolean().optional(),
  region: z.string().max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }).optional().nullable(),
  zone: z.string().max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }).optional().nullable(),
  // Omitted on create = the API picks the least-used one.
  color: z.enum(SITE_COLORS).optional(),
});

export const SiteUpdateSchema = SiteCreateSchema.partial();

/** The site form's: a position is both coordinates or neither (#572), said on
 *  the empty field. Apart from the create schema: a refined object can't be
 *  made partial. */
export const SiteFormSchema = SiteCreateSchema.superRefine((s, ctx) => {
  if (s.latitude == null && s.longitude != null)
    ctx.addIssue({ code: "custom", path: ["latitude"], message: i18n.t("validation:latitudeMissing") });
  if (s.longitude == null && s.latitude != null)
    ctx.addIssue({ code: "custom", path: ["longitude"], message: i18n.t("validation:longitudeMissing") });
});

export type Site = z.infer<typeof SiteSchema>;
export type SiteCreate = z.infer<typeof SiteCreateSchema>;
export type SiteUpdate = z.infer<typeof SiteUpdateSchema>;

export const UserSchema = z.object({
  id: z.string().uuid(),
  username: z.string(),
  full_name: z.string().nullable().optional(),
  // A response: what an email is, the backend decided (#549). A stricter rule
  // here refuses the whole account, and the app never opens.
  email: z.string().nullable().optional(),
  avatar_base64: z.string().nullable().optional(),
  gravatar_url: z.string().nullable().optional(),
  // Default workspace shown on login: a tenant id, or null = Personal (without
  // one, the first tenant).
  default_tenant_id: z.string().uuid().nullable().optional(),
  // Whether the account has a personal workspace (#735), and whether it still
  // has to say how it starts. `catch` keeps an older backend (no field)
  // parsing: there, everybody has one.
  personal_workspace: z.boolean().catch(true),
  needs_workspace_choice: z.boolean().catch(false),
  // The account's UI language (#330); null = the browser's.
  language: z.string().nullable().catch(null),
  personal_workspace_empty: z.boolean().catch(true),
  // Two-factor authentication (local users). `catch` keeps an older
  // backend (no flag in the payload) parsing.
  mfa_enabled: z.boolean().catch(false),
  // An older account holds this address (#612): this one needs another.
  email_shared: z.boolean().catch(false),
  // A new address waiting for the link sent to it, and whether `email` was
  // ever confirmed that way (#614).
  pending_email: z.string().nullable().catch(null),
  email_verified: z.boolean().catch(false),
  // A deletion is scheduled (#681). Suspended: only its own page opens.
  suspended_from: z.string().nullable().catch(null),
  delete_after: z.string().nullable().catch(null),
  suspended: z.boolean().catch(false),
  created_at: z.string(),
  updated_at: z.string(),
});

export type User = z.infer<typeof UserSchema>;

// =====================================================================
// Documentation pages (#639)
// =====================================================================

export const PAGE_TITLE_MAX = 120;
export const PAGE_BODY_MAX = 100_000;

export const PageSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  body: z.string(),
  revision: z.number().int(),
  /** Who saved it last; null for a service token or a deleted account. */
  updated_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Page = z.infer<typeof PageSchema>;
export type PageWrite = Pick<Page, "title" | "body">;

// =====================================================================
// LABEL
// =====================================================================

export const LabelSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});

export const LabelCreateSchema = z.object({
  name: z.string().min(1, { error: () => i18n.t("validation:nameRequired") }).max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }),
  description: z.string().max(500).optional().nullable(),
});

export const LabelUpdateSchema = LabelCreateSchema.partial();

export type Label = z.infer<typeof LabelSchema>;
export type LabelCreate = z.infer<typeof LabelCreateSchema>;
export type LabelUpdate = z.infer<typeof LabelUpdateSchema>;

// =====================================================================
// WIFI (minimal — used by NetworkForm for the wifi_ids picker)
// =====================================================================

export const WIFI_BANDS = ["2.4 Ghz", "5 Ghz", "6 Ghz"] as const;
export const WIFI_SECURITY = [
  "WEP",
  "WPA",
  "WPA2",
  "WPA3",
  "WPA2/WPA3",
  "WPA2-Enterprise",
  "WPA3-Enterprise",
  "WPA2/WPA3-Enterprise",
] as const;

/** An Enterprise (802.1X) network has no shared password: every user
 *  signs in with their own credentials (#518). Mirrors
 *  `ENTERPRISE_SECURITY` in the backend's models.py. */
export const isEnterpriseSecurity = (security: string | null | undefined): boolean =>
  !!security && security.endsWith("-Enterprise");

export const WifiSchema = z.object({
  id: z.string().uuid(),
  ssid: z.string(),
  description: z.string().nullable().optional(),
  password: z.string().nullable().optional(),
  band: z.string().nullable().optional(),
  security: z.string().nullable().optional(),
  // The networks it is on (#576), the other side of `Network.wifi_ids`.
  network_ids: z.array(z.string().uuid()).default([]),
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
  // What this access isn't shown (#742): null above, and not "none".
  _withheld: z.array(z.string()).optional(),
});

const WifiFieldsSchema = z.object({
  ssid: z
    .string()
    .min(1, { error: () => i18n.t("validation:ssidRequired") })
    .refine(
      (v) => new TextEncoder().encode(v).length <= 32,
      { error: () => i18n.t("validation:ssidBytes") }
    ),
  description: z.string().max(500).optional().nullable(),
  password: z.string().max(128, { error: () => i18n.t("validation:maxChars", { n: 128 }) }).optional().nullable(),
  band: z.string().optional().nullable(),
  security: z.enum(WIFI_SECURITY).optional().nullable(),
  // Replaces the set; omitted keeps it.
  network_ids: z.array(z.string().uuid()).optional(),
});

// A password needs a security type that has one: a PSK with no scheme is
// contradictory, and an Enterprise scheme has no shared password at all. A
// PSK scheme with no password is one that isn't recorded here (#706).
// Mirrors `validate_wifi_password_security` in the backend.
export const WifiCreateSchema = WifiFieldsSchema.superRefine((v, ctx) => {
  const hasPassword = !!v.password;
  if (isEnterpriseSecurity(v.security)) {
    if (hasPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["password"],
        error: () => i18n.t("validation:passwordEnterprise"),
      });
    }
    return;
  }
  if (hasPassword && !v.security) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["security"],
      error: () => i18n.t("validation:securityNeeded"),
    });
  }
});

// Partial by definition, so it cannot carry the rule above: a patch that
// clears one half says nothing about the other. The API checks the merged
// row instead (`update_wifi`).
export const WifiUpdateSchema = WifiFieldsSchema.partial();

export type Wifi = z.infer<typeof WifiSchema>;

// GET /api/wifis/overview — one aggregated row per Wi-Fi. A Wi-Fi has no
// site of its own: each site it reaches says whether through the APs
// broadcasting it or the networks mapped to it. Nullable-not-optional.
const WifiOverviewSiteSchema = z.object({
  site_id: z.string().uuid(),
  name: z.string(),
  via_ap_ids: z.array(z.string().uuid()),
  via_network_ids: z.array(z.string().uuid()),
});

const WifiOverviewNetworkSchema = z.object({
  id: z.string().uuid(),
  subnet: z.string(),
  description: z.string().nullable(),
  vlan: z.number().int().nullable(),
  site_id: z.string().uuid(),
});

const WifiOverviewApSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  model: z.string().nullable(),
  site_id: z.string().uuid(),
  management_ip: z.string().nullable(),
});

/**
 * How an interface gets its address (#134). `static` = we own it; `dhcp` = a
 * server on the network hands it out, so the row carries a network and no IP;
 * `reserved` = a server hands it out too, but always the same one (a DHCP
 * reservation, #607), so the row carries both; `none` = this NIC has no
 * address at all (a bridge member, a VM uplink, a trunk port).
 */
export const AddressingSchema = z.enum(["static", "dhcp", "reserved", "none"]);
export type Addressing = z.infer<typeof AddressingSchema>;

/** The interface has an address of its own, that doesn't move. */
export const hasOwnIp = (a: Addressing) => a === "static" || a === "reserved";

/** A DHCP server gives the interface its address, dynamic or reserved. */
export const isOnDhcp = (a: Addressing) => a === "dhcp" || a === "reserved";

// A host interface recorded on the Wi-Fi (#204), and the APs it joins (#363);
// none = through any AP broadcasting it.
const WifiOverviewClientSchema = z.object({
  host_id: z.string().uuid(),
  hostname: z.string(),
  interface_id: z.string().uuid(),
  interface: z.string(),
  ip: z.string().nullable(),
  addressing: AddressingSchema,
  network_id: z.string().uuid().nullable(),
  aps: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
});

export const WifiOverviewSchema = z.object({
  wifi_id: z.string().uuid(),
  sites: z.array(WifiOverviewSiteSchema),
  networks: z.array(WifiOverviewNetworkSchema),
  aps: z.array(WifiOverviewApSchema),
  clients: z.array(WifiOverviewClientSchema),
});
export type WifiOverview = z.infer<typeof WifiOverviewSchema>;
export type WifiCreate = z.infer<typeof WifiCreateSchema>;
export type WifiUpdate = z.infer<typeof WifiUpdateSchema>;

// =====================================================================
// NETWORK
// =====================================================================

const cidrRegex = /^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/;
const ipv4Regex = /^\d{1,3}(?:\.\d{1,3}){3}$/;

const NETWORK_KINDS = ["site", "mesh"] as const;

export const NetworkSchema = z.object({
  id: z.string().uuid(),
  subnet: z.string(),
  description: z.string().max(500).nullable().optional(),
  gateway: z.string().nullable().optional(),
  dhcp_start: z.string().nullable().optional(),
  dhcp_end: z.string().nullable().optional(),
  dhcp_dns: z.array(z.string()).nullable().optional(),
  vlan: z.number().int().min(1).max(4094).nullable().optional(),
  // A CLOSED set (#343): `mesh` is an overlay's range, site-less (null
  // site_id), with no gateway / DHCP / VLAN / Wi-Fi. Never counted in a
  // site's numbers; `isMeshNetwork` in lib/networks.ts asks it.
  kind: z.enum(NETWORK_KINDS),
  site_id: z.string().uuid().nullable(),
  // One VLAN behind several SSIDs is common (#576).
  wifi_ids: z.array(z.string().uuid()).default([]),
  // A cloud site's subnet (#717): the virtual network it is in, and what it
  // goes out through or that it has no way out. Null / neither = not recorded.
  cloud_network_id: z.string().uuid().nullable().default(null),
  way_out_id: z.string().uuid().nullable().default(null),
  no_way_out: z.boolean().default(false),
  external_source: z.string().nullable().optional(),
  external_id: z.string().nullable().optional(),
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});

export const NetworkCreateSchema = z.object({
  subnet: z
    .string()
    .min(1, { error: () => i18n.t("validation:subnetRequired") })
    .regex(cidrRegex, { error: () => i18n.t("validation:cidr") }),
  description: z.string().max(500).optional().nullable(),
  gateway: z
    .union([z.string().regex(ipv4Regex, { error: () => i18n.t("validation:ipv4") }), z.literal("")])
    .optional()
    .nullable(),
  dhcp_start: z
    .union([z.string().regex(ipv4Regex, { error: () => i18n.t("validation:ipv4") }), z.literal("")])
    .optional()
    .nullable(),
  dhcp_end: z
    .union([z.string().regex(ipv4Regex, { error: () => i18n.t("validation:ipv4") }), z.literal("")])
    .optional()
    .nullable(),
  dhcp_dns: z.array(z.string().regex(ipv4Regex)).optional().nullable(),
  vlan: z
    .number({ error: () => i18n.t("validation:vlanNumber") })
    .int({ error: () => i18n.t("validation:vlanWhole") })
    .min(1, { error: () => i18n.t("validation:minValue", { n: 1 }) })
    .max(4094, { error: () => i18n.t("validation:maxValue", { n: 4094 }) })
    .optional()
    .nullable(),
  site_id: z.string().uuid({ error: () => i18n.t("validation:siteRequired") }),
  wifi_ids: z.array(z.string().uuid()).optional(),
  cloud_network_id: z.string().uuid().optional().nullable(),
  way_out_id: z.string().uuid().optional().nullable(),
  no_way_out: z.boolean().optional(),
});

export const NetworkUpdateSchema = NetworkCreateSchema.partial();

export type Network = z.infer<typeof NetworkSchema>;
export type NetworkCreate = z.infer<typeof NetworkCreateSchema>;
export type NetworkUpdate = z.infer<typeof NetworkUpdateSchema>;

// ---- Split-view read models (GET /api/networks/usage, /{id}/addresses) ----

export const NetworkUsageSchema = z.object({
  network_id: z.string().uuid(),
  usable: z.number().int(),
  hosts: z.number().int(),
  // The part of `hosts` on a DHCP reservation (#607); absent from an offline
  // copy saved before it.
  dhcp_reserved: z.number().int().default(0),
  vips: z.number().int(),
  appliances: z.number().int(),
  gateway: z.number().int(),
  reserved: z.number().int(),
  reservations: z.number().int(),
  dhcp_pool: z.number().int(),
  dhcp_clients: z.number().int(),
  // #163: the DHCP pool is capacity, not usage. `dhcp_leased` = the pool
  // addresses the DHCP clients hold (capped), `dhcp_free` = leases still
  // available, `used` = static allocations + dhcp_leased.
  dhcp_leased: z.number().int(),
  dhcp_free: z.number().int(),
  used: z.number().int(),
  // Static addresses next-ip can hand out (never inside the pool).
  free: z.number().int(),
  // null = no static address left (next-ip would answer 409). NOT "full":
  // the pool may still have leases — read `full` for that.
  next_ip: z.string().nullable(),
  full: z.boolean(),
});
export type NetworkUsage = z.infer<typeof NetworkUsageSchema>;

// `reserved` is the network / broadcast address; `reservation` an address a
// user kept for later, with a note (#246); `member` a mesh member with no
// host — an appliance or a roaming device — on its mesh's range (#401).
export const ADDRESS_KINDS = ["reserved", "gateway", "host", "vip", "appliance", "reservation", "member"] as const;
export type AddressKind = (typeof ADDRESS_KINDS)[number];

export const NetworkAddressSchema = z.object({
  ip: z.string(),
  kind: z.enum(ADDRESS_KINDS),
  // True on whichever row sits at the gateway address (a CARP VIP, a plain
  // gateway row, …) so the UI can show both facts.
  gateway: z.boolean(),
  label: z.string().nullable(),
  hostname: z.string().nullable(),
  host_id: z.string().uuid().nullable(),
  host_kind: z.string().nullable(),
  vip_id: z.string().uuid().nullable(),
  appliance_id: z.string().uuid().nullable(),
  reservation_id: z.string().uuid().nullable(),
  // A `member` row's overlay member (#401); absent from older servers.
  member_id: z.string().uuid().nullable().optional(),
  // The recorded public address with this value (#610). On a `reservation`
  // row with no `reservation_id` it is the row itself: recorded, on nobody.
  public_address_id: z.string().uuid().nullable().default(null),
  interface_id: z.string().uuid().nullable(),
  interface: z.string().nullable(),
  // A host row's: `reserved` = the DHCP server always gives it this address
  // (#607). Null on the other kinds, absent from an older offline copy.
  addressing: AddressingSchema.nullable().optional(),
  mac: z.string().nullable(),
  model: z.string().nullable(),
  cluster: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
  _withheld: z.array(z.string()).optional(),
});
export type NetworkAddress = z.infer<typeof NetworkAddressSchema>;

// An address kept for later (#246): one IP on one network, with a note.
export const IpReservationSchema = z.object({
  id: z.string().uuid(),
  network_id: z.string().uuid(),
  ip: z.string(),
  note: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type IpReservation = z.infer<typeof IpReservationSchema>;

// =====================================================================
// OVERLAYS (provider-agnostic: `provider` is a free string)
// =====================================================================

export const OverlaySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  provider: z.string(),
  topology: z.string(),
  description: z.string().nullable().optional(),
  subnet: z.string().nullable().optional(),
  network_id: z.string().uuid().nullable().optional(),
  external_source: z.string().nullable().optional(),
  external_id: z.string().nullable().optional(),
  user_id: z.string().uuid().nullable().optional(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});
export type Overlay = z.infer<typeof OverlaySchema>;

// CLOSED sets (models.ALLOWED_OVERLAY_TOPOLOGIES / _MEMBER_KINDS).
export const OVERLAY_TOPOLOGIES = ["mesh", "hub_spoke"] as const;
export type OverlayTopology = (typeof OVERLAY_TOPOLOGIES)[number];
export const OVERLAY_MEMBER_KINDS = ["server", "user_device", "unknown"] as const;
export type OverlayMemberKind = (typeof OVERLAY_MEMBER_KINDS)[number];

// A node of an overlay (#401): a host, an appliance or neither (a roaming
// laptop or phone). On a mesh with a range a host member's address is its
// interface there; a hostless one keeps it in `overlay_ip`.
export const OverlayMemberSchema = z.object({
  id: z.string().uuid(),
  overlay_id: z.string().uuid(),
  name: z.string(),
  kind: z.string(),
  host_id: z.string().uuid().nullable(),
  appliance_id: z.string().uuid().nullable().optional(),
  overlay_ip: z.string().nullable(),
  is_router: z.boolean(),
  connected: z.boolean(),
  last_seen: z.string().nullable(),
  client_version: z.string().nullable(),
  external_source: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type OverlayMember = z.infer<typeof OverlayMemberSchema>;

export const OverlayRouteSchema = z.object({
  id: z.string().uuid(),
  overlay_id: z.string().uuid(),
  site_id: z.string().uuid(),
  // Set only on an exact CIDR match; a supernet keeps it null and is matched
  // by containment at read time.
  network_id: z.string().uuid().nullable().optional(),
  router_member_id: z.string().uuid(),
  subnet: z.string(),
  // What the route exposes (#343), e.g. "k3s api".
  name: z.string().nullable().optional(),
  metric: z.number().int(),
  masquerade: z.boolean(),
  enabled: z.boolean(),
  external_source: z.string().nullable().optional(),
  external_id: z.string().nullable().optional(),
  user_id: z.string().uuid().nullable().optional(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});
export type OverlayRoute = z.infer<typeof OverlayRouteSchema>;

// =====================================================================
// HOST
// =====================================================================

/**
 * Host categories. Virtual IPs (floating / kube LB / Proxmox HA endpoints)
 * are NOT here — they have their own `Vip` resource so the 1:1 IP relation
 * is enforced by the data model.
 */
export const HOST_KINDS = ["physical", "virtual"] as const;
export type HostKind = (typeof HOST_KINDS)[number];

/** What a host IS for its owner (#211), `models.HOST_ROLES`: optional, never
 *  inferred from the hostname. This order is the order of the Standalone
 *  sub-groups in the Hosts tree (`lib/hostRoles.ts`). */
export const HOST_ROLES = [
  "server", "storage", "power", "workstation", "printer",
  "media", "surveillance", "smart_home", "mobile", "other",
] as const;
export type HostRole = (typeof HOST_ROLES)[number];

export const HostSchema = z.object({
  id: z.string().uuid(),
  hostname: z.string().min(1).max(64),
  description: z.string().max(500).nullable().optional(),
  label_ids: z.array(z.string().uuid()).default([]),
  kind: z.enum(HOST_KINDS).default("physical"),
  // Required in the type (the API always sends it): an editor snapshot built
  // without it would clear the role on save.
  role: z.enum(HOST_ROLES).nullable().default(null),
  // Required in the type for the same reason. One option per line (#618).
  ssh_options: z.string().nullable().default(null),
  cluster_id: z.string().uuid().nullable().optional(),
  // Hypervisor pointer — set on a VM to record which physical host
  // it runs on. Independent from cluster_id (a Proxmox HA VM has
  // both: belongs to a cluster AND is currently pinned/running on a
  // specific node).
  parent_host_id: z.string().uuid().nullable().optional(),
  // The full eligible HA placement set (#69), including the primary
  // (parent_host_id). Single-parent VMs get a 1-element set.
  parent_host_ids: z.array(z.string().uuid()).default([]),
  // Null on rows created by a tenant service-account token.
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
  // Set when an integration owns this row (omada, netbird): edits made by
  // hand are overwritten on its next cycle, so the UI says so.
  external_source: z.string().nullable().optional(),
  external_id: z.string().nullable().optional(),
});

export const HostCreateSchema = z.object({
  hostname: z
    .string()
    .min(1, { error: () => i18n.t("validation:hostnameRequired") })
    .max(64, { error: () => i18n.t("validation:maxChars", { n: 64 }) }),
  description: z.string().max(500).optional().nullable(),
  label_ids: z.array(z.string().uuid()).default([]),
  kind: z.enum(HOST_KINDS).default("physical"),
  role: z.enum(HOST_ROLES).optional().nullable(),
  ssh_options: z.string().optional().nullable(),
  cluster_id: z.string().uuid().optional().nullable(),
  parent_host_id: z.string().uuid().optional().nullable(),
  parent_host_ids: z.array(z.string().uuid()).optional(),
});

export const HostUpdateSchema = HostCreateSchema.partial();

export type Host = z.infer<typeof HostSchema>;
export type HostCreate = z.infer<typeof HostCreateSchema>;
export type HostUpdate = z.infer<typeof HostUpdateSchema>;

// =====================================================================
// INTERFACE
// =====================================================================

const macRegex =
  /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$|^[0-9A-Fa-f]{12}$/;

// What a port or a host's interface runs at (#726), slowest first.
export const PORT_SPEEDS = [
  "10M",
  "100M",
  "1G",
  "2.5G",
  "5G",
  "10G",
  "25G",
  "40G",
  "100G",
] as const;
export type PortSpeed = (typeof PORT_SPEEDS)[number];

export const PORT_MEDIA = [
  "RJ45",
  "SFP",
  "SFP+",
  "SFP28",
  "QSFP",
  "QSFP28",
  "LTE",
  "5G",
  "USB",
] as const;
export type PortMedia = (typeof PORT_MEDIA)[number];
/** What a host's interface can be (#726): a port's media without the
 *  cellular ones. Twin of `ALLOWED_INTERFACE_MEDIA` in models.py. */
export const INTERFACE_MEDIA = ["RJ45", "SFP", "SFP+", "SFP28", "QSFP", "QSFP28", "USB"] as const satisfies readonly PortMedia[];
export type InterfaceMedia = (typeof INTERFACE_MEDIA)[number];

// What a PoE port supplies, and what a device needs (#583): twins of
// `ALLOWED_POE_STANDARDS` / `ALLOWED_POE_NEEDS` in models.py. `unknown` = it
// takes PoE, the standard is not recorded.
const POE_STANDARDS = ["af", "at", "bt3", "bt4", "passive"] as const;
export type PoeStandard = (typeof POE_STANDARDS)[number];
const PoeNeedSchema = z.enum([...POE_STANDARDS, "unknown"]);
export type PoeNeed = z.infer<typeof PoeNeedSchema>;
// How a cable powers the device that needs it, derived by the backend.
const PoeStateSchema = z.enum(["powered", "short", "none"]);
export type PoeState = z.infer<typeof PoeStateSchema>;

export const InterfaceSchema = z.object({
  id: z.string().uuid(),
  ip: z.string().nullable().optional(),
  mac: z.string().nullable().optional(),
  // Optional since #201: many devices expose no interface name.
  name: z.string().nullable(),
  tagged: z.boolean().default(false),
  addressing: AddressingSchema.default("static"),
  // The PoE it takes over its cable (#583), a physical host's only.
  poe_needed: PoeNeedSchema.nullable().optional(),
  // Its port's type and what it runs at (#726), a physical host's only, never
  // on a Wi-Fi.
  media: z.enum(INTERFACE_MEDIA).nullable().optional(),
  speed: z.enum(PORT_SPEEDS).nullable().optional(),
  // The network is optional — an interface need not be on one (and with no
  // network there is no IP).
  network_id: z.string().uuid().nullable().optional(),
  host_id: z.string().uuid(),
  // Link-aggregation membership — null = not in a bond.
  bond_id: z.string().uuid().nullable().optional(),
  // Intra-host virtual stacking (Proxmox-style): the SAME-HOST interface this
  // one is bridged to (vmbr0 → vlan69). null = not bridged.
  bridged_to_interface_id: z.string().uuid().nullable().optional(),
  // Set when this interface IS a bond's device (`bond0`, the row carrying
  // the bond's network + IP) — managed through the bond, never a member of
  // one, and not deletable on its own. Distinct from `bond_id` (member of).
  represents_bond_id: z.string().uuid().nullable().optional(),
  // Place among the host's interfaces (#199); null = never placed.
  position: z.number().int().nullable().optional(),
  // On a Wi-Fi instead of a cable (#204): the Wi-Fi, and the APs it joins
  // (#363; empty = any AP broadcasting it).
  wifi_id: z.string().uuid().nullable().optional(),
  wifi_ap_ids: z.array(z.string().uuid()).optional(),
  // The public addresses it has (#610), next to its own IP.
  public_addresses: z.array(z.string()).default([]),
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});

const InterfaceWriteObject = z.object({
  ip: z
    .union([z.string().regex(ipv4Regex, { error: () => i18n.t("validation:ipv4") }), z.literal("")])
    .optional()
    .nullable(),
  mac: z
    .union([z.string().regex(macRegex, { error: () => i18n.t("validation:macAddress") }), z.literal("")])
    .optional()
    .nullable(),
  // Optional (#201): blank is sent as null, which the backend stores as
  // "no name" — never an invented `eth0`.
  name: z.string().max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }).optional().nullable(),
  tagged: z.boolean().default(false),
  // Omitted ⇒ the backend infers it from the IP (present ⇒ static, absent ⇒
  // none), which is what keeps older clients coherent.
  addressing: AddressingSchema.optional(),
  poe_needed: PoeNeedSchema.optional().nullable(),
  media: z.enum(INTERFACE_MEDIA).optional().nullable(),
  speed: z.enum(PORT_SPEEDS).optional().nullable(),
  // Optional — no network means no IP.
  network_id: z.string().uuid().optional().nullable(),
  host_id: z.string().uuid(),
  // Intra-host bridge pointer; null detaches, omitted leaves untouched.
  bridged_to_interface_id: z.string().uuid().optional().nullable(),
  // Wireless connection (#204), same semantics; null drops the APs with it.
  wifi_id: z.string().uuid().optional().nullable(),
  // Replaces the APs it joins (#363), [] = any; omitted keeps them.
  wifi_ap_ids: z.array(z.string().uuid()).optional(),
  // Replaces the public addresses it has (#610); omitted keeps them. One taken
  // off stays recorded, on nobody.
  public_addresses: z.array(z.string()).optional(),
});

// An IP only makes sense inside a network (mirrors the backend rule).
const ipRequiresNetwork = (v: { ip?: string | null; network_id?: string | null }) =>
  !v.ip || !!v.network_id;

// The addressing invariants, mirrored from `validate_interface_placement` so
// the form fails before the round trip instead of after it.
const addressingAllowsIp = (v: {
  ip?: string | null;
  addressing?: Addressing;
}) => !v.ip || v.addressing === undefined || hasOwnIp(v.addressing);
const dhcpNeedsNetwork = (v: {
  addressing?: Addressing;
  network_id?: string | null;
}) => !v.addressing || !isOnDhcp(v.addressing) || !!v.network_id;

export const InterfaceCreateSchema = InterfaceWriteObject.refine(
  ipRequiresNetwork,
  { error: () => i18n.t("validation:ipNeedsNetwork"), path: ["ip"] },
)
  .refine(addressingAllowsIp, {
    error: () => i18n.t("validation:ipOnlyStatic"),
    path: ["ip"],
  })
  .refine(dhcpNeedsNetwork, {
    error: () => i18n.t("validation:dhcpNeedsNetwork"),
    path: ["network_id"],
  });

export const InterfaceUpdateSchema = InterfaceWriteObject.partial()
  .refine(ipRequiresNetwork, {
    error: () => i18n.t("validation:ipNeedsNetwork"),
    path: ["ip"],
  })
  .refine(addressingAllowsIp, {
    error: () => i18n.t("validation:ipOnlyStatic"),
    path: ["ip"],
  });

export type Interface = z.infer<typeof InterfaceSchema>;
export type InterfaceCreate = z.infer<typeof InterfaceCreateSchema>;
export type InterfaceUpdate = z.infer<typeof InterfaceUpdateSchema>;

// =====================================================================
// VIP (Virtual IP) — a single floating IP bound to a network.
// =====================================================================

export const VipSchema = z.object({
  id: z.string().uuid(),
  hostname: z.string().min(1).max(64),
  description: z.string().max(500).nullable().optional(),
  ip: z.string(),
  mac: z.string().nullable().optional(),
  network_id: z.string().uuid(),
  cluster_id: z.string().uuid().nullable().optional(),
  // The routers that hold it (#664), instead of a cluster; empty = not
  // recorded. Default: an offline copy from before them.
  appliance_ids: z.array(z.string().uuid()).default([]),
  // The public addresses it has (#610), next to its own IP.
  public_addresses: z.array(z.string()).default([]),
  external_source: z.string().nullable().optional(),
  external_id: z.string().nullable().optional(),
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});

export const VipCreateSchema = z.object({
  hostname: z
    .string()
    .min(1, { error: () => i18n.t("validation:hostnameRequired") })
    .max(64, { error: () => i18n.t("validation:maxChars", { n: 64 }) }),
  description: z.string().max(500).optional().nullable(),
  ip: z
    .string()
    .min(1, { error: () => i18n.t("validation:ipRequired") })
    .regex(ipv4Regex, { error: () => i18n.t("validation:ipv4") }),
  mac: z
    .union([
      z.string().regex(macRegex, { error: () => i18n.t("validation:macAddress") }),
      z.literal(""),
    ])
    .optional()
    .nullable(),
  network_id: z.string().uuid({ error: () => i18n.t("validation:networkRequired") }),
  cluster_id: z.string().uuid().optional().nullable(),
  // Both replace the set, omitted keeps it.
  appliance_ids: z.array(z.string().uuid()).optional(),
  public_addresses: z.array(z.string()).optional(),
});

export const VipUpdateSchema = VipCreateSchema.partial();

export type Vip = z.infer<typeof VipSchema>;
export type VipCreate = z.infer<typeof VipCreateSchema>;
export type VipUpdate = z.infer<typeof VipUpdateSchema>;

// =====================================================================
// CLUSTER — a purely-logical grouping of Hosts and/or VIPs.
// =====================================================================

export const ClusterSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});

export const ClusterCreateSchema = z.object({
  name: z.string().min(1, { error: () => i18n.t("validation:nameRequired") }).max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }),
  description: z.string().max(500).optional().nullable(),
  // Optional initial membership. When provided on update, the backend
  // replaces the cluster's current members with this list.
  host_ids: z.array(z.string().uuid()).optional(),
  vip_ids: z.array(z.string().uuid()).optional(),
});

export const ClusterUpdateSchema = ClusterCreateSchema.partial();

export type Cluster = z.infer<typeof ClusterSchema>;
export type ClusterCreate = z.infer<typeof ClusterCreateSchema>;
export type ClusterUpdate = z.infer<typeof ClusterUpdateSchema>;

// =====================================================================
// SITE-TO-SITE VPN — a symmetric tunnel between two sites.
// Endpoints accept any IP (public or private) or a hostname/FQDN
// (DDNS), since real setups span IPSec on public IPs, WireGuard on
// private transit IPs, and DDNS hostnames.
// =====================================================================

// IP (v4 in dotted-quad) OR hostname/FQDN per RFC 1123.
// Loose regex — backend re-validates and is authoritative.
const ipOrFqdnRegex =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}|(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)$/;

export const SiteVpnSchema = z.object({
  id: z.string().uuid(),
  // An end at a site this access doesn't see is null, address included (#742).
  site_a_id: z.string().uuid().nullable(),
  site_b_id: z.string().uuid().nullable(),
  ip_a: z.string().nullable(),
  ip_b: z.string().nullable(),
  user_id: z.string().uuid().nullable(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});

export const SiteVpnCreateSchema = z
  .object({
    site_a_id: z.string().uuid({ error: () => i18n.t("validation:siteARequired") }),
    site_b_id: z.string().uuid({ error: () => i18n.t("validation:siteBRequired") }),
    ip_a: z
      .string()
      .min(1, { error: () => i18n.t("validation:endpointARequired") })
      .regex(ipOrFqdnRegex, { error: () => i18n.t("validation:ipOrHostname") }),
    ip_b: z
      .string()
      .min(1, { error: () => i18n.t("validation:endpointBRequired") })
      .regex(ipOrFqdnRegex, { error: () => i18n.t("validation:ipOrHostname") }),
  })
  .refine((d) => d.site_a_id !== d.site_b_id, {
    error: () => i18n.t("validation:sitesDiffer"),
    path: ["site_b_id"],
  });

export const SiteVpnUpdateSchema = z.object({
  site_a_id: z.string().uuid().optional(),
  site_b_id: z.string().uuid().optional(),
  ip_a: z.string().regex(ipOrFqdnRegex).optional(),
  ip_b: z.string().regex(ipOrFqdnRegex).optional(),
});

export type SiteVpn = z.infer<typeof SiteVpnSchema>;
export type SiteVpnCreate = z.infer<typeof SiteVpnCreateSchema>;
export type SiteVpnUpdate = z.infer<typeof SiteVpnUpdateSchema>;

// =====================================================================
// NETWORK APPLIANCE (router / switch / access point) + ports + links
// =====================================================================

// The boxes of your own, and what a provider runs at a cloud site (#717): no
// front panel, port, cable or Wi-Fi. Twins of models.py.
export const BOX_APPLIANCE_KINDS = ["router", "switch", "ap"] as const;
export const CLOUD_APPLIANCE_KINDS = ["vnet", "igw", "natgw", "vpngw", "lb"] as const;
export const APPLIANCE_KINDS = [...BOX_APPLIANCE_KINDS, ...CLOUD_APPLIANCE_KINDS] as const;
export type ApplianceKind = (typeof APPLIANCE_KINDS)[number];
export type CloudApplianceKind = (typeof CLOUD_APPLIANCE_KINDS)[number];

// A cellular modem (#361): no line speed, no PoE, always a WAN port (the API
// refuses it on any other role). Twin of `PORT_CELLULAR_MEDIA` in models.py.
const PORT_CELLULAR_MEDIA: readonly PortMedia[] = ["LTE", "5G"];
export const isCellularMedia = (media: string | null | undefined) =>
  !!media && (PORT_CELLULAR_MEDIA as readonly string[]).includes(media);

// What each media can run at (#295): what the cage really takes, not only its
// nominal speed (an SFP can be 100BASE-FX, an SFP+ holds a 1G SFP, a QSFP28 a
// 40G QSFP+). Twin of `PORT_MEDIA_SPEEDS` in backend/models.py, which refuses
// anything else — keep the two in step.
const PORT_MEDIA_SPEEDS: Record<PortMedia, readonly PortSpeed[]> = {
  RJ45: ["10M", "100M", "1G", "2.5G", "5G", "10G"],
  SFP: ["100M", "1G", "2.5G"],
  "SFP+": ["1G", "2.5G", "5G", "10G"],
  SFP28: ["1G", "10G", "25G"],
  QSFP: ["40G"],
  QSFP28: ["40G", "100G"],
  LTE: [],
  "5G": [],
  // A USB port (#513): no line speed, no PoE, any role.
  USB: [],
};

/** The speed a media is picked at, until the user says otherwise. UI only:
 *  the API never fills a speed in. */
export const PORT_MEDIA_TYPICAL_SPEED: Record<PortMedia, PortSpeed | ""> = {
  RJ45: "1G",
  SFP: "1G",
  "SFP+": "10G",
  SFP28: "25G",
  QSFP: "40G",
  QSFP28: "100G",
  LTE: "",
  "5G": "",
  USB: "",
};

/** The speeds a port on this media can have; every speed while the media is
 *  not recorded. */
export function portSpeedsFor(media: string | null | undefined): readonly PortSpeed[] {
  return media && media in PORT_MEDIA_SPEEDS
    ? PORT_MEDIA_SPEEDS[media as PortMedia]
    : PORT_SPEEDS;
}

/** PoE is copper only; an unrecorded media may have it. */
export function portPoeAllowed(media: string | null | undefined): boolean {
  return !media || media === "RJ45";
}

export const PORT_ROLES = ["access", "uplink", "wan", "mgmt"] as const;
export type PortRole = (typeof PORT_ROLES)[number];

// Front-panel drawing (models.PanelLayout): blocks are RANGES of port
// numbers, left to right. null = the default drawing. A port in no block is
// still drawn, after the last one.
export const PanelBlockSchema = z.object({
  first: z.number().int().min(0).max(65535),
  last: z.number().int().min(0).max(65535),
  rows: z.union([z.literal(1), z.literal(2)]),
  // columns: 1 over 2, 3 over 4; columns_odd_bottom: 2 over 1, 4 over 3
  // (#193); rows: 1..N on top, then the row below.
  order: z.enum(["columns", "columns_odd_bottom", "rows"]),
  // A one-row block in a two-row panel: top, middle or bottom.
  align: z.enum(["top", "middle", "bottom"]).nullable(),
  gap_after: z.boolean(),
  // Numbers inside first..last with no port (#511): an empty place on the
  // panel. A layout saved before them has none.
  holes: z.array(z.number().int()).default([]),
});
export type PanelBlock = z.infer<typeof PanelBlockSchema>;
export const PanelLayoutSchema = z.object({ blocks: z.array(PanelBlockSchema) });
export type PanelLayout = z.infer<typeof PanelLayoutSchema>;

export const AppliancePortSchema = z.object({
  id: z.string().uuid(),
  appliance_id: z.string().uuid(),
  // The PLACE on the front panel, never shown (#519).
  number: z.number().int(),
  // What the device prints next to the socket; null = none. Missing only in
  // an offline copy from before #519, where it was the number.
  printed_number: z.number().int().nullable().optional(),
  number_prefix: z.string().nullable().optional(),
  // Read models only: the rank naming an unnumbered port among those of its
  // media on the appliance ("SFP+ 2"); null when numbered or alone.
  unnumbered_index: z.number().int().nullable().optional(),
  label: z.string().nullable().optional(),
  speed: z.enum(PORT_SPEEDS).nullable().optional(),
  media: z.enum(PORT_MEDIA).nullable().optional(),
  poe: z.boolean().default(false),
  // Null with `poe` = not recorded (#583); optional for an offline copy.
  poe_standard: z.enum(POE_STANDARDS).nullable().optional(),
  // The PoE the appliance takes through this port (#634), never with `poe`.
  // An access point records its own on the appliance: a CRUD row has null
  // there, the overview puts it on its uplink.
  poe_needed: PoeNeedSchema.nullable().optional(),
  role: z.enum(PORT_ROLES).default("access"),
  // The VLANs it carries (#632), null = not recorded: an id, and text of ids
  // and ranges ("20,30,60-65", lib/vlans.ts). Optional for an offline copy.
  untagged_vlan: z.number().int().nullable().optional(),
  tagged_vlans: z.string().nullable().optional(),
  // Turned off on the device (#707), with a cable or without. Optional for an
  // offline copy.
  disabled: z.boolean().optional(),
  // Link-aggregation membership — null = not in a bond.
  bond_id: z.string().uuid().nullable().optional(),
  // A virtual appliance's port is one of its virtual NICs: its MAC and the
  // bridges of its nodes it is attached to. Optional for an offline copy.
  mac: z.string().nullable().optional(),
  bridges: z
    .array(
      z.object({
        interface_id: z.string().uuid(),
        label: z.string(),
        host_id: z.string().uuid(),
        hostname: z.string(),
      }),
    )
    .default([]),
  user_id: z.string().uuid().nullable().optional(),
  tenant_id: tenantIdField,
  created_at: z.string(),
  updated_at: z.string(),
});

// =====================================================================
// APPLIANCE OVERVIEW (read model: GET /api/appliances/overview[?appliance_id=])
// =====================================================================
//
// One row per appliance for the cards and the detail: ports in number order
// with the far end of the cable resolved, bonds in member order, the Wi-Fis
// it broadcasts. Every key is always present — nullable, never optional.

export const PortPeerSchema = z.object({
  kind: z.enum(["appliance", "host"]),
  appliance_id: z.string().uuid().nullable(),
  appliance_name: z.string().nullable(),
  appliance_kind: z.enum(APPLIANCE_KINDS).nullable(),
  port_id: z.string().uuid().nullable(),
  port_number: z.number().int().nullable(),
  port_label: z.string().nullable(),
  port_role: z.enum(PORT_ROLES).nullable(),
  // What the far port's name needs (#519); optional for an offline copy
  // from before it.
  port_printed_number: z.number().int().nullable().optional(),
  port_number_prefix: z.string().nullable().optional(),
  port_media: z.string().nullable().optional(),
  port_unnumbered_index: z.number().int().nullable().optional(),
  // The PoE the far port supplies, and what the far device needs over this
  // cable (#583); optional for an offline copy.
  port_poe: z.boolean().nullable().optional(),
  port_poe_standard: z.enum(POE_STANDARDS).nullable().optional(),
  poe_needed: PoeNeedSchema.nullable().optional(),
  // The far port's or interface's type and speed (#726); optional likewise.
  media: z.enum(PORT_MEDIA).nullable().optional(),
  speed: z.enum(PORT_SPEEDS).nullable().optional(),
  host_id: z.string().uuid().nullable(),
  hostname: z.string().nullable(),
  host_kind: z.enum(HOST_KINDS).nullable(),
  interface_id: z.string().uuid().nullable(),
  interface: z.string().nullable(),
  interface_ip: z.string().nullable(),
  // Null for an appliance peer; tells a DHCP lease from no address (#176).
  interface_addressing: AddressingSchema.nullable(),
  // The interface is a member of this host bond; the address is the bond's
  // (its device row's ip + addressing).
  bond_name: z.string().nullable(),
  bond_ip: z.string().nullable(),
  bond_addressing: AddressingSchema.nullable(),
  _withheld: z.array(z.string()).optional(),
});
export type PortPeer = z.infer<typeof PortPeerSchema>;

// A public address (#610): one IP or subnet of a site, or of one of its
// lines, and the interface or VIP that has it.
export const PublicAddressSchema = z.object({
  id: z.string().uuid(),
  address: z.string(),
  // Exactly one of the two: at the site, or on a line.
  site_id: z.string().uuid().nullable(),
  uplink_id: z.string().uuid().nullable(),
  // At most one: none = nobody has it.
  interface_id: z.string().uuid().nullable(),
  vip_id: z.string().uuid().nullable(),
  port_id: z.string().uuid().nullable().default(null),
  // A cloud component's (#717): a NAT gateway, a VPN gateway, a load balancer.
  appliance_id: z.string().uuid().nullable().default(null),
  description: z.string().nullable(),
  derived_site_id: z.string().uuid().nullable(),
});
export type PublicAddress = z.infer<typeof PublicAddressSchema>;

export interface PublicAddressCreate {
  address: string;
  site_id?: string | null;
  uplink_id?: string | null;
  interface_id?: string | null;
  vip_id?: string | null;
  port_id?: string | null;
  appliance_id?: string | null;
  description?: string | null;
}
/** Omitted keeps; a null holder = nobody; a site clears the line and the reverse. */
export type PublicAddressUpdate = Partial<PublicAddressCreate>;

// One row of the list the API composes (site, appliance and host overviews):
// the recorded addresses, the site's public networks and what the agent sees,
// once each, in the order they are drawn.
export const PublicAddressRowSchema = z.object({
  // Null = a registered network with a public subnet, not a record.
  id: z.string().uuid().nullable(),
  address: z.string(),
  // 0 = top; n + 1 = inside the previous row of depth n.
  depth: z.number().int(),
  // The line it is recorded on, and the one it is listed with: its own, or the
  // one whose subnet contains it.
  uplink_id: z.string().uuid().nullable(),
  listed_uplink_id: z.string().uuid().nullable(),
  derived_site_id: z.string().uuid().nullable(),
  // Who has it: `name` the hostname, `label` the interface's, `ip` its own
  // one (it may be this very address).
  holder: z
    .object({
      kind: z.enum(["interface", "vip", "port", "appliance"]),
      id: z.string().uuid(),
      name: z.string(),
      label: z.string().nullable(),
      ip: z.string().nullable(),
      host_id: z.string().uuid().nullable(),
      site_id: z.string().uuid().nullable(),
      site_name: z.string().nullable(),
      // A port's or a component's: its appliance; a port's: what its name needs.
      appliance_id: z.string().uuid().nullable().optional(),
      appliance_name: z.string().nullable().optional(),
      port_id: z.string().uuid().nullable().optional(),
      printed_number: z.number().int().nullable().optional(),
      number_prefix: z.string().nullable().optional(),
      unnumbered_index: z.number().int().nullable().optional(),
      media: z.string().nullable().optional(),
    })
    .nullable(),
  // The registered network with this value, and its used addresses.
  network_id: z.string().uuid().nullable(),
  network_used: z.number().int().nullable(),
  description: z.string().nullable(),
  // In a range that never comes in from the Internet (double NAT, CGNAT).
  private: z.boolean(),
  // The narrowest row that is, or contains, the IP the agent reports.
  seen: z.boolean(),
});
export type PublicAddressRow = z.infer<typeof PublicAddressRowSchema>;
/** The rows of an overview; none from an answer older than #610. */
const publicAddressRows = z.array(PublicAddressRowSchema).default([]);

// What sits in the middle of a connection (#749): a cable or an Internet line
// goes through it, and keeps its own two ends.
export const IN_LINE_KINDS = ["patch_panel", "wall_socket", "poe_injector", "surge_protector", "modem", "ont"] as const;
export type InLineKind = (typeof IN_LINE_KINDS)[number];

/** One step of a cable or of a line, in order from the end that is read. At a
 *  site this access doesn't see it keeps its place and is empty (#742). */
export const PathStepSchema = z.object({
  device_id: z.string().uuid().nullable(),
  name: z.string().nullable(),
  kind: z.enum(IN_LINE_KINDS).nullable(),
  // Null on a device that has only one.
  position: z.number().int().nullable(),
});
export type PathStep = z.infer<typeof PathStepSchema>;
/** One as it is written: no position on a device that has only one. */
export type PathStepInput = { device_id: string; position: number | null };
/** None from an answer older than #749. */
const pathSteps = z.array(PathStepSchema).default([]);

/** The injector on its cable that powers a device, in place of the far port. */
const PoeInjectorSchema = z.object({ id: z.string().uuid(), name: z.string(), poe_standard: z.enum(POE_STANDARDS).nullable() });
export type PoeInjector = z.infer<typeof PoeInjectorSchema>;

export const InLineDeviceSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(IN_LINE_KINDS),
  name: z.string(),
  site_id: z.string().uuid(),
  model: z.string().nullable(),
  description: z.string().nullable(),
  // How many cables can go through it, and the ones in use.
  positions: z.number().int(),
  used: z.array(z.number().int()),
  // An injector's; null = not recorded.
  poe_standard: z.enum(POE_STANDARDS).nullable(),
});
export type InLineDevice = z.infer<typeof InLineDeviceSchema>;

// The Internet line a router's WAN port is on (#361). Closed sets, twins of
// `ALLOWED_UPLINK_KINDS` / `ALLOWED_UPLINK_ROLES` in models.py.
export const UPLINK_KINDS = ["fiber", "dsl", "cable", "cellular", "satellite", "wireless", "other"] as const;
export const UPLINK_ROLES = ["primary", "failover", "balanced"] as const;

export const UplinkWriteSchema = z.object({
  kind: z.enum(UPLINK_KINDS),
  role: z.enum(UPLINK_ROLES),
  carrier: z.string().nullable(),
  // Every address that comes in on it (#610), the machines' included: a write
  // replaces the set.
  public_addresses: z.array(z.string()).default([]),
  download_mbps: z.number().nullable(),
  upload_mbps: z.number().nullable(),
});
export type UplinkWrite = z.infer<typeof UplinkWriteSchema>;
/** A save: without `public_addresses` or `path` the line keeps what it has. */
export type UplinkInput = Omit<UplinkWrite, "public_addresses"> & Partial<Pick<UplinkWrite, "public_addresses">> & { path?: PathStepInput[] };
export type UplinkKind = UplinkWrite["kind"];
export type UplinkRole = UplinkWrite["role"];
/** A line in an answer from before #610 (an offline copy) has one
 *  `public_address` and no list. */
const withAddressList = (line: unknown) => {
  const old = line as { public_address?: string | null; public_addresses?: string[] } | null;
  return old?.public_address && !old.public_addresses ? { ...old, public_addresses: [old.public_address] } : line;
};
// On an appliance's WAN port or on a host's interface: exactly one of the two
// is set.
export const UplinkSchema = z.preprocess(
  withAddressList,
  UplinkWriteSchema.extend({
    id: z.string().uuid(),
    port_id: z.string().uuid().nullable(),
    interface_id: z.string().uuid().nullable().default(null),
    // From the port or the interface towards the provider.
    path: pathSteps,
  }),
);
export type Uplink = z.infer<typeof UplinkSchema>;

/** What goes through one position: a cable, read from `a` to `b`, or a line,
 *  read from its port (`a`) to the provider, `b` null. A position in `used`
 *  with none here is taken by something the reader can't see (#742). */
export const InLinePassSchema = z.object({
  // 1 on a device that has only one.
  position: z.number().int(),
  a: PortPeerSchema,
  b: PortPeerSchema.nullable(),
  uplink: z.object({ id: z.string().uuid(), kind: z.enum(UPLINK_KINDS), carrier: z.string().nullable() }).nullable(),
  path: pathSteps,
  // The end this injector powers: it is the nearest supply to it.
  powers: z.enum(["a", "b"]).nullable(),
});
export type InLinePass = z.infer<typeof InLinePassSchema>;

export const InLineOverviewSchema = InLineDeviceSchema.extend({ passes: z.array(InLinePassSchema) });
export type InLineOverview = z.infer<typeof InLineOverviewSchema>;

export type InLineWrite = Pick<InLineDevice, "kind" | "name" | "site_id" | "model" | "description" | "positions" | "poe_standard">;

// A superset of AppliancePort, so a row goes straight to the port modals.
export const OverviewPortSchema = AppliancePortSchema.extend({
  peer: PortPeerSchema.nullable(),
  // What is there and this access doesn't see (#742): ask `hides`.
  _withheld: z.array(z.string()).optional(),
  // This port powering the far device; the far port powering this appliance
  // through a port that takes PoE (#583). Null = no PoE device there.
  poe_out: PoeStateSchema.nullable().optional(),
  poe_in: PoeStateSchema.nullable().optional(),
  // The lower of the two ends' speeds (#726); null = one is not recorded.
  link_speed: z.enum(PORT_SPEEDS).nullable().optional(),
  uplink: UplinkSchema.nullable().optional(),
  // What its cable goes through, from this port outwards (#749), and the
  // injector on it that powers this end.
  path: pathSteps,
  poe_injector: PoeInjectorSchema.nullable().optional(),
});
export type OverviewPort = z.infer<typeof OverviewPortSchema>;

/** An access point on the way of a wireless uplink (#580). */
const AirHopSchema = z.object({ id: z.string().uuid(), name: z.string(), model: z.string().nullable() });

const CloudRefSchema = z.object({ id: z.string().uuid(), name: z.string() });

// A subnet of a cloud site (#717): the virtual network it is recorded in and
// what it goes out through. No `way_out` and `no_way_out` off =
// not recorded.
export const CloudSubnetSchema = z.object({
  id: z.string().uuid(),
  subnet: z.string(),
  vlan: z.number().int().nullable(),
  description: z.string().nullable(),
  cloud_network: CloudRefSchema.nullable(),
  way_out: CloudRefSchema.extend({ kind: z.enum(APPLIANCE_KINDS) }).nullable(),
  no_way_out: z.boolean(),
});
export type CloudSubnet = z.infer<typeof CloudSubnetSchema>;

export const ApplianceOverviewSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(APPLIANCE_KINDS),
  name: z.string(),
  model: z.string().nullable(),
  description: z.string().nullable(),
  site_id: z.string().uuid(),
  management_ip: z.string().nullable(),
  management_mac: z.string().nullable(),
  management_network: z
    .object({ id: z.string().uuid(), subnet: z.string(), vlan: z.number().int().nullable(), description: z.string().nullable() })
    .nullable(),
  // The management address is its network's recorded gateway (#624).
  management_gateway: z.boolean().default(false),
  // Its addresses besides the management one (#624), one network each or more.
  addresses: z
    .array(
      z.object({
        network: z.object({
          id: z.string().uuid(),
          subnet: z.string(),
          vlan: z.number().int().nullable(),
          description: z.string().nullable(),
        }),
        ip: z.string(),
        port_id: z.string().uuid().nullable(),
        gateway: z.boolean(),
      }),
    )
    .default([]),
  // False = unmanaged (#529): no management address expected. `catch`: older backend.
  managed: z.boolean().catch(true),
  // A virtual router or switch: the nodes it may run on, the current one
  // (null = unknown), their cluster, and the other router appliances
  // recorded on the same VIP. Defaults: an offline copy from before them.
  virtual: z.boolean().default(false),
  // A router that broadcasts Wi-Fi itself (#630).
  integrated_ap: z.boolean().default(false),
  parent_host_ids: z.array(z.string().uuid()).default([]),
  parent_host_id: z.string().uuid().nullable().default(null),
  _withheld: z.array(z.string()).optional(),
  parents: z.array(z.object({ id: z.string().uuid(), hostname: z.string() })).default([]),
  cluster: z.object({ id: z.string().uuid(), name: z.string() }).nullable().default(null),
  pair: z.array(z.object({ id: z.string().uuid(), name: z.string() })).default([]),
  // What an access point needs over its uplink (#583).
  poe_needed: PoeNeedSchema.nullable().optional(),
  external_source: z.string().nullable(),
  external_id: z.string().nullable(),
  panel_layout: PanelLayoutSchema.nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  wifis: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
  // The recorded Wi-Fi clients (#204) of an AP, or of a router with an
  // integrated one (#630): pinned to it, or roaming on a Wi-Fi it broadcasts.
  // Empty for every other.
  wifi_clients: z.array(
    z.object({
      wifi_id: z.string().uuid(),
      ssid: z.string(),
      pinned: z.boolean(),
      host_id: z.string().uuid(),
      hostname: z.string(),
      interface_id: z.string().uuid(),
      interface: z.string(),
      ip: z.string().nullable(),
      addressing: AddressingSchema,
    })
  ),
  // Over the air (#580): the access points this one goes through, its own
  // uplink first; what the last one is cabled to; the ones uplinked to this
  // one, each with those behind it. Defaults: an older backend.
  wireless_path: z.array(AirHopSchema).default([]),
  wireless_path_peer: PortPeerSchema.nullable().default(null),
  wireless_aps: z
    .array(AirHopSchema.extend({ then: z.array(z.object({ id: z.string().uuid(), name: z.string() })) }))
    .default([]),
  ports: z.array(OverviewPortSchema),
  bonds: z.array(
    z.object({ id: z.string().uuid(), name: z.string(), mode: z.string(), member_ids: z.array(z.string().uuid()) })
  ),
  // The addresses listed with its lines (#610).
  public_addresses: publicAddressRows,
  // A cloud component's (#717): a virtual network's ranges and subnets, the
  // virtual network the others belong to, the subnets that go out through it
  // (a router's too), a VPN gateway's tunnels. Defaults: an older copy.
  ranges: z.array(z.string()).nullable().default(null),
  cloud_network: CloudRefSchema.nullable().default(null),
  subnets: z.array(CloudSubnetSchema).default([]),
  way_out_of: z.array(CloudSubnetSchema).default([]),
  tunnels: z
    .array(
      z.object({
        vpn_id: z.string().uuid(),
        site_id: z.string().uuid(),
        site_name: z.string(),
        local_ip: z.string(),
        peer_ip: z.string(),
      }),
    )
    .default([]),
});
export type ApplianceOverview = z.infer<typeof ApplianceOverviewSchema>;

// An end at a site this access doesn't see is null (#742), here and below.
export const ApplianceLinkSchema = z.object({
  id: z.string().uuid(),
  port_id: z.string().uuid().nullable(),
  peer_port_id: z.string().uuid().nullable().optional(),
  peer_interface_id: z.string().uuid().nullable().optional(),
});

// Host-to-host physical link: a cable directly between two host interfaces.
export const HostLinkSchema = z.object({
  id: z.string().uuid(),
  interface_a_id: z.string().uuid().nullable(),
  interface_b_id: z.string().uuid().nullable(),
  user_id: z.string().uuid().nullable().optional(),
  tenant_id: tenantIdField,
  created_by_token_id: z.string().uuid().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

// A VM interface attached to a bridge interface on a parent node (#75).
export const InterfaceBridgeSchema = z.object({
  id: z.string().uuid(),
  vm_interface_id: z.string().uuid(),
  bridge_interface_id: z.string().uuid(),
  user_id: z.string().uuid().nullable().optional(),
  tenant_id: tenantIdField,
  created_by_token_id: z.string().uuid().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const NetworkApplianceSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(APPLIANCE_KINDS),
  name: z.string(),
  model: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  management_ip: z.string().nullable().optional(),
  management_mac: z.string().nullable().optional(),
  management_network_id: z.string().uuid().nullable().optional(),
  // Its addresses besides the management one (#624).
  addresses: z
    .array(z.object({ network_id: z.string().uuid(), ip: z.string(), port_id: z.string().uuid().nullable() }))
    .default([]),
  managed: z.boolean().catch(true),
  virtual: z.boolean().default(false),
  integrated_ap: z.boolean().default(false),
  parent_host_ids: z.array(z.string().uuid()).default([]),
  parent_host_id: z.string().uuid().nullable().default(null),
  poe_needed: PoeNeedSchema.nullable().optional(),
  // The access point it is uplinked to over the air (#580).
  wireless_uplink_id: z.string().uuid().nullable().optional(),
  site_id: z.string().uuid(),
  user_id: z.string().uuid().nullable().optional(),
  tenant_id: tenantIdField,
  wifi_ids: z.array(z.string().uuid()).default([]),
  ports: z.array(AppliancePortSchema).default([]),
  links: z.array(ApplianceLinkSchema).default([]),
  created_at: z.string(),
  updated_at: z.string(),
  // Set when an integration owns this row (omada, netbird): edits made by
  // hand are overwritten on its next cycle, so the UI says so.
  external_source: z.string().nullable().optional(),
  external_id: z.string().nullable().optional(),
  panel_layout: PanelLayoutSchema.nullable().optional(),
  ranges: z.array(z.string()).nullable().default(null),
  cloud_network_id: z.string().uuid().nullable().default(null),
  public_addresses: z.array(z.string()).default([]),
  way_out_network_ids: z.array(z.string().uuid()).default([]),
  subnet_ids: z.array(z.string().uuid()).default([]),
});

const AppliancePortDefaultsSchema = z.object({
  speed: z.enum(PORT_SPEEDS).optional().nullable(),
  media: z.enum(PORT_MEDIA).optional().nullable(),
  poe: z.boolean().optional().nullable(),
  poe_standard: z.enum(POE_STANDARDS).optional().nullable(),
});

// An address besides the management one (#624). `record_as_gateway` writes it
// as its network's gateway in the same save, only when that has none.
const ApplianceAddressWriteSchema = z.object({
  network_id: z.string().uuid(),
  ip: z.string().max(45),
  port_id: z.string().uuid().optional().nullable(),
  record_as_gateway: z.boolean().optional(),
});

export const ApplianceCreateSchema = z.object({
  kind: z.enum(APPLIANCE_KINDS),
  name: z.string().min(1, { error: () => i18n.t("validation:nameRequired") }).max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }),
  model: z.string().max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }).optional().nullable(),
  description: z.string().max(500, { error: () => i18n.t("validation:maxChars", { n: 500 }) }).optional().nullable(),
  // v4/v6 accepted server-side; keep the client lenient and let the backend
  // surface a precise 422 if it's malformed.
  management_ip: z.string().max(45).optional().nullable(),
  management_mac: z
    .union([z.string().regex(macRegex, { error: () => i18n.t("validation:mac") }), z.literal("")])
    .optional()
    .nullable(),
  management_network_id: z.string().uuid().optional().nullable(),
  management_record_as_gateway: z.boolean().optional(),
  // Replaces the whole set; omitted keeps it.
  addresses: z.array(ApplianceAddressWriteSchema).optional(),
  managed: z.boolean().optional(),
  virtual: z.boolean().optional(),
  // Routers only, never a virtual one (#630); omitted on an update = as it is.
  integrated_ap: z.boolean().optional(),
  parent_host_ids: z.array(z.string().uuid()).optional(),
  parent_host_id: z.string().uuid().optional().nullable(),
  poe_needed: PoeNeedSchema.optional().nullable(),
  site_id: z.string().uuid({ error: () => i18n.t("validation:siteRequired") }),
  wifi_ids: z.array(z.string().uuid()).default([]),
  port_count: z.number().int().min(1).max(1024).optional().nullable(),
  port_defaults: AppliancePortDefaultsSchema.optional().nullable(),
  // A cloud component's (#717). Lists replace the set, omitted keeps it.
  ranges: z.array(z.string()).optional(),
  cloud_network_id: z.string().uuid().optional().nullable(),
  public_addresses: z.array(z.string()).optional(),
  way_out_network_ids: z.array(z.string().uuid()).optional(),
  subnet_ids: z.array(z.string().uuid()).optional(),
});

export const ApplianceUpdateSchema = z.object({
  // Null = no wireless uplink; omitted = as it is (#580).
  wireless_uplink_id: z.string().uuid().optional().nullable(),
  name: z.string().min(1).max(120).optional(),
  model: z.string().max(120).optional().nullable(),
  description: z.string().max(500).optional().nullable(),
  site_id: z.string().uuid().optional(),
  management_ip: z.string().max(45).optional().nullable(),
  management_mac: z
    .union([z.string().regex(macRegex, { error: () => i18n.t("validation:mac") }), z.literal("")])
    .optional()
    .nullable(),
  management_network_id: z.string().uuid().optional().nullable(),
  management_record_as_gateway: z.boolean().optional(),
  // Replaces the whole set; omitted keeps it.
  addresses: z.array(ApplianceAddressWriteSchema).optional(),
  managed: z.boolean().optional(),
  virtual: z.boolean().optional(),
  // Routers only, never a virtual one (#630); omitted on an update = as it is.
  integrated_ap: z.boolean().optional(),
  parent_host_ids: z.array(z.string().uuid()).optional(),
  parent_host_id: z.string().uuid().optional().nullable(),
  poe_needed: PoeNeedSchema.optional().nullable(),
  wifi_ids: z.array(z.string().uuid()).optional(),
  panel_layout: PanelLayoutSchema.optional().nullable(),
  ranges: z.array(z.string()).optional(),
  cloud_network_id: z.string().uuid().optional().nullable(),
  public_addresses: z.array(z.string()).optional(),
  way_out_network_ids: z.array(z.string().uuid()).optional(),
  subnet_ids: z.array(z.string().uuid()).optional(),
});

// PUT /api/appliances/{id}/panel (#177): the layout AND the ports it draws,
// in one transaction — numbers in a block with no port yet are created with
// the `range_defaults` entry holding them (#192), else `port_defaults`; ports
// outside every block are deleted. null = the default drawing, which touches
// no port.
export const AppliancePanelUpdateSchema = z.object({
  panel_layout: PanelLayoutSchema.nullable(),
  port_defaults: AppliancePortDefaultsSchema.optional().nullable(),
  range_defaults: z
    .array(AppliancePortDefaultsSchema.extend({ first: z.number().int(), last: z.number().int() }))
    .optional(),
  // The final number of every port the editor moved (#512), applied first.
  port_numbers: z.array(z.object({ port_id: z.string().uuid(), number: z.number().int() })).optional(),
  // What the port at each FINAL place prints (#519), applied last; it names
  // the ports this save creates too. Unlisted ports keep theirs.
  printed_numbers: z
    .array(z.object({ number: z.number().int(), printed_number: z.number().int().nullable(), number_prefix: z.string() }))
    .optional(),
});
export type AppliancePanelUpdate = z.infer<typeof AppliancePanelUpdateSchema>;

export type NetworkAppliance = z.infer<typeof NetworkApplianceSchema>;
export type AppliancePort = z.infer<typeof AppliancePortSchema>;
export type ApplianceLink = z.infer<typeof ApplianceLinkSchema>;
export type HostLink = z.infer<typeof HostLinkSchema>;
export type InterfaceBridge = z.infer<typeof InterfaceBridgeSchema>;
export type ApplianceCreate = z.infer<typeof ApplianceCreateSchema>;
export type ApplianceUpdate = z.infer<typeof ApplianceUpdateSchema>;

// =====================================================================
// BOND (link aggregation / LAG)
// =====================================================================

export const BOND_MODES = ["lacp", "static", "active-backup"] as const;
export type BondMode = (typeof BOND_MODES)[number];

export const BondSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  mode: z.enum(BOND_MODES),
  appliance_id: z.string().uuid().nullable().optional(),
  host_id: z.string().uuid().nullable().optional(),
  user_id: z.string().uuid().nullable().optional(),
  tenant_id: tenantIdField,
  // In bond order: first = primary (active-backup) / first to pair when
  // cabling bond to bond.
  member_ids: z.array(z.string().uuid()).default([]),
  // Host bonds: the device interface (`bond0`) and its network + IP,
  // denormalised from it. All null on appliance bonds.
  interface_id: z.string().uuid().nullable().optional(),
  network_id: z.string().uuid().nullable().optional(),
  ip: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

// Host bonds only (422 on an appliance bond): where the bond's device
// interface sits. Same rules as an interface: an IP needs a network.
const bondPlacementFields = {
  network_id: z.string().uuid().nullable().optional(),
  ip: z.string().nullable().optional(),
};

export const BondCreateSchema = z.object({
  name: z.string().min(1, { error: () => i18n.t("validation:nameRequired") }).max(120, { error: () => i18n.t("validation:maxChars", { n: 120 }) }),
  mode: z.enum(BOND_MODES),
  appliance_id: z.string().uuid().optional().nullable(),
  host_id: z.string().uuid().optional().nullable(),
  member_ids: z.array(z.string().uuid()).default([]),
  ...bondPlacementFields,
});

export const BondUpdateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  mode: z.enum(BOND_MODES).optional(),
  member_ids: z.array(z.string().uuid()).optional(),
  ...bondPlacementFields,
});

export type Bond = z.infer<typeof BondSchema>;
export type BondCreate = z.infer<typeof BondCreateSchema>;
export type BondUpdate = z.infer<typeof BondUpdateSchema>;

// =====================================================================
// HOST OVERVIEW (read model: GET /api/hosts/overview[?host_id=])
// =====================================================================
//
// One aggregated row per host: what the hosts list, the inline panel and the
// detail page render. Every key is always present — `null` when not
// applicable — so these are nullable, never optional (same contract as
// /networks/{id}/addresses). Declared after the INTERFACE, APPLIANCE and
// BOND sections because it reuses their enums (module-level consts).

export const RefSchema = z.object({ id: z.string().uuid(), name: z.string() });
export type Ref = z.infer<typeof RefSchema>;

export const HostOverviewNetworkSchema = z.object({
  id: z.string().uuid(),
  subnet: z.string(),
  vlan: z.number().int().nullable(),
  description: z.string().nullable(),
  // Null for a mesh network (#343).
  site_id: z.string().uuid().nullable(),
});
export type HostOverviewNetwork = z.infer<typeof HostOverviewNetworkSchema>;

// Where an interface's cable lands. One flat shape for both ends: the
// appliance_* / port_* keys are set for `kind: "appliance"`, the host_id /
// hostname / interface_* keys for `kind: "host"`, the others are null.
export const CabledToSchema = z.object({
  kind: z.enum(["appliance", "host"]),
  appliance_id: z.string().uuid().nullable(),
  appliance_name: z.string().nullable(),
  appliance_kind: z.enum(APPLIANCE_KINDS).nullable(),
  port_number: z.number().int().nullable(),
  port_label: z.string().nullable(),
  port_role: z.enum(PORT_ROLES).nullable(),
  // What the port's name needs (#519); optional for an offline copy from
  // before it.
  port_printed_number: z.number().int().nullable().optional(),
  port_number_prefix: z.string().nullable().optional(),
  port_media: z.string().nullable().optional(),
  port_unnumbered_index: z.number().int().nullable().optional(),
  // The PoE the port supplies (#583); optional for an offline copy.
  port_poe: z.boolean().nullable().optional(),
  port_poe_standard: z.enum(POE_STANDARDS).nullable().optional(),
  // The far port's or interface's type and speed (#726); optional likewise.
  media: z.enum(PORT_MEDIA).nullable().optional(),
  speed: z.enum(PORT_SPEEDS).nullable().optional(),
  host_id: z.string().uuid().nullable(),
  hostname: z.string().nullable(),
  interface_id: z.string().uuid().nullable(),
  interface: z.string().nullable(),
});
export type CabledTo = z.infer<typeof CabledToSchema>;

// An interface on a Wi-Fi instead of a cable (#204), and the APs it joins
// (#363); none = through any AP broadcasting it.
const InterfaceWifiSchema = z.object({
  wifi_id: z.string().uuid(),
  ssid: z.string(),
  aps: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
});

// A VM interface's attachment to a bridge interface on one of its nodes.
const HostOverviewBridgeSchema = z.object({
  bridge_interface_id: z.string().uuid(),
  host_id: z.string().uuid(),
  hostname: z.string(),
  interface: z.string(),
});

export const HostOverviewInterfaceSchema = z.object({
  id: z.string().uuid(),
  // The recorded name, null when the device exposes none (#201); `label` is
  // what to call it on screen — the backend's `interface_label`.
  name: z.string().nullable(),
  label: z.string(),
  ip: z.string().nullable(),
  mac: z.string().nullable(),
  addressing: AddressingSchema,
  tagged: z.boolean(),
  // What it needs, and how its port powers it (#583).
  poe_needed: PoeNeedSchema.nullable().optional(),
  poe_in: PoeStateSchema.nullable().optional(),
  // Its port's type, what it runs at, and the lower of its cable's two ends
  // (#726).
  media: z.enum(INTERFACE_MEDIA).nullable().optional(),
  speed: z.enum(PORT_SPEEDS).nullable().optional(),
  link_speed: z.enum(PORT_SPEEDS).nullable().optional(),
  network: HostOverviewNetworkSchema.nullable(),
  bond_id: z.string().uuid().nullable(),
  represents_bond_id: z.string().uuid().nullable(),
  bridged_to_interface_id: z.string().uuid().nullable(),
  cabled_to: CabledToSchema.nullable(),
  // What its cable goes through, from this interface outwards (#749), and the
  // injector on it that powers this end.
  path: pathSteps,
  poe_injector: PoeInjectorSchema.nullable().optional(),
  _withheld: z.array(z.string()).optional(),
  wifi: InterfaceWifiSchema.nullable(),
  bridges: z.array(HostOverviewBridgeSchema),
  // The Internet line it is on.
  uplink: UplinkSchema.nullable().default(null),
  // The public addresses it has (#610), next to its own IP.
  public_addresses: z.array(z.string()).default([]),
});
export type HostOverviewInterface = z.infer<typeof HostOverviewInterfaceSchema>;

export const HostOverviewBondSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  mode: z.enum(BOND_MODES),
  // In bond order: first = primary (active-backup).
  member_ids: z.array(z.string().uuid()),
  interface_id: z.string().uuid().nullable(),
});
export type HostOverviewBond = z.infer<typeof HostOverviewBondSchema>;

// How to connect to a host, made by the backend (`ssh_options.py`): never put a
// command together here.
export const SSH_UNAVAILABLE = ["no_options", "no_address", "options_invalid", "user_only_in_file"] as const;
const SshConnectSchema = z.object({
  command: z.string().nullable(),
  url: z.string().nullable(),
  // Why there is no command.
  unavailable: z.enum(SSH_UNAVAILABLE).nullable(),
});
export type SshConnectInfo = z.infer<typeof SshConnectSchema>;

export const HostOverviewSchema = z.object({
  id: z.string().uuid(),
  hostname: z.string(),
  description: z.string().nullable(),
  kind: z.enum(HOST_KINDS),
  role: z.enum(HOST_ROLES).nullable(),
  // Both with a default for an offline copy saved before #618.
  ssh_options: z.string().nullable().default(null),
  ssh: SshConnectSchema.default({ command: null, url: null, unavailable: "no_options" }),
  external_source: z.string().nullable(),
  external_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  // Derived from the interfaces' networks (derive_host_sites): null when the
  // host has no voting interface or they span several sites.
  site_id: z.string().uuid().nullable(),
  // Membership (Host.cluster_id).
  cluster: RefSchema.nullable(),
  // VM only: the cluster its eligible nodes belong to.
  derived_cluster: RefSchema.nullable(),
  labels: z.array(RefSchema),
  // Current node; null under HA when it is unknown.
  parent_host_id: z.string().uuid().nullable(),
  // Eligible placement set (includes parent_host_id when set).
  parent_host_ids: z.array(z.string().uuid()),
  // Physical only: VMs whose eligible set contains this host, by hostname.
  guest_ids: z.array(z.string().uuid()),
  _withheld: z.array(z.string()).optional(),
  interfaces: z.array(HostOverviewInterfaceSchema),
  bonds: z.array(HostOverviewBondSchema),
  // The addresses listed with its own lines and the ones its interfaces have (#610).
  public_addresses: publicAddressRows,
  // The virtual appliances that may run on this node; `current` = known to.
  appliances: z
    .array(
      z.object({
        id: z.string().uuid(),
        name: z.string(),
        kind: z.enum(APPLIANCE_KINDS),
        current: z.boolean(),
      }),
    )
    .default([]),
});
export type HostOverview = z.infer<typeof HostOverviewSchema>;

// =====================================================================
// SITE OVERVIEW (read model: GET /api/sites/overview[?site_id=])
// =====================================================================
//
// One aggregated row per site for the cards and the detail (spec §2.1).
// Every key is always present (`null` / `[]` / `0` when not applicable), so
// nullable, never optional — same contract as the host overview.

const SiteOverviewClusterSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  // Members of the cluster whose derived site is this one.
  hosts: z.number().int(),
  // VMs placed on those members (derived from host_parent, never stored).
  guests: z.number().int(),
});

const SiteOverviewAppliancesSchema = z.object({
  router: z.number().int(),
  switch: z.number().int(),
  ap: z.number().int(),
});

// A SiteVpn oriented from this site: `local_ip` is this site's end. No state
// (the model has none).
export const SiteOverviewVpnSchema = z.object({
  id: z.string().uuid(),
  name: z.string().nullable(),
  // Null: at a site this access doesn't see (#742).
  peer_site_id: z.string().uuid().nullable(),
  local_ip: z.string(),
  peer_ip: z.string().nullable(),
});
export type SiteOverviewVpn = z.infer<typeof SiteOverviewVpnSchema>;

export const OVERLAY_ROUTE_STATES = ["up", "degraded", "down"] as const;
export type OverlayRouteState = (typeof OVERLAY_ROUTE_STATES)[number];

// Enabled routes advertised at this site, grouped by (overlay, subnet).
// `state` / `redundant` are derived server-side from the router members,
// never stored. `network_id` is set only on an exact CIDR match.
export const SiteOverviewOverlayRouteSchema = z.object({
  overlay_id: z.string().uuid(),
  overlay_name: z.string(),
  provider: z.string(),
  subnet: z.string(),
  network_id: z.string().uuid().nullable(),
  // null = not tracked: none of the routers reports (#343 M5).
  state: z.enum(OVERLAY_ROUTE_STATES).nullable(),
  redundant: z.boolean(),
  peer_site_ids: z.array(z.string().uuid()),
});
export type SiteOverviewOverlayRoute = z.infer<typeof SiteOverviewOverlayRouteSchema>;

// A site's part of a mesh (#343): GET /api/overlays/{id}/sites rows and the
// PUT's answer. `state` null = not tracked (no router reports).
export const MeshRouterSchema = z.object({
  member_id: z.string().uuid(),
  // A host or an appliance (#401), never both; `hostname` is either's name.
  host_id: z.string().uuid().nullable(),
  appliance_id: z.string().uuid().nullable().optional(),
  hostname: z.string(),
  // Null while a host router has no interface on the mesh network yet, and
  // always for an appliance (its `ip` is its member address).
  interface_id: z.string().uuid().nullable(),
  interface_label: z.string().nullable(),
  ip: z.string().nullable(),
});
export type MeshRouter = z.infer<typeof MeshRouterSchema>;

export const MeshEntrySchema = z.object({
  name: z.string().nullable(),
  subnets: z.array(z.string()),
  network_ids: z.array(z.string().uuid()),
  // Which of the site's routers advertise it (`member_id`).
  router_member_ids: z.array(z.string().uuid()).optional(),
  state: z.enum(OVERLAY_ROUTE_STATES).nullable(),
  redundant: z.boolean(),
});
export type MeshEntry = z.infer<typeof MeshEntrySchema>;

export const MeshSiteSchema = z.object({
  overlay_id: z.string().uuid(),
  site_id: z.string().uuid(),
  routers: z.array(MeshRouterSchema),
  entries: z.array(MeshEntrySchema),
  peer_site_ids: z.array(z.string().uuid()),
  state: z.enum(OVERLAY_ROUTE_STATES).nullable(),
});
export type MeshSite = z.infer<typeof MeshSiteSchema>;

// The site overview's row: the site's part plus what the Links section shows
// of the overlay itself.
export const SiteMeshSchema = MeshSiteSchema.extend({
  name: z.string(),
  provider: z.string(),
  subnet: z.string().nullable(),
  network_id: z.string().uuid().nullable(),
  external_source: z.string().nullable(),
});
export type SiteMesh = z.infer<typeof SiteMeshSchema>;

// PUT /api/overlays/{id}/sites/{site_id}: a host router with an existing
// interface on the mesh network OR a new one to create, or an appliance
// router with its address on the mesh (#401).
export type MeshRouterIn =
  | { host_id: string; interface_id: string }
  | { host_id: string; interface: { name: string; ip: string } }
  | { appliance_id: string; ip: string };
export type MeshEntryIn = { name?: string | null; subnet: string };
export type MeshSiteIn = { routers: MeshRouterIn[]; entries: MeshEntryIn[] };

export const SiteOverviewSchema = z.object({
  site_id: z.string().uuid(),
  // Network aggregates, from the same network_allocation() as
  // /api/networks/usage.
  networks: z.number().int(),
  networks_full: z.number().int(),
  usable: z.number().int(),
  // Σ used (#163): static allocations + DHCP clients capped at each pool.
  allocated: z.number().int(),
  dhcp_pool: z.number().int(),
  dhcp_clients: z.number().int(),
  // Σ leases the pools can still hand out.
  dhcp_free: z.number().int(),
  free: z.number().int(),
  // Hosts whose derived site is this one (Unplaced hosts count nowhere).
  hosts: z.number().int(),
  physical: z.number().int(),
  virtual: z.number().int(),
  clusters: z.array(SiteOverviewClusterSchema),
  appliances: SiteOverviewAppliancesSchema,
  vpns: z.array(SiteOverviewVpnSchema),
  overlay_routes: z.array(SiteOverviewOverlayRouteSchema),
  meshes: z.array(SiteMeshSchema),
  // Its Internet lines (#361), primary first. `reported`: the agent's address
  // is this line's (true), another's (false), or nothing tells (null).
  uplinks: z.array(
    z.preprocess(withAddressList, UplinkWriteSchema.extend({
      // Null only in an answer older than #610.
      id: z.string().uuid().nullable().default(null),
      // On a router's WAN port…
      appliance_id: z.string().uuid().nullable(),
      appliance_name: z.string().nullable(),
      port_id: z.string().uuid().nullable(),
      port_number: z.number().int().nullable(),
      port_label: z.string().nullable(),
      port_media: z.string().nullable(),
      printed_number: z.number().int().nullable().optional(),
      number_prefix: z.string().nullable().optional(),
      unnumbered_index: z.number().int().nullable().optional(),
      // …or on a host's interface. `shared_with`: the other router appliances
      // recorded on the same VIP (a pair, one line).
      host_id: z.string().uuid().nullable().default(null),
      hostname: z.string().nullable().default(null),
      interface_id: z.string().uuid().nullable().default(null),
      interface_label: z.string().nullable().default(null),
      // `catch`: an older answer named hosts here.
      shared_with: z.array(z.object({ appliance_id: z.string().uuid(), name: z.string() })).catch([]),
      // From the port or the interface towards the provider (#749).
      path: pathSteps,
      reported: z.boolean().nullable(),
    })),
  ),
  // Its public addresses (#610): the one to show where there is room for one,
  // how many more there are at the top level, and the whole list.
  main_public_address: z.string().nullable().default(null),
  more_public_addresses: z.number().int().default(0),
  public_addresses: publicAddressRows,
  // A cloud site's subnets (#717); empty elsewhere.
  subnets: z.array(CloudSubnetSchema).default([]),
  // What the agent reports; `covered` = a row of the list already says it.
  detected: z
    .object({ address: z.string(), at: z.string().nullable(), covered: z.boolean() })
    .nullable()
    .default(null),
});
export type SiteOverview = z.infer<typeof SiteOverviewSchema>;
/** An Internet line of a site, as the overviews and the pages list it. */
export type SiteUplink = SiteOverview["uplinks"][number];

// =====================================================================
// AUDIT EVENT (read-only) — mirrors backend AuditEventRead
// =====================================================================

export const AUDIT_CATEGORIES = ["security", "application"] as const;

export const AuditEventSchema = z.object({
  id: z.string().uuid(),
  created_at: z.string(),
  category: z.string(),
  action: z.string(),
  tenant_id: z.string().uuid().nullable().optional(),
  actor_user_id: z.string().uuid().nullable().optional(),
  actor_token_id: z.string().uuid().nullable().optional(),
  actor_label: z.string(),
  target_type: z.string().nullable().optional(),
  target_id: z.string().nullable().optional(),
  target_label: z.string().nullable().optional(),
  status: z.number().int().nullable().optional(),
  method: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  ip: z.string().nullable().optional(),
  request_id: z.string().nullable().optional(),
  // Free-form structured extras; passthrough (we only display it).
  event_metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});

export type AuditEvent = z.infer<typeof AuditEventSchema>;

// How many of each collection the workspace holds (#751).
export const CountsSchema = z.object({
  sites: z.number().int(),
  networks: z.number().int(), // without the ranges of the mesh VPNs
  hosts: z.number().int(),
  appliances: z.number().int(),
  vips: z.number().int(),
  clusters: z.number().int(),
  wifis: z.number().int(),
  labels: z.number().int(),
  in_line_devices: z.number().int().optional(), // not in a copy older than #749
});

export type Counts = z.infer<typeof CountsSchema>;

// One row of the global search (#752), from the API or from `lib/search.ts`:
// facts, the palette words them.
export const SearchHitSchema = z.object({
  kind: z.enum(["site", "network", "host", "appliance", "vip", "cluster", "wifi", "label", "in-line-device"]),
  id: z.string().uuid(),
  name: z.string(),
  emoji: z.string().optional(),
  type: z.string().optional(), // a host's, an appliance's or an in-line device's kind
  // Why an address found it: `machine` = it has it as a public one.
  found: z.enum(["network", "machine", "line", "free", "reported"]).optional(),
  address: z.string().optional(),
  mac: z.string().optional(),
  interface: z.string().optional(),
  description: z.string().optional(),
  model: z.string().optional(),
  security: z.string().optional(),
  band: z.string().optional(),
  vlan: z.number().int().optional(),
  gateway: z.string().optional(),
  // Only for a subnet the workspace has more than once (#724).
  place: z
    .object({
      site: z.string().optional(),
      cloud_network: z.string().optional(),
      mesh: z.boolean().optional(),
      overlay: z.string().optional(),
    })
    .optional(),
  subnets: z.array(z.object({ subnet: z.string(), cloud_network: z.string().optional() })).optional(),
  line: z.object({ carrier: z.string().optional(), kind: z.enum(UPLINK_KINDS) }).optional(),
  site: z.string().optional(),
});

export type SearchHit = z.infer<typeof SearchHitSchema>;

export const SearchAnswerSchema = z.object({
  address: z.string().optional(), // the whole address that was typed, as the API writes it
  hits: z.array(SearchHitSchema),
});

export type SearchAnswer = z.infer<typeof SearchAnswerSchema>;

// One row of a form's picker (#752): what a field may be set to, from the API.
const ChoicePortSchema = z.object({
  number: z.number().int(),
  label: z.string().optional(),
  printed_number: z.number().int().optional(),
  number_prefix: z.string().optional(),
  media: z.enum(PORT_MEDIA).optional(),
  unnumbered_index: z.number().int().optional(),
});

export const ChoiceSchema = z.object({
  kind: z.enum(["host", "interface", "appliance", "port", "vip", "bond"]),
  id: z.string().uuid(),
  name: z.string(), // "" for a port: `port` names it
  type: z.string().optional(), // a host's or an appliance's kind, a bond's mode
  // The machine an interface, a port or a bond is on.
  owner: z.string().optional(),
  owner_id: z.string().uuid().optional(),
  owner_type: z.string().optional(),
  role: z.string().optional(), // a host's
  description: z.string().optional(),
  model: z.string().optional(),
  cluster: z.string().optional(),
  cluster_id: z.string().uuid().optional(),
  // A host's own one on the network asked about.
  interface: z.string().optional(),
  interface_id: z.string().uuid().optional(),
  address: z.string().optional(),
  addressing: AddressingSchema.optional(),
  subnet: z.string().optional(),
  place: SearchHitSchema.shape.place,
  site: z.string().optional(),
  site_id: z.string().uuid().optional(),
  media: z.enum(PORT_MEDIA).optional(),
  speed: z.enum(PORT_SPEEDS).optional(),
  other: z.boolean().optional(), // it doesn't take the plug of the end asked about
  hidden: z.boolean().optional(), // its address is where this access can't see
  port: ChoicePortSchema.optional(),
  members: z.array(z.object({ media: z.enum(PORT_MEDIA).optional(), speed: z.enum(PORT_SPEEDS).optional() })).optional(),
  // How an access point reaches the network: over the air `through` others,
  // and the cable at the end.
  uplink: z
    .object({
      through: z.array(z.string()),
      owner: z.string().optional(),
      owner_type: z.string().optional(),
      port: ChoicePortSchema.optional(),
      interface: z.string().optional(),
      hidden: z.boolean().optional(),
    })
    .optional(),
});

export type Choice = z.infer<typeof ChoiceSchema>;

export const ChoicesAnswerSchema = z.object({
  choices: z.array(ChoiceSchema),
  chosen: z.array(ChoiceSchema), // the ids the form has already, whatever they are
});

export type ChoicesAnswer = z.infer<typeof ChoicesAnswerSchema>;
