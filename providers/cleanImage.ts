/**
 * Vega Komix - Maximum Resolution & High-Fidelity Image URL Cleaner
 *
 * Strips all CDN resizing parameters, downscaling suffixes, and thumbnail markers
 * to guarantee 100% full original uncompressed resolution.
 *
 * Handles:
 * - Dimension suffixes: e.g. -350x476, -193x278, -1200x800
 * - WordPress auto-scale suffixes: -scaled, -scaled-1200x800
 * - CDN resizing query parameters:
 *   ?resize=..., ?w=..., ?width=..., ?h=..., ?height=..., ?quality=..., ?q=...,
 *   ?format=webp&w=..., ?strip=..., ?fit=..., ?crop=..., ?zoom=...
 */

function getFileName(url: string): string {
  try {
    const parsed = new URL(url.startsWith("//") ? `https:${url}` : url);
    return (parsed.pathname.split("/").pop() || "").toLowerCase();
  } catch {
    return (url.split(/[?#]/)[0].split("/").pop() || "").toLowerCase();
  }
}

export function cleanHighResImageUrl(url: string): string {
  if (!url) return "";
  let clean = url.trim();
  if (/^data:/i.test(clean)) return "";

  // Filter only actual placeholders / tracking pixels / vector UI assets.
  // Do not reject a valid CDN URL just because its host or path happens to
  // contain words like "loading" or "spinner".
  const fileName = getFileName(clean);
  if (
    !fileName ||
    fileName.includes("dflazy") ||
    /(?:^|[-_.])1x1(?:[-_.]|$)/.test(fileName) ||
    /^(?:spinner|loading|placeholder|blank|transparent)\.(?:gif|png|jpe?g|webp|svg)$/i.test(fileName) ||
    fileName.endsWith(".svg")
  ) {
    return "";
  }

  // 1. Strip WordPress & CDN dimension suffixes from filename before extension
  // e.g., -scaled, -scaled-1200x800, -350x476, -193x278, -1200x800
  clean = clean.replace(/-scaled(?:-\d+x\d+)?(\.[a-zA-Z0-9]+)(\?|#|$)/i, "$1$2");
  clean = clean.replace(/-\d+x\d+(\.[a-zA-Z0-9]+)(\?|#|$)/i, "$1$2");

  // 2. Strip CDN downscaling & quality reduction query parameters
  const isProtocolRelative = clean.startsWith("//");
  const testUrl = isProtocolRelative ? `https:${clean}` : clean;
  if (/^https?:\/\//i.test(testUrl)) {
    try {
      const parsed = new URL(testUrl);
      const paramsToRemove = [
        "resize",
        "w",
        "width",
        "h",
        "height",
        "quality",
        "q",
        "strip",
        "fit",
        "crop",
        "max-width",
        "max-height",
        "zoom",
      ];
      let removedAny = false;
      for (const p of paramsToRemove) {
        if (parsed.searchParams.has(p)) {
          parsed.searchParams.delete(p);
          removedAny = true;
        }
      }

      // If format=webp was passed as part of downscaling / format conversion by CDN
      if (
        parsed.searchParams.get("format")?.toLowerCase() === "webp" &&
        (removedAny ||
          parsed.hostname.includes("wp.com") ||
          parsed.hostname.includes("wordpress.com") ||
          parsed.hostname.includes("i0.wp.com") ||
          parsed.hostname.includes("i1.wp.com") ||
          parsed.hostname.includes("i2.wp.com"))
      ) {
        parsed.searchParams.delete("format");
        removedAny = true;
      }

      if (removedAny) {
        // Use URL serialization so hashes, parameter order and unrelated
        // signed/encoded query values are preserved.
        const serialized = parsed.toString();
        clean = isProtocolRelative
          ? serialized.replace(/^https?:/, "")
          : serialized;
      }
    } catch {
      // Regex fallback if URL constructor fails
      clean = clean.replace(
        /([?&])(?:resize|w|width|h|height|quality|q|strip|fit|crop|max-width|max-height|zoom)=[^&#]*/gi,
        "$1",
      );
      clean = clean.replace(/([?&])format=webp(?=[&#]|$)/gi, "$1");
      clean = clean.replace(/[?&]+(?=#|$)/, "").replace(/\?&/, "?").replace(/&&+/g, "&");
    }
  }

  return clean.trim();
}

export function cleanThumbnailUrl(url: string): string {
  return cleanHighResImageUrl(url);
}
