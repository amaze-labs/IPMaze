import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GitCommitHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { setPath, type PathEnd } from "@/api/endpoints/inLineDevices";
import type { PathStep } from "@/api/schemas";
import { invalidateWiring } from "@/components/bonds/wiring";
import { PathFields, useInLineDevices, usePathReady } from "@/components/inLine/PathFields";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { pathDraft, pathHidden } from "@/lib/pathSteps";

/** A cable or a line, seen from one of its ends. */
export interface PathTarget {
  end: PathEnd;
  /** As seen from `end`. */
  path: PathStep[];
  site: string | null;
  /** The device `end` is on. */
  from: string;
  /** Its two ends, in words. */
  context: string;
  /** Its other end is at a site this access doesn't see. */
  farHidden?: boolean;
}

/** Whether "Edit path" has anything to do: not in a workspace without
 *  in-line devices. Off where a step is at a site this access doesn't see: a
 *  save replaces the path, that step included. */
function usePathEditable(path: PathStep[], line: boolean, site: string | null) {
  const { offered } = useInLineDevices(line, site);
  return { shown: path.length > 0 || offered.length > 0, hidden: pathHidden(path) };
}

/** "Edit path" (#749): where the cable goes, without disconnecting it. */
function EditPathModal({ target, onClose }: { target: PathTarget | null; onClose: () => void }) {
  return (
    <Modal isOpen={!!target} onOpenChange={(open) => !open && onClose()} size="md" fit>
      {(close) => target && <Body target={target} close={close} />}
    </Modal>
  );
}

/** "Edit path" as a button that opens its dialog. `icon`: a table's row, the
 *  word only where there is room for it (`wordClass`). */
export function EditPathButton({ target, label, canWrite, icon, wordClass }: { target: PathTarget; label: string; canWrite: boolean; icon?: boolean; wordClass?: string }) {
  const { t } = useTranslation("inLine");
  const [open, setOpen] = useState(false);
  const editable = usePathEditable(target.path, target.end.line, target.site);
  const shown = editable.shown, hidden = editable.hidden || !!target.farHidden;
  if (!shown) return null;
  return (
    <>
      <ReadOnlyTooltip show={!canWrite}>
        <span title={hidden ? t("path.hidden") : icon ? `${label}: ${target.context}` : undefined} className="inline-flex">
          <Button
            variant={icon ? "ghost" : "outline"}
            size="sm"
            className={icon ? "text-default-400 hover:text-foreground" : undefined}
            aria-label={icon ? `${label}: ${target.context}` : undefined}
            startContent={<GitCommitHorizontal size={13} />}
            isDisabled={!canWrite || hidden}
            onPress={() => setOpen(true)}
          >
            <span className={wordClass}>{label}</span>
          </Button>
        </span>
      </ReadOnlyTooltip>
      <EditPathModal target={open ? target : null} onClose={() => setOpen(false)} />
    </>
  );
}

function Body({ target, close }: { target: PathTarget; close: () => void }) {
  const { t } = useTranslation(["inLine", "common"]);
  const queryClient = useQueryClient();
  const [path, setDraft] = useState(() => pathDraft(target.path));
  const ready = usePathReady(path);
  const save = useMutation({
    mutationFn: () => setPath(target.end, path),
    onSuccess: () => {
      invalidateWiring(queryClient);
      close();
    },
  });
  return (
    <>
      <ModalHeader icon={GitCommitHorizontal} title={t("path.edit")} context={<span className="font-mono">{target.context}</span>} />
      <ModalBody className="py-5">
        <PathFields required value={path} onChange={setDraft} recorded={target.path} line={target.end.line} site={target.site} from={target.from} />
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" onPress={close}>
          {t("common:actions.cancel")}
        </Button>
        <Button variant="primary" isLoading={save.isPending} isDisabled={!ready} onPress={() => save.mutate()}>
          {t("common:actions.save")}
        </Button>
      </ModalFooter>
    </>
  );
}
