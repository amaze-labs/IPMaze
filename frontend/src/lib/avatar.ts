// Avatar helpers — keep the heavy lifting (resize, encode) in the browser
// so the backend just stores the already-tiny payload.

export const AVATAR_SIZE = 128;
export const AVATAR_QUALITY = 0.85;

/**
 * Read a File, center-crop to a square and resize to `size × size`,
 * returning RAW base64 (no `data:image/...;base64,` prefix). The
 * backend stores raw base64; the prefix is reconstructed via
 * `avatarSrc` only when feeding it to <img src>.
 */
export async function fileToResizedAvatar(
  file: File,
  size = AVATAR_SIZE,
  quality = AVATAR_QUALITY,
): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("read error"));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("decode error"));
    i.src = dataUrl;
  });

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D not available");

  // Cover-fit: scale so the smaller dimension fills `size`, then
  // center-crop overflow on the longer axis.
  const ratio = Math.max(size / img.width, size / img.height);
  const w = img.width * ratio;
  const h = img.height * ratio;
  ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);

  const out = canvas.toDataURL("image/jpeg", quality);
  return out.replace(/^data:image\/[a-z]+;base64,/, "");
}

/** Build a `data:` URL for `<img src>`. Empty / null → null. */
export function avatarSrc(
  base64: string | null | undefined,
): string | null {
  if (!base64) return null;
  return `data:image/jpeg;base64,${base64}`;
}

/** Prefer the uploaded avatar, otherwise fall back to the backend-provided Gravatar URL. */
export function profileAvatarSrc(
  base64: string | null | undefined,
  gravatarUrl: string | null | undefined,
): string | null {
  return avatarSrc(base64) ?? gravatarUrl ?? null;
}
