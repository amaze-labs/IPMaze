import { useCallback, type ReactNode } from "react";
import { Tabs } from "@heroui/react";
import type { LucideIcon } from "lucide-react";
import { twMerge } from "tailwind-merge";

export type WorkspaceTab = { id: string; icon: LucideIcon; label: string };

/** The tabs of a workspace's settings page, a tenant's and Personal's alike.
 *  `danger` stands apart, at the right end. */
export function WorkspaceTabs({
  label,
  tabs,
  selectedKey,
  onSelectionChange,
  children,
}: {
  label: string;
  tabs: WorkspaceTab[];
  selectedKey: string;
  onSelectionChange: (key: string) => void;
  children: ReactNode;
}) {
  // The open tab is in view, also when the URL opened it off a phone's screen.
  // On the tab itself: React Aria draws the tabs after this component's effects.
  const reveal = useCallback((tab: HTMLElement | null) => {
    tab?.scrollIntoView({ block: "nearest", inline: "center" });
  }, []);
  return (
    <Tabs
      selectedKey={selectedKey}
      onSelectionChange={(key) => onSelectionChange(String(key))}
      variant="secondary"
      className="mt-6 w-full gap-0"
    >
      {/* Not all tabs fit a phone: the bar scrolls sideways. */}
      <Tabs.ListContainer className="overflow-x-auto border-foreground/[0.06]">
        <Tabs.List aria-label={label} className="min-w-full gap-5">
          {tabs.map(({ id, icon: Icon, label: text }) => (
            <Tabs.Tab
              key={id}
              id={id}
              ref={id === selectedKey ? reveal : undefined}
              className={twMerge(
                "h-11 w-auto px-1 md:h-10 font-normal text-default-500 data-[selected=true]:font-medium data-[selected=true]:text-foreground",
                id === "danger" && "ms-auto text-danger data-[selected=true]:text-danger",
              )}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap text-sm">
                <Icon size={15} strokeWidth={1.75} />
                {text}
              </span>
              <Tabs.Indicator className={id === "danger" ? "bg-danger" : "bg-primary"} />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs.ListContainer>
      {children}
    </Tabs>
  );
}

/** One tab's content: a grid, one column unless the tab lays out two. */
export function WorkspacePanel({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  return (
    <Tabs.Panel id={id} className="px-0 pt-6 pb-8">
      <div className={twMerge("grid grid-cols-1 items-start gap-4", className)}>{children}</div>
    </Tabs.Panel>
  );
}
