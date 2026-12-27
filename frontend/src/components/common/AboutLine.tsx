import { useQuery } from "@tanstack/react-query";

import { getAppVersion } from "@/api/endpoints/auth";
import { cn } from "@/lib/utils";

const ABOUT_LINKS = [
  { label: "GitHub", href: "https://github.com/amaze-labs/IPMaze" },
  { label: "ipmaze.net", href: "https://ipmaze.net" },
];

/** One quiet line: which IPMaze this is, and where it comes from. Under the
 *  login and register forms, and at the foot of the Home. */
export function AboutLine({ className }: { className?: string }) {
  // Never changes while the page is open; null in dev, and then not shown.
  const version = useQuery({ queryKey: ["app-version"], queryFn: getAppVersion, staleTime: Infinity, gcTime: Infinity, retry: false }).data?.version;
  return (
    <ul
      className={cn(
        "flex flex-wrap items-center justify-center text-xs text-default-500 [&>li+li]:before:mx-2 [&>li+li]:before:content-['·']",
        className
      )}
    >
      {version && <li>{version}</li>}
      {ABOUT_LINKS.map(({ label, href }) => (
        <li key={href}>
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="underline-offset-2 transition-colors hover:text-foreground hover:underline"
          >
            {label}
          </a>
        </li>
      ))}
    </ul>
  );
}
