/** Mirror of `SITE_IMAGE_MAX_BASE64_CHARS` in `backend/models.py`: the
 *  largest raw base64 payload the API accepts for `Site.image_base64`. */
export const SITE_IMAGE_MAX_BASE64_CHARS = 500_000;

/** Long side of a resized site photo, in px. */
export const SITE_IMAGE_MAX_SIDE = 1280;

/** `Site.image_base64` is RAW base64 (no `data:` prefix): rebuild the data
 *  URL for an `<img>`. The stored bytes are whatever the operator uploaded,
 *  so the MIME type comes from the payload's magic bytes (PNG `\x89PNG`,
 *  GIF `GIF8`, WebP `RIFF`), JPEG otherwise. */
export function siteImageSrc(base64: string | null | undefined): string | null {
  if (!base64) return null;
  const mime = base64.startsWith("iVBOR")
    ? "image/png"
    : base64.startsWith("R0lGOD")
      ? "image/gif"
      : base64.startsWith("UklGR")
        ? "image/webp"
        : "image/jpeg";
  return `data:${mime};base64,${base64}`;
}

function loadImage(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("decode error"));
    img.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

const QUALITIES = [0.85, 0.75, 0.65, 0.55, 0.45];

/**
 * Resize a picked photo in the browser so the API only ever stores a
 * bounded payload: fit the long side to `SITE_IMAGE_MAX_SIDE`, encode as
 * JPEG and step the quality down (then the size) until the base64 fits
 * `SITE_IMAGE_MAX_BASE64_CHARS`. Returns RAW base64, no `data:` prefix —
 * the same storage convention as the avatar.
 */
export async function fileToSiteImage(file: File): Promise<string> {
  const img = await loadImage(file);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D not available");

  let side = SITE_IMAGE_MAX_SIDE;
  for (let attempt = 0; attempt < 6; attempt++) {
    const ratio = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    // JPEG has no alpha: paint a flat ground so a transparent PNG does not
    // come out black.
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of QUALITIES) {
      const raw = canvas.toDataURL("image/jpeg", q).replace(/^data:image\/[a-z]+;base64,/, "");
      if (raw.length <= SITE_IMAGE_MAX_BASE64_CHARS) return raw;
    }
    side = Math.round(side * 0.75);
  }
  throw new Error("Image too detailed to fit the size limit");
}
