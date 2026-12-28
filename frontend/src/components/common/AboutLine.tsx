import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Globe } from "lucide-react";

import { getAppVersion } from "@/api/endpoints/auth";
import { cn } from "@/lib/utils";

/** GitHub's mark (Octicons): lucide has no brand icons. */
const githubMark = (
  <svg viewBox="0 0 16 16" fill="currentColor" className="h-4 w-4" aria-hidden="true">
    <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
  </svg>
);

const PROJECT_LINKS: { label: string; href: string; icon: ReactNode }[] = [
  { label: "GitHub", href: "https://github.com/amaze-labs/IPMaze", icon: githubMark },
  { label: "ipmaze.net", href: "https://ipmaze.net", icon: <Globe size={16} aria-hidden="true" /> },
];

/** Where IPMaze comes from, as two icons: beside the brand in the sidebar and
 *  in the phone menu, and in the `AboutLine`. */
export function ProjectLinks({ className }: { className?: string }) {
  return (
    <ul className={cn("flex shrink-0 items-center", className)}>
      {PROJECT_LINKS.map(({ label, href, icon }) => (
        <li key={href}>
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            aria-label={label}
            title={label}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-default-500 transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {icon}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** One quiet line under the login and register forms: which IPMaze this is,
 *  and where it comes from. */
export function AboutLine({ className }: { className?: string }) {
  // Never changes while the page is open; null in dev, and then not shown.
  const version = useQuery({ queryKey: ["app-version"], queryFn: getAppVersion, staleTime: Infinity, gcTime: Infinity, retry: false }).data?.version;
  return (
    <div className={cn("flex items-center justify-center gap-2 text-xs text-default-500", className)}>
      {version && <span>{version}</span>}
      <ProjectLinks />
    </div>
  );
}
