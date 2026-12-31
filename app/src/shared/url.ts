// Shared URL and property-key safety helpers used by both the static build
// and the browser client.

// Strip ASCII control characters (<= 0x20, 0x7f) before inspecting a URL's
// scheme. Browsers strip ASCII tabs, newlines, and leading/trailing C0
// controls per the WHATWG URL Standard, so `java\tscript:` and
// `\x01javascript:` execute as `javascript:` unless normalized first.
function stripControlAndSpace(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) out += s[i]!;
  }
  return out;
}

function hasControlOrBackslash(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c /* \ */) return true;
  }
  return false;
}

function urlScheme(url: string): string | null {
  const cleaned = stripControlAndSpace(url);
  const m = /^([a-z][a-z\d+.-]*):/i.exec(cleaned);
  return m ? m[1]!.toLowerCase() : null;
}

// Whether a link `href` is safe to render into an anchor or redirect target.
// Allows relative URLs, fragments, queries, protocol-relative URLs, and
// http(s) / mailto / tel schemes; blocks javascript:, vbscript:, data:, blob:,
// file:, etc.
export function isSafeHref(href: string): boolean {
  if (!href || !href.trim()) return false;
  const scheme = urlScheme(href);
  if (scheme === null) return true;
  return scheme === "http" || scheme === "https" || scheme === "mailto" || scheme === "tel";
}

// Whether a media/embed `src` is safe for an `<iframe>` or `<video>`.
// Allows relative URLs and http(s); blocks javascript:, data:, vbscript:, blob:.
export function isSafeEmbedSrc(src: string): boolean {
  if (!src || !src.trim()) return false;
  const scheme = urlScheme(src);
  return scheme === null || scheme === "http" || scheme === "https";
}

// Whether an image `src` is safe for `<img>` / `<Image>`.
// Allows relative URLs, http(s), and raster base64 `data:image/*` (not SVG).
export function isSafeImageSrc(src: string): boolean {
  if (!src || !src.trim()) return false;
  const cleaned = stripControlAndSpace(src);
  const scheme = urlScheme(cleaned);
  if (scheme === null || scheme === "http" || scheme === "https") return true;
  if (scheme === "data") {
    return /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(cleaned);
  }
  return false;
}

// Property names that must never be written onto plain objects from untrusted
// or author-supplied attribute maps / static config evaluators.
export function isUnsafePropKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

// Safe HTML element names allowed for FluentUI's polymorphic `as` prop in
// author-written markdown (blocks `<Link as="script">`, `<Card as="style">`,
// `as="iframe"`, `as="meta"`, `as="object"`, `as="embed"`, `as="link"`, etc.).
const SAFE_POLYMORPHIC_AS = new Set([
  "a",
  "article",
  "aside",
  "button",
  "code",
  "div",
  "em",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "img",
  "label",
  "li",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "span",
  "strong",
  "ul",
]);

export function isSafeAsProp(value: unknown): boolean {
  return typeof value === "string" && SAFE_POLYMORPHIC_AS.has(value.toLowerCase());
}

// Sanitizes the `?page=` return target used by the language picker so it can
// never redirect off-origin (blocks `//evil.com`, `/\evil.com`, `/%09/evil.com`,
// control characters, and `..` traversal). Returns a canonical same-origin
// `pathname + search`, or `""` when invalid.
export function sanitizeReturnPage(raw: string, origin: string): string {
  if (!raw || !raw.startsWith("/")) return "";
  // Reject control chars and backslashes before URL parsing: WHATWG URL
  // strips tabs/newlines (`/\t/evil.com` → `//evil.com`) and treats `\` as `/`
  // in special schemes (`/\evil.com` → `https://evil.com/`).
  if (hasControlOrBackslash(raw)) return "";
  if (raw.startsWith("//")) return "";
  const cut = raw.indexOf("?");
  const rawPath = cut < 0 ? raw : raw.slice(0, cut);
  // Reject traversal segments both raw and percent-encoded.
  for (const seg of rawPath.split("/")) {
    if (seg === "..") return "";
    try {
      if (decodeURIComponent(seg) === "..") return "";
    } catch {
      return "";
    }
  }
  try {
    const parsed = new URL(raw, origin);
    if (parsed.origin !== origin) return "";
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return "";
    return parsed.pathname + parsed.search;
  } catch {
    return "";
  }
}
