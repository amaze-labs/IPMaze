import { isCloudKind } from "@/lib/cloud";
import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2, Waypoints, Router, Network as NetworkIcon } from "lucide-react";
import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/api/client";
import { useTranslation } from "react-i18next";
import type {
  MeshEntryIn,
  MeshRouterIn,
  Network,
  NetworkAddress,
  Overlay,
  OverlayTopology,
  Site,
  SiteMesh,
} from "@/api/schemas";
import { createOverlay, listOverlays, putMeshSite, updateOverlay } from "@/api/endpoints/overlays";
import { getNextIp, listNetworks } from "@/api/endpoints/networks";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { listAppliances } from "@/api/endpoints/appliances";
import { getSiteOverview, siteOverviewKey } from "@/api/endpoints/sites";
import { locale } from "@/i18n";
import { isTechnology, TECHNOLOGIES } from "@/lib/meshTechnologies";
import { isMeshNetwork, networkLabel } from "@/lib/networks";
import { intToIp, ipToInt, parseSubnet } from "@/lib/subnet";
import { useSiteAccess } from "@/auth/siteAccess";
import { chipClass } from "@/components/common/Chip";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { IpHint } from "@/components/networks/IpHint";
import { MeshTopologySelect } from "@/components/networks/MeshTopologySelect";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalColumns, ModalError, ModalFooter, ModalHeader, ModalSection } from "@/components/ui/Modal";

export interface MeshJoinModalProps {
  site: Site;
  /** This site's part of a mesh: Edit. Absent: Join. */
  mesh?: SiteMesh;
  isOpen: boolean;
  onClose(): void;
}

/** Every mesh write (join, edit, leave, a new mesh) changes the overview's
 *  `meshes` (under `["sites"]`), the peers' interfaces (`["hosts"]`), the
 *  mesh range's addresses (`["networks"]`) and the overlays. */
export function invalidateMeshes(queryClient: QueryClient) {
  for (const key of [["sites"], ["hosts"], ["networks"], ["overlays"]]) {
    queryClient.invalidateQueries({ queryKey: key });
  }
}

const NEW = "__new";
const DEFAULT_IFACE = "wt0";
/** An entry's name is a route name: the API caps it at 120 characters. */
const ENTRY_NAME_MAX = 120;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const isIpv4 = (s: string) => IPV4.test(s) && !Number.isNaN(ipToInt(s));
const isCidr = (s: string) => parseSubnet(s) !== null;

/** A new peer's interface on the mesh network, still to be created — or,
 *  for an appliance (#401), only its address (`name` unused). */
type NewIface = { name: string; ip: string };
/** A routing peer of the dialog, keyed `h:<host id>` or `a:<appliance id>`:
 *  a host gets an interface on the mesh, an appliance just an address. */
type Peer = { key: string; kind: "host" | "appliance"; id: string; name: string; description: string | null };
const hostKey = (id: string) => `h:${id}`;
const applianceKey = (id: string) => `a:${id}`;
const isApplianceKey = (key: string) => key.startsWith("a:");
const idOf = (key: string) => key.slice(2);
type Entry = { key: number; name: string; subnet: string };
/** A peer's interface already on the mesh network: shown, never re-created. */
type OnMesh = { id: string; label: string | null; ip: string | null };
/** What Save needs of the mesh: an overlay, or the Edit row's own facts. */
type Target = Pick<Overlay, "id"> & { network_id?: string | null; subnet?: string | null };

/**
 * `ip`, or the next address after it that nobody holds — in the dialog
 * (`taken`) or on the network (`used`) — inside the range; null when the
 * range runs out. next-ip only knows what is saved, so two new peers would
 * otherwise both be offered its one answer.
 */
function freeFrom(ip: string, subnet: string | null | undefined, taken: Set<string>): string | null {
  const p = subnet ? parseSubnet(subnet) : null;
  let n = ipToInt(ip);
  if (Number.isNaN(n)) return null;
  const end = p ? p.usableEndInt : 0xffffffff;
  while (taken.has(intToIp(n))) {
    n += 1;
    if (n > end) return null;
  }
  return intToIp(n);
}

/**
 * Join a mesh from a site, or edit the site's part of one (#343): the mesh
 * (a manual one in scope, or a new one with its name, technology and
 * range), the site's routing peers — a host with its interface on the mesh
 * network, the existing one when the host has it, else a new `wt0` with an
 * address from next-ip; or an appliance at the site (#401: the router
 * running the VPN server) with its address on the mesh — and the entries
 * the site exposes on it.
 *
 * Save writes the overlay first when it has to (a new mesh, a range for one
 * without it), then the site's part in ONE `PUT`. An API error is a toast
 * (#287); a mesh created before a failed `PUT` is kept and the dialog stays
 * on it, so the retry doesn't create a second one.
 */
export function MeshJoinModal({ site, mesh, isOpen, onClose }: MeshJoinModalProps) {
  const { t } = useTranslation(["sites", "common", "appliances"]);
  const queryClient = useQueryClient();
  const { canWriteAll } = useSiteAccess();
  const isEdit = !!mesh;

  const overlaysQ = useQuery({ queryKey: ["overlays"], queryFn: listOverlays, enabled: isOpen });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled: isOpen });
  const hostsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview, enabled: isOpen });
  const appliancesQ = useQuery({ queryKey: ["appliances"], queryFn: listAppliances, enabled: isOpen });
  // The site page's own cache: which meshes the site is already in.
  const overviewQ = useQuery({
    queryKey: siteOverviewKey(site.id),
    queryFn: () => getSiteOverview(site.id),
    enabled: isOpen && !isEdit,
  });

  const [choice, setChoice] = useState<string>("");
  const [name, setName] = useState("");
  const [provider, setProvider] = useState("");
  const [range, setRange] = useState("");
  const [topology, setTopology] = useState<OverlayTopology>("mesh");
  const [peerKeys, setPeerKeys] = useState<string[]>([]);
  const [newIfaces, setNewIfaces] = useState<Record<string, NewIface>>({});
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState<string | null>(null);
  // A mesh this dialog created: usable before the overlays refetch lands.
  const [created, setCreated] = useState<Overlay | undefined>(undefined);
  // Rows whose next-ip answered 409: the range has no address left (the
  // hint under that row's field, #287).
  const [fullIds, setFullIds] = useState<Record<string, boolean>>({});
  // host → mesh network next-ip was already asked for, so a row is
  // prefilled once per mesh, never again after the user clears it.
  const asked = useRef(new Map<string, string>());
  const entryKey = useRef(0);

  // Fresh on every open (Edit starts from the site's part as recorded) and
  // emptied on close, so nothing of one session leaks into the next. Only
  // on the transitions: a refetched `mesh` must not reset the form.
  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = isOpen && !wasOpen.current;
    const closing = !isOpen && wasOpen.current;
    wasOpen.current = isOpen;
    if (!opening && !closing) return;
    asked.current = new Map();
    setFullIds({});
    setCreated(undefined);
    setName("");
    setProvider("");
    setRange("");
    setTopology("mesh");
    setNewIfaces({});
    if (closing) {
      setChoice("");
      setPeerKeys([]);
      setEntries([]);
      setError(null);
      return;
    }
    setChoice(mesh?.overlay_id ?? "");
    const routers = mesh?.routers ?? [];
    setPeerKeys(routers.map((r) => (r.appliance_id ? applianceKey(r.appliance_id) : hostKey(r.host_id!))));
    // An appliance's address is its member's: edited in place, never re-created.
    setNewIfaces(
      Object.fromEntries(
        routers.filter((r) => r.appliance_id).map((r) => [applianceKey(r.appliance_id!), { name: "", ip: r.ip ?? "" }])
      )
    );
    setEntries(
      (mesh?.entries ?? []).flatMap((e) =>
        e.subnets.map((s) => ({ key: entryKey.current++, name: e.name ?? "", subnet: s }))
      )
    );
    setError(null);
  }, [isOpen]);

  const joined = useMemo(() => new Set((overviewQ.data?.meshes ?? []).map((m) => m.overlay_id)), [overviewQ.data]);
  // Manual meshes only: an integration's is its own (M7).
  const choices = useMemo(
    () =>
      (overlaysQ.data ?? [])
        .filter((o) => o.external_source == null && (canWriteAll || !!o.network_id) && (!joined.has(o.id) || o.id === mesh?.overlay_id))
        .sort((a, b) => a.name.localeCompare(b.name, locale(), { numeric: true })),
    [overlaysQ.data, joined, mesh, canWriteAll]
  );
  // The picked mesh: the overlays list, else the one this dialog just
  // created, else (Edit, overlays not loaded yet) what the row already says.
  const overlay: Target | undefined =
    (overlaysQ.data ?? []).find((o) => o.id === choice) ??
    (created?.id === choice ? created : undefined) ??
    (mesh && mesh.overlay_id === choice
      ? { id: mesh.overlay_id, network_id: mesh.network_id, subnet: mesh.subnet }
      : undefined);
  const isNew = choice === NEW;
  const meshNetId = isNew ? null : overlay?.network_id ?? null;
  const meshSubnet = isNew ? null : overlay?.subnet ?? null;
  const meshNet: Network | undefined = (networksQ.data ?? []).find((n) => n.id === meshNetId);
  // A new mesh, or one without a range yet: addresses come on Save.
  const needsRange = isNew || (!!overlay && !overlay.network_id);

  const siteHosts = useMemo(
    () =>
      (hostsQ.data ?? [])
        .filter((h) => h.site_id === site.id)
        .sort((a, b) => a.hostname.localeCompare(b.hostname, locale(), { numeric: true })),
    [hostsQ.data, site.id]
  );
  const hostById = useMemo(() => new Map((hostsQ.data ?? []).map((h) => [h.id, h])), [hostsQ.data]);
  const siteAppliances = useMemo(
    () =>
      (appliancesQ.data ?? [])
        // A component a provider runs is never a member (#717).
        .filter((a) => a.site_id === site.id && !isCloudKind(a.kind))
        .sort((a, b) => a.name.localeCompare(b.name, locale(), { numeric: true })),
    [appliancesQ.data, site.id]
  );
  const peers = useMemo<Peer[]>(
    () => [
      ...siteHosts.map((h) => ({ key: hostKey(h.id), kind: "host" as const, id: h.id, name: h.hostname, description: h.description ?? null })),
      ...siteAppliances.map((a) => ({
        key: applianceKey(a.id),
        kind: "appliance" as const,
        id: a.id,
        name: a.name,
        description: [t(`appliances:kind.${a.kind}`), a.model].filter(Boolean).join(" · "),
      })),
    ],
    [siteHosts, siteAppliances, t]
  );
  const peerByKey = useMemo(() => new Map(peers.map((p) => [p.key, p])), [peers]);
  /** A peer's name: the lists, else (Edit, lists not loaded) the row. */
  const peerName = (key: string) =>
    peerByKey.get(key)?.name ??
    mesh?.routers.find((r) => (r.appliance_id ? applianceKey(r.appliance_id) : hostKey(r.host_id!)) === key)?.hostname ??
    "—";

  /** The host's interface already on the mesh network, if it has one. An
   *  appliance has none: its address is edited in its row. */
  const onMesh = (key: string): OnMesh | null => {
    if (!meshNetId || isApplianceKey(key)) return null;
    const hostId = idOf(key);
    if (mesh && mesh.overlay_id === choice) {
      const r = mesh.routers.find((x) => x.host_id === hostId && x.interface_id);
      if (r?.interface_id) return { id: r.interface_id, label: r.interface_label, ip: r.ip };
    }
    const i = hostById.get(hostId)?.interfaces.find((x) => x.network?.id === meshNetId);
    return i ? { id: i.id, label: i.label, ip: i.ip } : null;
  };

  const siteNetworks = useMemo(
    () => (networksQ.data ?? []).filter((n) => n.site_id === site.id && !isMeshNetwork(n)),
    [networksQ.data, site.id]
  );

  // ---- next-ip prefill --------------------------------------------------
  const nextIp = useMutation({
    meta: { errorToast: false }, // its 409 IS the "range full" hint under the row (#287)
    mutationFn: (netId: string) => getNextIp(netId),
  });
  const prefill = async (key: string, netId: string, subnet: string) => {
    let ip: string;
    try {
      ip = (await nextIp.mutateAsync(netId)).ip;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setFullIds((prev) => ({ ...prev, [key]: true }));
      return;
    }
    const used = queryClient.getQueryData<NetworkAddress[]>(["networks", netId, "addresses"]) ?? [];
    setNewIfaces((prev) => {
      const row = prev[key] ?? { name: DEFAULT_IFACE, ip: "" };
      if (row.ip) return prev;
      const taken = new Set([...Object.values(prev).map((r) => r.ip.trim()), ...used.map((u) => u.ip)]);
      const free = freeFrom(ip, subnet, taken);
      if (!free) {
        setFullIds((f) => ({ ...f, [key]: true }));
        return prev;
      }
      return { ...prev, [key]: { ...row, ip: free } };
    });
  };

  // Every picked peer with a blank new row gets next-ip, once per mesh, one
  // after the other so each sees the last. Waits for the hosts overview:
  // before it, a host already on the mesh would look like a new row.
  useEffect(() => {
    if (!isOpen || !meshNetId || !meshSubnet || !hostsQ.data) return;
    const todo = peerKeys.filter(
      (id) => !onMesh(id) && !newIfaces[id]?.ip && asked.current.get(id) !== meshNetId
    );
    if (todo.length === 0) return;
    for (const id of todo) asked.current.set(id, meshNetId);
    void (async () => {
      for (const id of todo) await prefill(id, meshNetId, meshSubnet);
    })();
    // newIfaces is read, not watched: a row the user clears stays blank.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, meshNetId, meshSubnet, peerKeys, hostsQ.data]);

  // Another mesh picked: the new rows' addresses belonged to the old one.
  const onChoiceChange = (next: string) => {
    setChoice(next);
    setNewIfaces((prev) => Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, { ...v, ip: "" }])));
    setFullIds({});
    asked.current = new Map();
  };

  // ---- save ---------------------------------------------------------------
  const save = useMutation({
    mutationFn: async (input: {
      routers: { key: string; existing: OnMesh | null; iface: NewIface }[];
      entries: MeshEntryIn[];
    }): Promise<boolean> => {
      let target: Target;
      if (isNew) {
        const made = await createOverlay({ name: name.trim(), provider: provider.trim(), topology, subnet: range.trim() });
        target = made;
        // Kept whatever follows: the dialog stays on it, a retry reuses it.
        setCreated(made);
        // Save fills the blank rows itself below: the prefill effect must not race it.
        for (const r of input.routers) if (made.network_id) asked.current.set(r.key, made.network_id);
        setChoice(made.id);
        void queryClient.invalidateQueries({ queryKey: ["overlays"] });
        void queryClient.invalidateQueries({ queryKey: ["networks"] });
      } else {
        target = overlay!; // onSave checked it
        if (!target.network_id) {
          target = await updateOverlay(target.id, { subnet: range.trim() });
          for (const r of input.routers) if (target.network_id) asked.current.set(r.key, target.network_id);
          void queryClient.invalidateQueries({ queryKey: ["overlays"] });
          void queryClient.invalidateQueries({ queryKey: ["networks"] });
        }
      }
      const netId = target.network_id!;
      // Addresses still blank (a range made just now) come from next-ip
      // here. A range with none left is said in the dialog, not as a toast.
      const taken = new Set(input.routers.map((r) => r.iface.ip).filter(Boolean));
      const routers: MeshRouterIn[] = [];
      for (const r of input.routers) {
        if (r.existing) {
          routers.push({ host_id: idOf(r.key), interface_id: r.existing.id });
          continue;
        }
        let ip = r.iface.ip;
        if (!ip) {
          let free: string | null = null;
          try {
            free = freeFrom((await getNextIp(netId)).ip, target.subnet, taken);
          } catch (err) {
            if (!(err instanceof ApiError && err.status === 409)) throw err;
          }
          if (!free) {
            setError(t("mesh.dialog.errors.rangeFull"));
            return false;
          }
          ip = free;
          taken.add(ip);
          setIface(r.key, { ip });
        }
        routers.push(
          isApplianceKey(r.key)
            ? { appliance_id: idOf(r.key), ip }
            : { host_id: idOf(r.key), interface: { name: r.iface.name, ip } }
        );
      }
      await putMeshSite(target.id, site.id, { routers, entries: input.entries });
      return true;
    },
    onSuccess: (done) => {
      if (!done) return;
      invalidateMeshes(queryClient);
      onClose();
    },
  });

  const onSave = () => {
    setError(null);
    if (!choice || (!isNew && !overlay)) return setError(t("mesh.dialog.errors.pickMesh"));
    if (isNew && !name.trim()) return setError(t("mesh.dialog.errors.name"));
    if (isNew && !provider.trim()) return setError(t("mesh.dialog.errors.technology"));
    if (needsRange) {
      if (!range.trim()) return setError(t("mesh.dialog.errors.range"));
      if (!isCidr(range.trim())) return setError(t("mesh.dialog.errors.badRange"));
    }
    const routers = peerKeys.map((key) => {
      const iface = newIfaces[key] ?? { name: DEFAULT_IFACE, ip: "" };
      return { key, existing: onMesh(key), iface: { name: iface.name.trim(), ip: iface.ip.trim() } };
    });
    const ips = new Set<string>();
    for (const r of routers) {
      if (r.existing) continue;
      if (!r.iface.name && !isApplianceKey(r.key)) return setError(t("mesh.dialog.errors.ifaceName"));
      // next-ip already said the range is full for this row: no point asking again.
      if (!r.iface.ip && fullIds[r.key]) return setError(t("mesh.dialog.errors.rangeFull"));
      if (r.iface.ip) {
        if (!isIpv4(r.iface.ip)) return setError(t("mesh.dialog.errors.badIp", { ip: r.iface.ip }));
        if (ips.has(r.iface.ip)) return setError(t("mesh.dialog.errors.duplicateIp", { ip: r.iface.ip }));
        ips.add(r.iface.ip);
      }
    }
    const out: MeshEntryIn[] = [];
    const cidrs = new Set<string>();
    for (const e of entries) {
      const subnet = e.subnet.trim();
      if (!subnet && !e.name.trim()) continue;
      if (!isCidr(subnet)) return setError(t("mesh.dialog.errors.badCidr", { cidr: subnet || "—" }));
      if (cidrs.has(subnet)) return setError(t("mesh.dialog.errors.duplicateCidr", { cidr: subnet }));
      cidrs.add(subnet);
      out.push({ name: e.name.trim() || null, subnet });
    }
    // Entries are routed by the peers: with none the API refuses them.
    if (out.length > 0 && routers.length === 0) return setError(t("mesh.dialog.errors.entriesNeedPeer"));
    save.mutate({ routers, entries: out });
  };

  const setIface = (key: string, patch: Partial<NewIface>) =>
    setNewIfaces((prev) => ({ ...prev, [key]: { ...(prev[key] ?? { name: DEFAULT_IFACE, ip: "" }), ...patch } }));
  const addEntry = (name = "", subnet = "") =>
    setEntries((prev) => [...prev, { key: entryKey.current++, name, subnet }]);
  const listed = new Set(entries.map((e) => e.subnet.trim()));
  // A subnet two of the site's virtual networks have (#724) is one entry.
  const offered = siteNetworks.filter((n, i) => !listed.has(n.subnet) && siteNetworks.findIndex((o) => o.subnet === n.subnet) === i);
  const mono = "font-mono tabular-nums";

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      size="lg"
      aria-label={isEdit ? t("mesh.dialog.editTitle") : t("mesh.dialog.joinTitle")}
    >
      {(close) => (
        <>
          <ModalHeader
            icon={Waypoints}
            title={isEdit ? t("mesh.dialog.editTitle") : t("mesh.dialog.joinTitle")}
            context={
              <>
                {site.name}
                {mesh && (
                  <>
                    {" · "}
                    <span className="font-mono">{mesh.name}</span>
                  </>
                )}
              </>
            }
          />
          <ModalBody className="gap-4 py-4">
            <ModalSection icon={Waypoints} title={t("mesh.dialog.sections.mesh")}>
              {isEdit && mesh ? (
                <p className="text-sm">
                  <span className={mono}>{mesh.name}</span>
                  <span className="text-default-400"> · {mesh.provider}</span>
                  {mesh.subnet && <span className={`${mono} text-default-400`}> · {mesh.subnet}</span>}
                </p>
              ) : (
                <SelectInput
                  aria-label={t("mesh.dialog.pick")}
                  placeholder={t("mesh.dialog.pickPlaceholder")}
                  value={choice || null}
                  onChange={(k) => onChoiceChange(k == null ? "" : String(k))}
                >
                  {[
                    ...choices.map((o) => (
                      <SelectItem
                        key={o.id}
                        id={o.id}
                        textValue={o.name}
                        description={[o.provider, o.subnet].filter(Boolean).join(" · ")}
                      />
                    )),
                    // A mesh is the whole workspace's: not made by an access
                    // kept to some sites (#742).
                    canWriteAll && <SelectItem key={NEW} id={NEW} textValue={t("mesh.dialog.newMesh")} />,
                  ].filter((item) => !!item)}
                </SelectInput>
              )}
              {isNew && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput
                    label={t("common:fields.name")}
                    value={name}
                    onValueChange={setName}
                    inputClassName="font-mono"
                    autoCapitalize="off"
                    spellCheck="false"
                  />
                  <div className="flex flex-col gap-1.5">
                    <TextInput
                      label={t("mesh.dialog.technology")}
                      placeholder={t("mesh.dialog.technologyPlaceholder")}
                      value={provider}
                      onValueChange={setProvider}
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {TECHNOLOGIES.map((tech) => (
                        <button
                          key={tech}
                          type="button"
                          onClick={() => setProvider(tech)}
                          aria-pressed={isTechnology(provider, tech)}
                          className={chipClass({ tone: isTechnology(provider, tech) ? "secondary" : "neutral", className: "cursor-pointer hover:border-foreground/20" })}
                        >
                          {tech}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              {isNew && <MeshTopologySelect value={topology} onChange={setTopology} />}
              {needsRange && (
                <TextInput
                  label={t("mesh.dialog.range")}
                  placeholder={t("mesh.dialog.rangePlaceholder")}
                  description={!isNew ? t("mesh.dialog.rangeMissing") : undefined}
                  value={range}
                  onValueChange={setRange}
                  inputClassName="font-mono"
                  autoCapitalize="off"
                  spellCheck="false"
                />
              )}
            </ModalSection>

            <ModalColumns at="sm">
              <ModalSection icon={Router} title={t("mesh.dialog.sections.peers")} right={<span className={`${mono} text-xs text-default-400`}>{peerKeys.length}</span>}>
                <EntityMultiPicker<Peer>
                  items={peers}
                  selectedIds={peerKeys}
                  onChange={setPeerKeys}
                  getKey={(p) => p.key}
                  searchText={(p) => `${p.name} ${p.description ?? ""}`}
                  getTitle={(p) => <span className="font-mono">{p.name}</span>}
                  getDescription={(p) => p.description}
                  renderChip={(p) => p.name}
                  chipTone={(p) => (p.kind === "appliance" ? "appliance" : "neutral")}
                  ariaLabel={t("mesh.dialog.peersPick", { site: site.name })}
                  placeholder={t("mesh.dialog.peersPick", { site: site.name })}
                  emptyPlaceholder={t("mesh.dialog.peersEmpty")}
                />
                {peerKeys.length > 0 && (
                  <ul className="flex flex-col gap-2">
                    {peerKeys.map((key) => {
                      const existing = onMesh(key);
                      const appliance = isApplianceKey(key);
                      const iface = newIfaces[key] ?? { name: DEFAULT_IFACE, ip: "" };
                      const memberId = appliance
                        ? mesh?.routers.find((r) => r.appliance_id === idOf(key))?.member_id
                        : undefined;
                      const ipField = (
                        <div className={appliance ? "col-span-2 min-w-0" : "min-w-0"}>
                          <TextInput
                            aria-label={appliance ? t("mesh.dialog.applianceIp") : t("mesh.dialog.ip")}
                            placeholder={meshNet ? t("mesh.dialog.ip") : t("mesh.dialog.ipAuto")}
                            value={iface.ip}
                            onValueChange={(v) => setIface(key, { ip: v })}
                            inputClassName="font-mono placeholder:font-sans"
                            autoCapitalize="off"
                            spellCheck="false"
                          />
                          <IpHint ip={iface.ip} network={meshNet} role="interface" self={{ memberId }} />
                          {!iface.ip && fullIds[key] && (
                            <p role="status" className="mt-1 pl-1 text-xs text-warning">{t("mesh.dialog.rangeFullHint")}</p>
                          )}
                        </div>
                      );
                      return (
                        <li key={key} className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-2 rounded-xl border border-foreground/[0.06] bg-content1 p-2.5">
                          <span
                            className={`${mono} col-span-2 truncate text-sm ${appliance ? "text-appliance-fg" : ""}`}
                            title={appliance ? t("mesh.dialog.applianceTag") : undefined}
                          >
                            {peerName(key)}
                          </span>
                          {existing ? (
                            <p className="col-span-2 text-sm">
                              <span className={mono}>{[existing.label, existing.ip].filter(Boolean).join(" · ")}</span>
                              <span className="text-default-400"> · {t("mesh.dialog.onMesh")}</span>
                            </p>
                          ) : appliance ? (
                            ipField
                          ) : (
                            <>
                              <TextInput
                                aria-label={t("mesh.dialog.interface")}
                                placeholder={t("mesh.dialog.interface")}
                                value={iface.name}
                                onValueChange={(v) => setIface(key, { name: v })}
                                inputClassName="font-mono"
                                autoCapitalize="off"
                                spellCheck="false"
                              />
                              {ipField}
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </ModalSection>

              <ModalSection icon={NetworkIcon} title={t("mesh.dialog.sections.exposed")} right={<span className={`${mono} text-xs text-default-400`}>{entries.length}</span>}>
                {entries.length === 0 && <p className="text-xs text-default-400">{t("mesh.dialog.nothingYet")}</p>}
                {entries.length > 0 && (
                  <ul className="flex flex-col gap-2">
                    {entries.map((e) => (
                      <li key={e.key} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2">
                        <TextInput
                          aria-label={t("mesh.dialog.entryName")}
                          placeholder={t("mesh.dialog.entryNamePlaceholder")}
                          value={e.name}
                          onValueChange={(v) => setEntries((prev) => prev.map((x) => (x.key === e.key ? { ...x, name: v } : x)))}
                        />
                        <TextInput
                          aria-label={t("mesh.dialog.entryCidr")}
                          placeholder={t("mesh.dialog.entryCidr")}
                          value={e.subnet}
                          onValueChange={(v) => setEntries((prev) => prev.map((x) => (x.key === e.key ? { ...x, subnet: v } : x)))}
                          inputClassName="font-mono placeholder:font-sans"
                          autoCapitalize="off"
                          spellCheck="false"
                        />
                        <Button
                          isIconOnly
                          size="sm"
                          variant="ghost"
                          className="text-danger"
                          aria-label={t("mesh.dialog.removeEntry")}
                          onPress={() => setEntries((prev) => prev.filter((x) => x.key !== e.key))}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="ghost" className="text-link" startContent={<Plus size={14} />} onPress={() => addEntry()}>
                    {t("mesh.dialog.addEntry")}
                  </Button>
                  {offered.length > 0 && (
                    <span className="ml-1 text-xs text-default-400">{t("mesh.dialog.siteNetworks")}</span>
                  )}
                  {offered.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => addEntry((n.description?.trim() ?? "").slice(0, ENTRY_NAME_MAX).trim(), n.subnet)}
                        className={chipClass({ mono: true, className: "max-w-full cursor-pointer hover:border-foreground/20" })}
                      >
                        <Plus size={11} aria-hidden />
                        {networkLabel(n)}
                        {n.description?.trim() && <span className="min-w-0 truncate font-sans text-default-400">· {n.description.trim()}</span>}
                      </button>
                    ))}
                </div>
              </ModalSection>
            </ModalColumns>

            <ModalError>{error}</ModalError>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <Button variant="primary" onPress={onSave} isLoading={save.isPending}>
              {t("common:actions.save")}
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
