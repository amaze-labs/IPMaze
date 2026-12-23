import { type PublicAddressContext, publicAddressHint } from "@/lib/publicAddressHint";
import { cn } from "@/lib/utils";

const TONE = { error: "text-danger", warning: "text-warning", muted: "text-default-400" };

/** The line under a field that takes a public address (#610), as `IpHint` is
 *  under one that takes an address of a network. */
export function PublicAddressHint({ value, context, entered }: { value: string; context: PublicAddressContext; entered?: boolean }) {
  const hint = publicAddressHint(value, context, entered);
  if (!hint) return null;
  return (
    <p role="status" className={cn("mt-1 pl-1 text-xs", TONE[hint.tone])}>
      {hint.text}
    </p>
  );
}
