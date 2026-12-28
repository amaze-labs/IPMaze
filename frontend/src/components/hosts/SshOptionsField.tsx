import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";

import { TextAreaInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { cn } from "@/lib/utils";

/** Said to the user, never checked here: the rule is the API's
 *  (`backend/ssh_options.py`), and so is its error. */
const ALLOWED = "User, Port, IdentityFile, IdentitiesOnly, ProxyJump";

const textButton =
  "rounded-md px-1 text-xs text-default-500 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50";

/**
 * A host's SSH options (#618), one per line. Closed at first, for whoever
 * doesn't use SSH; an error opens it.
 */
export function SshOptionsField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (v: string) => void;
  error?: string;
}) {
  const { t } = useTranslation(["hosts", "common"]);
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const root = useRef<HTMLDivElement>(null);
  const count = value.split("\n").filter((l) => l.trim()).length;

  useEffect(() => {
    if (error) setOpen(true);
  }, [error]);
  // Save is far below: once open, bring the error on screen.
  useEffect(() => {
    if (open && error) root.current?.scrollIntoView({ block: "nearest" });
  }, [open, error]);

  return (
    <div ref={root}>
      <div className="relative flex items-center gap-2">
        {/* The whole row opens it: the button covers it, under Clear. */}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
          className={cn(
            fieldLabel,
            "mb-0! flex items-center gap-1.5 rounded-md py-1 transition-colors after:absolute after:inset-0 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50",
          )}
        >
          <ChevronDown size={12} aria-hidden className={cn("transition-transform", !open && "-rotate-90")} />
          <span>
            {t("hostForm.sshOptions.title")} <span className={fieldLabelSuffix}>{t("form.optional")}</span>
          </span>
        </button>
        <span className="flex-1" />
        {!open && count > 0 && (
          <span className="text-xs text-default-500">{t("hostForm.sshOptions.count", { count })}</span>
        )}
        {open && value && (
          <button type="button" onClick={() => onChange("")} className={cn(textButton, "relative z-10")}>
            {t("common:actions.clear")}
          </button>
        )}
        <span aria-hidden className="px-1 text-xs text-default-500">
          {open ? t("common:actions.hide") : t("common:actions.show")}
        </span>
      </div>
      {open && (
        <div id={bodyId} className="mt-1.5">
          <TextAreaInput
            id="host-ssh-options"
            aria-label={t("hostForm.sshOptions.title")}
            value={value}
            onValueChange={onChange}
            minRows={4}
            inputClassName="font-mono"
            spellCheck="false"
            autoCorrect="off"
            autoCapitalize="off"
            isInvalid={!!error}
            errorMessage={error}
            description={
              <>
                <span className="block">{t("hostForm.sshOptions.hint")}</span>
                <span className="block">{t("hostForm.sshOptions.allowed", { options: ALLOWED })}</span>
              </>
            }
          />
        </div>
      )}
    </div>
  );
}
