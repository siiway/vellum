// Where the build publishes the files the client reads at runtime, and helpers
// for normalizing `site.base` subpath prefixes and canonical URLs. The build
// writes them and the client fetches them, so both use these.

import type { RepoConfig, VellumConfig } from "./types";

function hasUnsafeBaseChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
    const ch = s[i]!;
    if (
      ch === "\\" ||
      ch === "?" ||
      ch === "#" ||
      ch === '"' ||
      ch === "'" ||
      ch === "<" ||
      ch === ">"
    ) {
      return true;
    }
  }
  return false;
}

// Normalizes `site.base` into a path prefix with a leading slash and NO
// trailing slash (e.g. `"/my-repo/"` → `"/my-repo"`), or `""` for root `"/"`.
// Rejects protocol URLs, protocol-relative paths, control characters,
// whitespace, HTML/delimiter characters, or traversal segments.
export function normalizeBase(base?: string): string {
  if (!base) return "";
  const trimmed = base.trim();
  if (!trimmed || trimmed === "/") return "";
  if (hasUnsafeBaseChars(trimmed) || trimmed.includes("://") || trimmed.startsWith("//")) {
    throw new Error(`Invalid site.base ${JSON.stringify(base)}: expected a path like "/docs/"`);
  }
  const stripped = trimmed.replace(/^\/+|\/+$/g, "");
  if (!stripped) return "";
  const segments = stripped.split("/");
  if (segments.some((s) => !s || s === "." || s === "..")) {
    throw new Error(`Invalid site.base ${JSON.stringify(base)}: contains invalid path segments`);
  }
  return `/${segments.join("/")}`;
}

// Unconditionally prepends `site.base` to a site-relative path (`"/guide"` →
// `"/docs/guide"`, `"/"` → `"/docs/"`, `"/api"` with base `"/api/"` →
// `"/api/api"`). Leaves external URLs and protocol-relative URLs unchanged.
// Use this whenever `path` is known to be unprefixed (all build emitters,
// config-relative asset URLs, and internal `/_vellum/*` paths) so top-level
// route segments that happen to equal `site.base` are never dropped.
export function prependSiteBase(path: string, base?: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  const b = normalizeBase(base);
  if (!b) return path;
  return path === "/" ? `${b}/` : `${b}${path}`;
}

// Idempotent base prefix helper for paths that may already include `site.base`.
export function withSiteBase(path: string, base?: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  const b = normalizeBase(base);
  if (!b) return path;
  if (path === b || path.startsWith(`${b}/`)) return path;
  return path === "/" ? `${b}/` : `${b}${path}`;
}

// Strips `site.base` from a pathname known to carry it (e.g. `location.pathname`
// or an emitted `canonicalUrl`) so build output paths and payload file names
// stay relative to the site root (`"/docs/guide"` → `"/guide"`, `"/docs/"` →
// `"/"`).
export function stripSiteBase(pathname: string, base?: string): string {
  const b = normalizeBase(base);
  if (!b) return pathname || "/";
  if (pathname === b || pathname === `${b}/`) return "/";
  if (pathname.startsWith(`${b}/`)) return pathname.slice(b.length);
  return pathname || "/";
}

// URL segment for a repo: `""` when mounted at site root (single-repo mode),
// otherwise `/{slug}`.
export function repoUrlPrefix(repo: Pick<RepoConfig, "slug" | "mountAtRoot">): string {
  return repo.mountAtRoot ? "" : `/${repo.slug}`;
}

// The page a repo's root URL redirects to (its `landingPage`), relative to
// the repo, or null when the root is the repo's own index.
export function landingPath(repo: Pick<RepoConfig, "landingPage"> | undefined): string | null {
  const path = repo?.landingPage?.replace(/^\/+|\/+$/g, "");
  return path && path !== "index" ? path : null;
}

// Localizes a site-level config nav href (which is written without `site.base`
// and typically without a locale prefix) into the reader's active locale and
// `site.base`, preserving explicit locale prefixes when authored.
export function localizeConfigHref(href: string, config: VellumConfig, localeCode: string): string {
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  const cut = href.search(/[?#]/);
  const rawPath = cut < 0 ? href : href.slice(0, cut);
  const suffix = cut < 0 ? "" : href.slice(cut);
  const parts = rawPath.split("/").filter(Boolean);
  const mountedSlugs = new Set(config.repos.filter((r) => !r.mountAtRoot).map((r) => r.slug));
  const hasExplicitLocale =
    !!parts[0] &&
    !mountedSlugs.has(parts[0]) &&
    config.site.locales.some(
      (l) => Boolean(l.prefix) && (l.prefix === parts[0] || l.code === parts[0]),
    );
  if (hasExplicitLocale) {
    return canonicalHref(prependSiteBase(rawPath, config.site.base) + suffix, config, localeCode);
  }
  const activeLocale = config.site.locales.find((l) => l.code === localeCode);
  const prefix = activeLocale?.prefix ? `/${activeLocale.prefix}` : "";
  const localized = `${prefix}${rawPath}`.replace(/\/+/g, "/") || "/";
  return canonicalHref(prependSiteBase(localized, config.site.base) + suffix, config, localeCode);
}

// The canonical form of an internal link, so the client can load its page
// directly instead of through a redirect. Follows the same rules as the
// build's `_redirects` (src/build/redirects.ts), except that a link without a
// locale gets the reader's locale (`localeCode`) rather than the default one.
// Links it doesn't recognise come back unchanged.
export function canonicalHref(href: string, config: VellumConfig, localeCode: string): string {
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  const cut = href.search(/[?#]/);
  const rawPath = cut < 0 ? href : href.slice(0, cut);
  const suffix = cut < 0 ? "" : href.slice(cut);
  const siteBase = config.site.base;
  const path = stripSiteBase(rawPath, siteBase);
  if (path.startsWith("/_vellum/") || path.startsWith("/assets/")) {
    return prependSiteBase(path, siteBase) + suffix;
  }

  const { locales, homepageRepo } = config.site;
  const parts = path.split("/").filter(Boolean);
  const rootRepo = config.repos.find((r) => r.mountAtRoot);
  const homeRepo = config.repos.find((r) => r.slug === homepageRepo);

  // Only non-root-mounted repos claim a top-level `/{slug}` URL segment.
  const slugs = new Set(config.repos.filter((r) => !r.mountAtRoot).map((r) => r.slug));
  let locale = locales.find((l) => l.prefix && l.prefix === parts[0]);
  if (!locale && parts[0] && !slugs.has(parts[0])) {
    locale = locales.find((l) => l.prefix && l.code === parts[0]);
  }
  if (locale) {
    parts.shift();
  } else {
    const first = parts[0];
    const known =
      !first || first === "search" || first === "languages" || !!rootRepo || slugs.has(first);
    if (!known) return href;
    // A locale without a prefix owns the unprefixed URLs.
    locale = locales.find((l) => !l.prefix) ?? locales.find((l) => l.code === localeCode);
  }
  const base = locale?.prefix ? `/${locale.prefix}` : "";

  // The landing page: /{prefix}, or its own landing page when the homepage
  // repo has one. Root-mounted repos never match `/{homepageRepo}` as an alias
  // for `/` because a page like `docs/docs.md` legitimately lives at `/docs`.
  const home =
    parts.length === 0 ||
    (!homeRepo?.mountAtRoot &&
      parts[0] === homepageRepo &&
      (parts.length === 1 || (parts[1] === "index" && !parts[2])));
  if (home) {
    const landing = landingPath(homeRepo);
    const target = landing
      ? `${base}${homeRepo ? repoUrlPrefix(homeRepo) : `/${homepageRepo}`}/${landing}`
      : base || "/";
    return prependSiteBase(target.replace(/\/+/g, "/"), siteBase) + suffix;
  }
  const landing = landingPath(config.repos.find((r) => !r.mountAtRoot && r.slug === parts[0]));
  if (parts.length === 1 && landing) parts.push(landing);
  const resolved = parts.length ? `${base}/${parts.join("/")}`.replace(/\/+/g, "/") : base || "/";
  return prependSiteBase(resolved, siteBase) + suffix;
}

// A page's bootstrap payload, used for client-side navigation. `pathname` is
// the page URL's path (with or without `site.base`); trailing slashes don't
// matter.
export function payloadPath(pathname: string, base?: string): string {
  return prependSiteBase(`/_vellum/pages/${pageFile(stripSiteBase(pathname, base))}.json`, base);
}

// The payload the client hydrates a page from: the page's payload without
// what its HTML already holds (leanAst).
export function hydrationPath(pathname: string, base?: string): string {
  return prependSiteBase(`/_vellum/hydrate/${pageFile(stripSiteBase(pathname, base))}.json`, base);
}

// The file name a page's payloads take after: its path, `index` for `/`.
function pageFile(pathname: string): string {
  return pathname.replace(/^\/+|\/+$/g, "") || "index";
}

const NOT_FOUND_PREFIX = "/_vellum/404/";

// The payload the client hydrates the 404 page from in one locale. It has a
// path of its own because the page is served at every URL without a page.
export function notFoundPayloadPath(localeCode: string, base?: string): string {
  return prependSiteBase(`${NOT_FOUND_PREFIX}${encodeURIComponent(localeCode)}.json`, base);
}

export function isNotFoundPayloadPath(pathname: string, base?: string): boolean {
  return stripSiteBase(pathname, base).startsWith(NOT_FOUND_PREFIX);
}

// The id of the link in a page's head to the payload the client hydrates the
// page from.
export const PAYLOAD_LINK_ID = "vellum-payload";

// The search index of one repo in one locale.
export function searchIndexPath(localeCode: string, repoSlug: string, base?: string): string {
  return prependSiteBase(
    `/_vellum/search/${encodeURIComponent(localeCode)}/${encodeURIComponent(repoSlug)}.json`,
    base,
  );
}

// The directory of a repo's published Vue components.
export function vueDir(repoSlug: string, base?: string): string {
  return prependSiteBase(`/_vellum/vue/${encodeURIComponent(repoSlug)}`, base);
}

// The source of a registered Vue component.
export function vueComponentPath(repoSlug: string, name: string, base?: string): string {
  return `${vueDir(repoSlug, base)}/${encodeURIComponent(name)}.vue`;
}

// The directory of a repo's published React components.
export function reactDir(repoSlug: string, base?: string): string {
  return prependSiteBase(`/_vellum/react/${encodeURIComponent(repoSlug)}`, base);
}

// A file the build bundled a repo's React components into: a component's
// module (`{Name}.js`), a chunk they share or a stylesheet
// (ReactComponentFiles).
export function reactFilePath(repoSlug: string, file: string, base?: string): string {
  return `${reactDir(repoSlug, base)}/${encodeURIComponent(file)}`;
}

// The directory of a repo's published media files (relative markdown images,
// and `public/` assets for non-root repos).
export function mediaDir(repoSlug: string, base?: string): string {
  return prependSiteBase(`/_vellum/media/${encodeURIComponent(repoSlug)}`, base);
}

// Percent-encodes each path segment while preserving `/` separators.
export function encodePathSegments(path: string): string {
  const leading = path.startsWith("/") ? "/" : "";
  const encoded = path
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
  return `${leading}${encoded}`;
}

// A repo media file URL. Each path segment is URI-encoded so spaces or unicode
// filenames produce valid URLs while preserving subdirectory structure.
export function mediaFilePath(repoSlug: string, relPath: string, base?: string): string {
  return `${mediaDir(repoSlug, base)}/${encodePathSegments(relPath.replace(/^\/+/, ""))}`;
}
