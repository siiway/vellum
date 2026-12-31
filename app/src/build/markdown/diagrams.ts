// Optional build-time diagram rendering via Kroki (https://kroki.io).
// Disabled by default so private docs are never silently sent to an external
// HTTP service; when disabled, the client renders Mermaid locally in the
// browser. Enable via `diagrams: { kroki: true | "https://..." }` in config
// or `VELLUM_KROKI_URL`.
//
// When enabled, SVGs are memoized in memory and cached on disk under
// `<cacheDir>/kroki/` by content hash so repeat builds are fast and
// resilient. Failures degrade silently to client-side rendering.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DiagramsConfig } from "../../shared/types";
import { getBuildContext } from "../context";
import { memo } from "../memo";
import { sanitizeSvg, SVG_SANITIZER_VERSION } from "../sanitize-svg";

// Public Kroki endpoint used when `diagrams.kroki === true` and no
// VELLUM_KROKI_URL override is set.
const DEFAULT_KROKI = "https://kroki.io";

// Hard ceiling on the SVG we'll embed. Mermaid SVGs are typically a few KB to
// a few hundred KB; anything bigger smells like a runaway diagram and would
// bloat the page and its payload. Capped to half a megabyte.
const MAX_SVG_BYTES = 512 * 1024;

export type DiagramTheme = "light" | "dark";

// Resolves the Kroki base URL from config + env, or null when Kroki is off.
export function resolveKrokiBase(config?: DiagramsConfig): string | null {
  const setting = config?.kroki;
  if (setting === false) return null;
  if (typeof setting === "string") {
    const trimmed = setting.trim().replace(/\/+$/, "");
    return /^https?:\/\/[^/\s]+/i.test(trimmed) ? trimmed : null;
  }
  if (setting === true) {
    const env = process.env.VELLUM_KROKI_URL?.trim().replace(/\/+$/, "");
    return env && /^https?:\/\/[^/\s]+/i.test(env) ? env : DEFAULT_KROKI;
  }
  // Unconfigured: honour an explicit VELLUM_KROKI_URL env var, otherwise keep
  // builds offline / privacy-safe by default.
  const env = process.env.VELLUM_KROKI_URL?.trim().replace(/\/+$/, "");
  return env && /^https?:\/\/[^/\s]+/i.test(env) ? env : null;
}

export function renderMermaidSvg(
  code: string,
  theme: DiagramTheme = "light",
  krokiBase?: string | null,
): Promise<string | null> {
  const trimmed = code.trim();
  if (!trimmed) return Promise.resolve(null);
  const base =
    krokiBase !== undefined ? krokiBase : resolveKrokiBase(getBuildContext().config?.diagrams);
  if (!base) return Promise.resolve(null);

  // Mermaid's `%%{init: {'theme': 'dark'}}%%` directive at the head of the
  // source picks the palette. Kroki passes the source through to mermaid
  // verbatim, so prepending the directive is enough — no Kroki options to set.
  const source = theme === "dark" ? `%%{init: {'theme':'dark'}}%%\n${trimmed}` : trimmed;
  const hash = createHash("sha256")
    .update(`v${SVG_SANITIZER_VERSION}\0`)
    .update(base)
    .update("\0")
    .update(source)
    .digest("hex");
  return memo(`diagram:mermaid:${hash}`, () => fetchSvgCached(base, source, hash));
}

async function fetchSvgCached(
  krokiBase: string,
  source: string,
  hash: string,
): Promise<string | null> {
  const cacheDir = join(getBuildContext().cacheDir, "kroki");
  const cacheFile = join(cacheDir, `${hash}.svg`);
  try {
    const cached = await readFile(cacheFile, "utf8");
    if (cached && cached.length <= MAX_SVG_BYTES) {
      const clean = sanitizeSvg(cached, { allowForeignObject: true, allowStyle: true });
      if (clean) return clean;
    }
  } catch {
    // Cache miss.
  }

  const svg = await fetchSvg(krokiBase, source);
  if (svg) {
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(cacheFile, svg, "utf8");
    } catch {
      // Cache write failures are non-fatal.
    }
  }
  return svg;
}

async function fetchSvg(krokiBase: string, source: string): Promise<string | null> {
  const url = `${krokiBase.replace(/\/$/, "")}/mermaid/svg`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: source,
      // Cap Kroki's wait time so one slow diagram doesn't stall the build.
      signal: AbortSignal.timeout(20_000),
    });
    // 400 = syntactically invalid diagram; anything else is Kroki's problem.
    // Either way the client renders it (and shows mermaid's error).
    if (!res.ok) return null;
    const svg = await res.text();
    if (svg.length > MAX_SVG_BYTES) return null;
    if (!svg.startsWith("<svg") && !svg.startsWith("<?xml")) return null;
    const clean = sanitizeSvg(svg, { allowForeignObject: true, allowStyle: true });
    return clean || null;
  } catch {
    // Network/timeout/abort: degrade silently to client-side render.
    return null;
  }
}

// Convenience wrapper: render both palettes in parallel for the same diagram.
// Either side may come back null (Kroki disabled/down, invalid diagram, etc.)
// — the client falls back to its own mermaid render when both are missing for
// the current theme.
//
// The page holds both palettes at once, and Kroki's ids repeat: every
// diagram's root is `container`, and a diagram's two palettes share all of
// theirs. Each palette gets a prefix of its own.
export async function renderMermaidThemed(
  code: string,
  krokiBase?: string | null,
): Promise<{ light: string | null; dark: string | null }> {
  const base =
    krokiBase !== undefined ? krokiBase : resolveKrokiBase(getBuildContext().config?.diagrams);
  if (!base) return { light: null, dark: null };
  const [light, dark] = await Promise.all([
    renderMermaidSvg(code, "light", base),
    renderMermaidSvg(code, "dark", base),
  ]);
  const id = `mermaid-${createHash("sha256").update(code.trim()).digest("hex").slice(0, 12)}`;
  return {
    light: light && scopeIds(light, `${id}-light`),
    dark: dark && scopeIds(dark, `${id}-dark`),
  };
}

// Prefixes every id in the SVG, and what refers to one: `url(#…)`,
// `href="#…"`, ARIA id lists and the selectors in its `<style>`. Text that
// merely holds `#…`, such as a label or a link, stays as it is.
function scopeIds(svg: string, prefix: string): string {
  const ids = new Set(Array.from(svg.matchAll(/\sid="([^"]+)"/g), (m) => m[1]!));
  const scope = (id: string) => (ids.has(id) ? `${prefix}-${id}` : id);
  return svg
    .replace(/(\sid=")([^"]+)/g, (_, attr: string, id: string) => attr + scope(id))
    .replace(/url\(#([^)]+)\)/g, (_, id: string) => `url(#${scope(id)})`)
    .replace(/(\s(?:xlink:)?href="#)([^"]+)/g, (_, attr: string, id: string) => attr + scope(id))
    .replace(
      /(\saria-(?:labelledby|describedby)=")([^"]+)/g,
      (_, attr: string, list: string) => attr + list.split(" ").map(scope).join(" "),
    )
    .replace(
      /(<style[^>]*>)([\s\S]*?)(<\/style>)/g,
      (_, open: string, css: string, close: string) =>
        open +
        css.replace(/#([A-Za-z_][\w-]*)/g, (sel, id: string) =>
          ids.has(id) ? `#${scope(id)}` : sel,
        ) +
        close,
    );
}
