import { Avatar } from "@heroui/react";

import { cn, getInitials } from "@/lib/utils";
import { profileAvatarSrc } from "@/lib/avatar";

interface UserAvatarProps {
  /** Raw base64 of an uploaded avatar (no data: prefix), if any. */
  avatarBase64?: string | null;
  /** Backend-provided Gravatar URL, used when there's no upload. */
  gravatarUrl?: string | null;
  /** Display name used to derive initials for the fallback. */
  name?: string | null;
  /** Visual size. Defaults to `md` (~w-9 h-9). */
  size?: "sm" | "md";
  className?: string;
}

const SIZES = {
  sm: { box: "w-8 h-8", text: "text-[11px]" },
  md: { box: "w-9 h-9", text: "text-xs" },
} as const;

/**
 * Unified user avatar: uploaded image → Gravatar → initials on the primary
 * gradient. Matches the Settings/Sidebar treatment (gradient blur halo,
 * rounded-full, subtle ring) so every user icon in the app looks the same.
 */
export function UserAvatar({
  avatarBase64,
  gravatarUrl,
  name,
  size = "md",
  className,
}: UserAvatarProps) {
  const src = profileAvatarSrc(avatarBase64, gravatarUrl);
  const { box, text } = SIZES[size];

  return (
    <div className={cn("relative shrink-0", className)}>
      <div className="absolute inset-0 rounded-full bg-gradient-primary blur-md opacity-50" />
      {src ? (
        <img
          src={src}
          alt=""
          className={cn(
            "relative rounded-full object-cover ring-1 ring-foreground/10",
            box
          )}
        />
      ) : (
        <Avatar
          size="sm"
          className={cn("relative rounded-full bg-gradient-primary-vivid", box)}
        >
          <Avatar.Fallback
            className={cn("bg-transparent text-white font-semibold", text)}
          >
            {getInitials(name, "??")}
          </Avatar.Fallback>
        </Avatar>
      )}
    </div>
  );
}
