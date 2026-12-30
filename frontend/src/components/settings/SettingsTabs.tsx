import type { ReactNode } from "react";
import { Tabs } from "@heroui/react";
import type { LucideIcon } from "lucide-react";

/**
 * The tab bar of the Settings modal (#290, the user card); the workspace
 * settings are a page with tabs of their own (#510). HeroUI 2's "underlined" tabs:
 * content-width tabs on a hairline, muted until selected, an accent
 * underline under the active one. Each panel is a column of `ModalSection`s.
 */
export interface SettingsTab {
  id: string;
  label: string;
  icon: LucideIcon;
}

const tabClassName =
  "w-auto px-2 h-11 sm:h-9 font-normal text-default-400 data-[selected=true]:font-medium data-[selected=true]:text-foreground";

export function SettingsTabs({
  label,
  tabs,
  selectedKey,
  onSelectionChange,
  children,
}: {
  label: string;
  tabs: readonly SettingsTab[];
  selectedKey: string;
  onSelectionChange: (key: string) => void;
  /** One `SettingsPanel` per tab. */
  children: ReactNode;
}) {
  return (
    <Tabs
      selectedKey={selectedKey}
      onSelectionChange={(key) => onSelectionChange(String(key))}
      variant="secondary"
      className="w-full gap-0"
    >
      {/* Six tabs don't fit a phone: the bar scrolls sideways. */}
      <Tabs.ListContainer className="-mt-1 overflow-x-auto border-foreground/[0.06]">
        <Tabs.List aria-label={label} className="gap-4">
          {tabs.map(({ id, label: tabLabel, icon: Icon }) => (
            <Tabs.Tab key={id} id={id} className={tabClassName}>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm">
                <Icon size={14} strokeWidth={1.75} />
                {tabLabel}
              </span>
              <Tabs.Indicator className="bg-primary" />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs.ListContainer>
      {children}
    </Tabs>
  );
}

export function SettingsPanel({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  return (
    <Tabs.Panel id={id} className="mt-0 px-0 pt-4 pb-3">
      <div className="flex flex-col gap-3">{children}</div>
    </Tabs.Panel>
  );
}

/** The modal keeps one height from `sm` up, so switching tabs never resizes
 *  the dialog and moves the tab bar under the pointer; a taller tab scrolls
 *  inside the body. */
export const settingsModalClassName = "sm:h-[min(85vh,760px)]";
