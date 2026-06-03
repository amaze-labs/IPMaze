import { ReactNode } from "react";
import { Button } from "@heroui/react";
import { ArrowLeft, Pencil, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";

import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";

/**
 * Read-only "Details" page chrome shared by every resource detail
 * view (Site, Network, Host, Cluster, ...). The body slot accepts any
 * mix of `DetailsSection`s.
 *
 * Layout follows a consistent template across resources so the user
 * builds muscle memory for where to look. Top-right corner always
 * has Edit + Delete; top-left has a "back" link to the list page.
 */

interface DetailsLayoutProps {
  /** Tiny uppercase label above the title, e.g. "NETWORK", "HOST". */
  resourceType: string;
  /** Big primary identifier (subnet, hostname, name, …). */
  title: ReactNode;
  /** Optional secondary line under the title (description, etc.). */
  subtitle?: ReactNode;
  /** UUID of the resource — shown as a copyable chip under the title. */
  uuid?: string;
  /** Back-link target — usually the corresponding list page. */
  backTo: string;
  backLabel: string;
  onEdit: () => void;
  onDelete: () => void;
  isDeleting?: boolean;
  /** Optional extra trailing buttons next to Edit / Delete. */
  extraActions?: ReactNode;
  children: ReactNode;
}

export function DetailsLayout({
  resourceType,
  title,
  subtitle,
  uuid,
  backTo,
  backLabel,
  onEdit,
  onDelete,
  isDeleting,
  extraActions,
  children,
}: DetailsLayoutProps) {
  const { canWrite } = useTenant();
  return (
    <div className="animate-fade-in pb-12">
      <header className="flex flex-col gap-5 pb-6 sm:pb-8">
        {/* Back link */}
        <Link
          to={backTo}
          className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.18em] text-default-400 hover:text-foreground transition-colors w-fit"
        >
          <ArrowLeft size={12} />
          {backLabel}
        </Link>

        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium mb-2">
              {resourceType}
            </p>
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-semibold tracking-tight font-mono leading-tight break-all">
              {title}
            </h1>
            {subtitle ? (
              <p className="text-sm text-default-400 mt-2 leading-relaxed max-w-2xl">
                {subtitle}
              </p>
            ) : null}
            {uuid ? (
              <div className="mt-3">
                <UuidChip value={uuid} truncate={false} />
              </div>
            ) : null}
          </div>

          {/* Actions — top-right on desktop, full-width below on mobile */}
          <div className="flex flex-row sm:items-start gap-2 shrink-0">
            {extraActions}
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                size="sm"
                variant="flat"
                className="!rounded-full"
                startContent={<Pencil size={14} />}
                isDisabled={!canWrite}
                onPress={onEdit}
              >
                Edit
              </Button>
            </ReadOnlyTooltip>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                size="sm"
                variant="light"
                color="danger"
                className="!rounded-full"
                startContent={<Trash2 size={14} />}
                isLoading={isDeleting}
                isDisabled={!canWrite}
                onPress={onDelete}
              >
                Delete
              </Button>
            </ReadOnlyTooltip>
          </div>
        </div>
      </header>

      <div className="space-y-6">{children}</div>
    </div>
  );
}
