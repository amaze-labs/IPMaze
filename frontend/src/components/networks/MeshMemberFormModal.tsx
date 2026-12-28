import { Waypoints, Server } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import {
  OVERLAY_MEMBER_KINDS,
  type HostOverview,
  type Network,
  type Overlay,
  type OverlayMember,
  type OverlayMemberKind,
} from "@/api/schemas";
import {
  createOverlayMember,
  updateOverlayMember,
  type OverlayMemberWrite,
} from "@/api/endpoints/overlays";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { getNextIp } from "@/api/endpoints/networks";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { IpHint } from "@/components/networks/IpHint";
import { invalidateMeshes } from "@/components/sites/MeshJoinModal";
import { Button } from "@/components/ui/Button";
import {
  SelectInput,
  SelectItem,
  TextInput,
  fieldLabel,
} from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalError,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";
import { locale } from "@/i18n";
import { ipToInt } from "@/lib/subnet";

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const isIpv4 = (s: string) => IPV4.test(s) && !Number.isNaN(ipToInt(s));

export interface MeshMemberFormModalProps {
  /** A manual mesh: an integration keeps its own members. */
  overlay: Overlay;
  /** The mesh range, when the mesh has one. */
  network: Network | null;
  /** The member to edit; null adds one. */
  member: OverlayMember | null;
  isOpen: boolean;
  onClose(): void;
}

/**
 * Add or edit a member of a hand-made mesh (#401) from the mesh pane: a
 * roaming laptop or phone, or a host of the inventory. A member with a host
 * keeps its address on the host's interface on the mesh; one without (a
 * device, or an appliance) keeps it here, an address of the range like any
 * other — next-ip fills it on add. Routing peers are put on a site from the
 * site's mesh dialog, so their host / appliance is not changed here.
 */
export function MeshMemberFormModal({
  overlay,
  network,
  member,
  isOpen,
  onClose,
}: MeshMemberFormModalProps) {
  const { t } = useTranslation(["networks", "common"]);
  const queryClient = useQueryClient();
  const isEdit = !!member;
  // A router or an appliance stays what it is: the site dialog places them.
  const fixedPeer = !!member && (member.is_router || !!member.appliance_id);

  const hostsQ = useQuery({
    queryKey: ["hosts", "overview"],
    queryFn: listHostsOverview,
    enabled: isOpen && !fixedPeer,
  });

  const [name, setName] = useState("");
  const [kind, setKind] = useState<OverlayMemberKind>("user_device");
  const [hostId, setHostId] = useState<string | null>(null);
  const [ip, setIp] = useState("");
  const [rangeFull, setRangeFull] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Seeded on open only: a refetched member must not reset the form.
  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = isOpen && !wasOpen.current;
    wasOpen.current = isOpen;
    if (!opening) return;
    setName(member?.name ?? "");
    setKind(
      (OVERLAY_MEMBER_KINDS as readonly string[]).includes(member?.kind ?? "")
        ? (member!.kind as OverlayMemberKind)
        : "user_device",
    );
    setHostId(member?.host_id ?? null);
    setIp(member?.overlay_ip ?? "");
    setRangeFull(false);
    setError(null);
    // A new device on a ranged mesh starts on the next free address.
    if (!member && network) {
      getNextIp(network.id)
        .then((r) => setIp((cur) => cur || r.ip))
        .catch((err) => {
          if (err instanceof ApiError && err.status === 409) setRangeFull(true);
        });
    }
  }, [isOpen, member, network]);

  const save = useMutation({
    mutationFn: (body: OverlayMemberWrite) =>
      member
        ? updateOverlayMember(overlay.id, member.id, body)
        : createOverlayMember(overlay.id, body),
    onSuccess: () => {
      invalidateMeshes(queryClient);
      onClose();
    },
  });

  const hasAddress = !hostId;
  const onSave = () => {
    setError(null);
    const n = name.trim();
    const a = ip.trim();
    if (!n) return setError(t("meshPane.members.errors.name"));
    if (hasAddress && a && !isIpv4(a))
      return setError(t("meshPane.members.errors.badIp", { ip: a }));
    const body: OverlayMemberWrite = { name: n, kind };
    if (!fixedPeer) body.host_id = hostId;
    // With a host the address is its interface's: never stored twice.
    body.overlay_ip = hasAddress ? a || null : null;
    save.mutate(body);
  };

  const hosts = [...(hostsQ.data ?? [])].sort((x, y) =>
    x.hostname.localeCompare(y.hostname, locale(), { numeric: true }),
  );
  const title = isEdit
    ? t("meshPane.members.editTitle")
    : t("meshPane.members.addTitle");

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      size="md"
      aria-label={title}
    >
      {(close) => (
        <>
          <ModalHeader
            icon={Waypoints}
            title={title}
            context={
              <>
                <span className="font-mono">{overlay.name}</span>
                {member && (
                  <>
                    {" · "}
                    <span className="font-mono">{member.name}</span>
                  </>
                )}
              </>
            }
          />
          <ModalBody className="gap-4 py-4">
            <ModalSection icon={Server} title={t("meshPane.members.section")}>
              <div className="grid gap-3 sm:grid-cols-2">
                <TextInput
                  label={t("common:fields.name")}
                  placeholder={t("meshPane.members.namePlaceholder")}
                  value={name}
                  onValueChange={setName}
                  inputClassName="font-mono"
                  autoCapitalize="off"
                  spellCheck="false"
                />
                <SelectInput
                  label={t("meshPane.members.kind")}
                  value={kind}
                  onChange={(k) =>
                    k != null && setKind(String(k) as OverlayMemberKind)
                  }
                >
                  {OVERLAY_MEMBER_KINDS.map((k) => (
                    <SelectItem
                      key={k}
                      id={k}
                      textValue={t(`meshPane.members.kinds.${k}`)}
                    />
                  ))}
                </SelectInput>
              </div>
              {!fixedPeer && (
                <div>
                  <label htmlFor="mesh-member-host" className={fieldLabel}>
                    {t("meshPane.members.host")}
                  </label>
                  <EntityAutocomplete<HostOverview>
                    id="mesh-member-host"
                    items={hosts}
                    value={hostId}
                    onChange={setHostId}
                    getKey={(h) => h.id}
                    searchText={(h) => `${h.hostname} ${h.description ?? ""}`}
                    getLabel={(h) => h.hostname}
                    getTitle={(h) => (
                      <span className="font-mono">{h.hostname}</span>
                    )}
                    getDescription={(h) => h.description}
                    ariaLabel={t("meshPane.members.host")}
                    placeholder={t("meshPane.members.hostPlaceholder")}
                  />
                </div>
              )}
              {hasAddress ? (
                <div className="min-w-0">
                  <TextInput
                    label={t("meshPane.members.address")}
                    description={
                      network ? undefined : t("meshPane.members.addressNoRange")
                    }
                    value={ip}
                    onValueChange={setIp}
                    inputClassName="font-mono"
                    autoCapitalize="off"
                    spellCheck="false"
                  />
                  {network && (
                    <IpHint
                      ip={ip}
                      network={network}
                      role="interface"
                      self={{ memberId: member?.id }}
                    />
                  )}
                  {!ip && rangeFull && (
                    <p role="status" className="mt-1 pl-1 text-xs text-warning">
                      {t("meshPane.members.rangeFull")}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-default-400">
                  {t("meshPane.members.addressOnHost")}
                </p>
              )}
            </ModalSection>
            <ModalError>{error}</ModalError>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <Button
              variant="primary"
              onPress={onSave}
              isLoading={save.isPending}
            >
              {t("common:actions.save")}
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
