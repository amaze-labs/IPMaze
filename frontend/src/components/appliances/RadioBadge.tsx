import { Wifi } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ApplianceOverview } from "@/api/schemas";
import { Tooltip } from "@/components/ui/Tooltip";
import { radioWifis } from "@/lib/appliances";
import { cn } from "@/lib/utils";

/**
 * The radio of a router or an access point (#630): a circled Wi-Fi icon on
 * the front panel's top right corner, across its border. `lg` with `onSelect`
 * is a button that says what is broadcast and to how many clients; `sm` is
 * the card thumbnail's, decorative: the card lists the SSIDs. The panel's
 * frame leaves the room, so it never covers a port.
 */
export function RadioBadge({
  appliance,
  size,
  selected,
  onSelect,
}: {
  appliance: Pick<ApplianceOverview, "wifis" | "wifi_clients">;
  size: "sm" | "lg";
  selected?: boolean;
  onSelect?: () => void;
}) {
  const { t } = useTranslation("appliances");
  const lg = size === "lg";
  const cls = cn(
    // An opaque ground: the panel's border passes behind it.
    "absolute z-10 flex items-center justify-center rounded-full border-appliance text-appliance-fg",
    "bg-[color-mix(in_srgb,var(--color-appliance)_18%,var(--color-content1))]",
    lg ? "-right-2.5 -top-2.5 h-[30px] w-[30px] border-[1.5px]" : "-right-1.5 -top-1.5 h-[18px] w-[18px] border"
  );
  const icon = <Wifi size={lg ? 16 : 11} aria-hidden />;
  if (!lg || !onSelect) {
    return (
      <span aria-hidden className={cls}>
        {icon}
      </span>
    );
  }
  const wifis = radioWifis(appliance);
  const label = wifis.length
    ? t("radio.label", { list: wifis.map((w) => t("radio.wifi", { ssid: w.name, clients: t("radio.clients", { count: w.clients }) })).join(", ") })
    : t("radio.labelNone");
  return (
    <Tooltip
      content={<div className="max-w-64 px-1 py-0.5 text-xs">{label}</div>}
      delay={120}
      className={cn(
        cls,
        "cursor-pointer transition-colors after:absolute after:-inset-[7px] after:rounded-full after:content-['']",
        "hover:bg-[color-mix(in_srgb,var(--color-appliance)_32%,var(--color-content1))]",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        selected && "outline-2 outline-offset-2 outline-primary"
      )}
      triggerProps={{
        "aria-label": label,
        "aria-pressed": !!selected,
        onClick: onSelect,
        onKeyDown: (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        },
      }}
    >
      {icon}
    </Tooltip>
  );
}
