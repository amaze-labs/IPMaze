
import type { HostOverview } from "@/api/schemas";
import { UuidChip } from "@/components/common/UuidChip";
import { Timestamps } from "@/components/common/Timestamps";

/** §3.6 item 7: timestamps, the id, and where the row comes from. */
export function HostDetailFooter({ row }: { row: HostOverview }) {
  return (
    <Timestamps id={row.id} created={row.created_at} updated={row.updated_at} className="px-1">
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
    </Timestamps>
  );
}
