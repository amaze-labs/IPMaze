import { useState } from "react";
import { Check, Copy, Download } from "lucide-react";

import { Button } from "@/components/ui/Button";

interface RecoveryCodesProps {
  codes: string[];
  /** Called when the user confirms they've saved the codes. */
  onDone: () => void;
  doneLabel?: string;
}

/** The one-time reveal of recovery codes: mono grid + copy / download +
 *  an explicit "I've saved them" confirmation. */
export function RecoveryCodes({
  codes,
  onDone,
  doneLabel = "I've saved my recovery codes",
}: RecoveryCodesProps) {
  const [copied, setCopied] = useState(false);

  const text = codes.join("\n");

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable (insecure context) — the codes are on screen.
    }
  };

  const onDownload = () => {
    const blob = new Blob(
      [
        "IPMaze recovery codes\n",
        "Each code signs you in once if you lose your authenticator.\n\n",
        text,
        "\n",
      ],
      { type: "text/plain" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ipmaze-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg bg-warning/10 border border-warning/25 px-3 py-2 text-xs text-warning leading-relaxed">
        Save these somewhere safe — they are shown <strong>only once</strong>.
        Each code signs you in once if you lose access to your authenticator
        app.
      </div>
      <ol
        aria-label="Recovery codes"
        className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06] px-5 py-4 font-mono text-sm tracking-wider select-all"
      >
        {codes.map((c) => (
          <li key={c} className="text-foreground/90">
            {c}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="tertiary"
          size="sm"
          className="!rounded-2xl font-medium"
          startContent={copied ? <Check size={14} /> : <Copy size={14} />}
          onPress={onCopy}
        >
          {copied ? "Copied!" : "Copy"}
        </Button>
        <Button
          type="button"
          variant="tertiary"
          size="sm"
          className="!rounded-2xl font-medium"
          startContent={<Download size={14} />}
          onPress={onDownload}
        >
          Download .txt
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          className="!rounded-2xl font-medium ml-auto"
          onPress={onDone}
        >
          {doneLabel}
        </Button>
      </div>
    </div>
  );
}
