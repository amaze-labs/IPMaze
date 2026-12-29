/**
 * The "Look" section of the site form: how the site presents itself in the
 * detail header and next to its name. Three exclusive modes — the real map
 * (nothing stored; an icon for a site without a position), one emoji, or a photo — mirroring the API, which keeps
 * `icon_emoji` and `image_base64` mutually exclusive. The parent owns the
 * state (it builds the payload); this component only edits it.
 */
import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { ImageIcon, Map as MapIcon, Smile, Trash2, Upload } from "lucide-react";
import { useTranslation } from "react-i18next";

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

const MODES: { id: SiteLookMode; icon: ReactNode }[] = [
  { id: "map", icon: <MapIcon size={12} aria-hidden /> },
  { id: "emoji", icon: <Smile size={12} aria-hidden /> },
  { id: "photo", icon: <ImageIcon size={12} aria-hidden /> },
];

// Pre-resize ceiling: the canvas would otherwise decode a huge bitmap.
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const CURATED = new Set<string>(SITE_EMOJIS);

export interface SiteLookFieldProps {
  mode: SiteLookMode;
  /** The site has a position, so the map mode has a map to show (#572). */
  placed: boolean;
  /** A cloud site's map is around its region (#717). */
  cloud?: boolean;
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
  placed,
  cloud = false,
  onModeChange,
  emoji,
  onEmojiChange,
  image,
  onImageChange,
  error,
  labelClassName,
}: SiteLookFieldProps) {
  const { t } = useTranslation(["sites", "common"]);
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
    const trimmed = v.trim();
    if (trimmed === "") onEmojiChange(null);
    else if (isSingleEmoji(trimmed)) onEmojiChange(trimmed);
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    setPhotoError(null);
    const file = e.target.files?.[0];
    // Reset so re-picking the same file fires onChange again.
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setPhotoError(t("form.look.notImage"));
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setPhotoError(t("form.look.tooLarge"));
      return;
    }
    setProcessing(true);
    try {
      onImageChange(await fileToSiteImage(file));
    } catch {
      setPhotoError(t("form.look.processFailed"));
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <span className={cn(labelClassName, "mb-0")}>
          {t("form.look.label")}
        </span>
        <Segmented
          label={t("form.look.aria")}
          value={mode}
          onChange={onModeChange}
          options={MODES.map((m) => ({ ...m, label: t(`form.look.modes.${m.id}`) }))}
          size="sm"
        />
      </div>

      {mode === "map" && (
        <p className="pl-1 text-xs text-default-400">
          {placed ? t(cloud ? "form.look.cloudMapHint" : "form.look.mapHint") : t("form.look.noMapHint")}
        </p>
      )}

      {mode === "emoji" && (
        <div className="space-y-3">
          <div className="flex items-start gap-3">
            <div
              aria-label={emoji ? t("form.look.selectedEmoji", { emoji }) : t("form.look.noEmoji")}
              role="img"
              className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-foreground/[0.08] bg-primary/10 text-2xl"
            >
              {emoji ?? <Smile size={18} className="text-default-400" aria-hidden />}
            </div>
            <div className="min-w-0 flex-1">
              <TextInput
                id="site-emoji"
                aria-label={t("form.look.anyEmoji")}
                placeholder={t("form.look.pasteEmoji")}
                value={draft}
                onValueChange={onDraft}
                isInvalid={draftInvalid}
                errorMessage={draftInvalid ? t("form.look.oneEmoji") : undefined}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
              />
            </div>
          </div>
          <div role="group" aria-label={t("form.look.modes.emoji")} className="grid grid-cols-8 gap-1 sm:grid-cols-10">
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
              alt={t("form.look.photoPreview")}
              className="h-36 w-full rounded-2xl border border-foreground/[0.08] object-cover"
            />
          ) : (
            <div className="grid h-24 w-full place-items-center rounded-2xl border border-dashed border-foreground/[0.12] text-xs text-default-400">
              {t("form.look.noPhoto")}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              isLoading={processing}
              startContent={<Upload size={13} />}
              onPress={() => fileRef.current?.click()}
            >
              {src ? t("form.look.replacePhoto") : t("form.look.choosePhotoButton")}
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
                {t("common:actions.remove")}
              </Button>
            )}
            <span className="ml-auto text-[11px] text-default-400">{t("form.look.resized")}</span>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            aria-label={t("form.look.photo")}
            onChange={onFile}
          />
          {photoError && <p className="pl-1 text-xs text-danger">{photoError}</p>}
        </div>
      )}

      {error && <p className="mt-1.5 pl-1 text-xs text-danger">{error}</p>}
    </div>
  );
}
