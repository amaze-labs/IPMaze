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
