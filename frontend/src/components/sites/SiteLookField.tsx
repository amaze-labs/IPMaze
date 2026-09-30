/**
 * The "Look" section of the site form: how the site presents itself in the
 * detail header and next to its name. Three exclusive modes — the real map
 * (nothing stored), one emoji, or a photo — mirroring the API, which keeps
 * `icon_emoji` and `image_base64` mutually exclusive. The parent owns the
 * state (it builds the payload); this component only edits it.
 */
import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { ImageIcon, Map as MapIcon, Smile, Trash2, Upload } from "lucide-react";

import { Segmented } from "@/components/common/Segmented";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { isSingleEmoji, SITE_EMOJIS } from "@/lib/siteEmoji";
import { fileToSiteImage, siteImageSrc } from "@/lib/siteImage";
import { cn } from "@/lib/utils";

export type SiteLookMode = "map" | "emoji" | "photo";

/** The mode a stored site is in: the photo wins, as it does on the API. */
export function siteLookMode(site?: { image_base64?: string | null; icon_emoji?: string | null } | null): SiteLookMode {
  if (site?.image_base64) return "photo";
  if (site?.icon_emoji) return "emoji";
  return "map";
}

const MODES: { id: SiteLookMode; label: string; icon: ReactNode }[] = [
  { id: "map", label: "Map", icon: <MapIcon size={12} aria-hidden /> },
  { id: "emoji", label: "Emoji", icon: <Smile size={12} aria-hidden /> },
  { id: "photo", label: "Photo", icon: <ImageIcon size={12} aria-hidden /> },
];

// Pre-resize ceiling: the canvas would otherwise decode a huge bitmap.
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const CURATED = new Set<string>(SITE_EMOJIS);

export interface SiteLookFieldProps {
  mode: SiteLookMode;
  onModeChange: (mode: SiteLookMode) => void;
  emoji: string | null;
  onEmojiChange: (emoji: string | null) => void;
  /** Raw base64, no `data:` prefix. */
  image: string | null;
  onImageChange: (image: string | null) => void;
  /** Shown under the active mode, e.g. "Pick an emoji" on submit. */
  error?: string | null;
  labelClassName: string;
}

export function SiteLookField({
  mode,
  onModeChange,
  emoji,
  onEmojiChange,
  image,
  onImageChange,
  error,
  labelClassName,
}: SiteLookFieldProps) {
  // The free field shows an emoji that is not in the grid, so a pasted one
  // is still visible (and editable) when the form is reopened.
  const [draft, setDraft] = useState(() => (emoji && !CURATED.has(emoji) ? emoji : ""));
  const draftInvalid = draft.trim() !== "" && !isSingleEmoji(draft);

  const fileRef = useRef<HTMLInputElement>(null);
  const [processing, setProcessing] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const src = siteImageSrc(image);

  const onDraft = (v: string) => {
    setDraft(v);
    const t = v.trim();
    if (t === "") onEmojiChange(null);
    else if (isSingleEmoji(t)) onEmojiChange(t);
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    setPhotoError(null);
    const file = e.target.files?.[0];
    // Reset so re-picking the same file fires onChange again.
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setPhotoError("Pick an image file.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setPhotoError("Image too large (max 25 MB before resize).");
      return;
    }
    setProcessing(true);
    try {
      onImageChange(await fileToSiteImage(file));
    } catch {
      setPhotoError("Could not process the image.");
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span id="site-look-label" className={cn(labelClassName, "mb-0")}>
          Look
        </span>
        <Segmented label="Site look" value={mode} onChange={onModeChange} options={MODES} size="sm" />
      </div>

      {mode === "map" && (
        <p className="pl-1 text-xs text-default-400">
          The site shows its own map. Pick an emoji or a photo to replace it in the detail header.
        </p>
      )}

      {mode === "emoji" && (
        <div className="space-y-3">
          <div className="flex items-start gap-3">
            <div
              aria-label={emoji ? `Selected emoji ${emoji}` : "No emoji selected"}
              role="img"
              className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-foreground/[0.08] bg-primary/10 text-2xl"
            >
              {emoji ?? <Smile size={18} className="text-default-400" aria-hidden />}
            </div>
            <div className="min-w-0 flex-1">
              <TextInput
                id="site-emoji"
                aria-label="Any emoji"
                placeholder="Or paste any emoji"
                value={draft}
                onValueChange={onDraft}
                isInvalid={draftInvalid}
                errorMessage={draftInvalid ? "One emoji only" : undefined}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
              />
            </div>
          </div>
          <div role="group" aria-label="Emoji" className="grid grid-cols-8 gap-1 sm:grid-cols-10">
            {SITE_EMOJIS.map((e) => {
              const on = e === emoji;
              return (
                <button
                  key={e}
                  type="button"
                  aria-pressed={on}
                  aria-label={e}
                  onClick={() => {
                    setDraft("");
                    onEmojiChange(e);
                  }}
                  className={cn(
                    "grid h-9 place-items-center rounded-medium text-xl transition-colors",
                    "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
                    on ? "bg-primary/15 ring-1 ring-primary/60" : "hover:bg-content2"
                  )}
                >
                  {e}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {mode === "photo" && (
        <div className="space-y-2">
          {src ? (
            <img
              src={src}
              alt="Site photo preview"
              className="h-36 w-full rounded-2xl border border-foreground/[0.08] object-cover"
            />
          ) : (
            <div className="grid h-24 w-full place-items-center rounded-2xl border border-dashed border-foreground/[0.12] text-xs text-default-400">
              No photo yet
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              isLoading={processing}
              startContent={<Upload size={13} />}
              onPress={() => fileRef.current?.click()}
            >
              {src ? "Replace photo" : "Choose photo"}
            </Button>
            {src && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-danger"
                startContent={<Trash2 size={13} />}
                onPress={() => onImageChange(null)}
              >
                Remove
              </Button>
            )}
            <span className="ml-auto text-[11px] text-default-400">Resized to 1280 px, JPEG</span>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            aria-label="Site photo"
            onChange={onFile}
          />
          {photoError && <p className="pl-1 text-xs text-danger">{photoError}</p>}
        </div>
      )}

      {error && <p className="mt-1.5 pl-1 text-xs text-danger">{error}</p>}
    </div>
  );
}
