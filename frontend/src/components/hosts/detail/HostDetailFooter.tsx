import { format, formatDistanceToNow } from "date-fns";

import type { HostOverview } from "@/api/schemas";
import { UuidChip } from "@/components/common/UuidChip";

function When({ label, iso }: { label: string; iso: string }) {
  const d = new Date(iso);
  return (
    <span>
      {label}{" "}
      <span className="text-default-500" title={format(d, "PPpp")}>
        {formatDistanceToNow(d, { addSuffix: true })}
      </span>
    </span>
  );
}

/** §3.6 item 7: timestamps, the id, and where the row comes from. */
export function HostDetailFooter({ row }: { row: HostOverview }) {
  return (
    <footer className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1 text-[11.5px] text-default-400">
      <UuidChip value={row.id} truncate={false} />
      <When label="Created" iso={row.created_at} />
      <When label="Updated" iso={row.updated_at} />
      <span>
        Source{" "}
        {row.external_source ? (
          <span className="text-default-500">
            {row.external_source}
            {row.external_id && (
              <>
                {" · external_id "}
                <span className="font-mono">{row.external_id}</span>
              </>
            )}
          </span>
        ) : (
          <span className="text-default-500">manual</span>
        )}
      </span>
    </footer>
  );
}
