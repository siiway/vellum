// Docs page assembly: finds the page's source file, renders it, and gathers
// the chrome around it (sidebar, nav, last commit) into one bootstrap
// payload, which the build writes out as the page's HTML and JSON.
//
// The chrome loaders start together with the source read and the last-commit
// lookup starts as soon as the file is found; both overlap the markdown
// render. The loaders are memoized per repo, so every page after the first
// gets them for free.

import { posix } from "node:path";
import type {
  BootstrapPayload,
  ReactComponentFiles,
  RepoConfig,
  RepoRoute,
  VellumConfig,
} from "../shared/types";
import { localeSourcePrefix } from "../shared/types";
import {
  canonicalHref,
  encodePathSegments,
  mediaFilePath,
  prependSiteBase,
  repoUrlPrefix,
  stripSiteBase,
} from "../shared/paths";
import { isSafeHref, isSafeImageSrc } from "../shared/url";
import { componentNames, type Block, type Inline } from "../shared/markdown";
import {
  docsRootPrefix,
  fetchFirstSourceFile,
  isGitHub,
  lastCommit,
  listSourceFiles,
  readSourceFile,
} from "./sources";
import { normalizeInternal, renderMarkdown, splitHref } from "./markdown/index";
import { renderMermaidThemed, resolveKrokiBase } from "./markdown/diagrams";
import { extractCodeSlice, type CodeIncludeMeta } from "./markdown/ops-includes";
import { highlightCode } from "./markdown/highlight";
import type { LinkContext } from "./markdown/links";
import { loadXrefMap, type XrefMap } from "./xrefmap";
import { loadRepoNav, loadRepoSocialLinks, loadSidebar, neighbors } from "./sidebar";
import { loadVueComponents } from "./vue";
import type { ReactBundle } from "./react";
import { pageMarkdown } from "./page-markdown";
import { localeBase, markdownUrl } from "./routes";

// File extensions copied automatically when referenced via relative image
// paths (or non-root `public/` image paths) in markdown or frontmatter.
// Strictly allowlisted so active content (`.html`, `.js`, `.xhtml`, `.xml`,
// `.svgz`) can never be copied into `_vellum/media/` as same-origin XSS.
export const IMAGE_MEDIA_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".svg",
  ".ico",
  ".bmp",
]);

export type PageBuild =
  | {
      found: true;
      payload: BootstrapPayload;
      sourcePath: string;
      source: string;
      // The page's Markdown (page-markdown.ts).
      markdown: string;
      // Repo-relative media source path → output media path under
      // `/_vellum/media/{repoSlug}/` for relative images (and non-root
      // `public/` images) referenced by this page.
      media: Map<string, string>;
    }
  // `candidates` are the source paths that were tried.
  | { found: false; candidates: string[] };

// `react`: the repo's React components (react.ts). `sourceLocale`: the
// locale whose page to show, when the route's locale has no translation of
// it (fallbackLocale in routes.ts). The page is then that locale's, in the
// route locale's chrome, and its links stay in the route's locale.
export async function buildPagePayload(
  site: VellumConfig,
  route: RepoRoute,
  react: ReactBundle,
  sourceLocale?: string,
): Promise<PageBuild> {
  const defaultLocale = site.site.defaultLocale;
  const siteBase = site.site.base;

  // URL-side prefix (what appears in URLs and matches URL segments) and
  // source-side prefix (where files live on disk) are decoupled — the
  // default locale's files sit at the docs root regardless of whether its
  // URL prefix is set. See `localeSourcePrefix` for the rationale.
  const localeConfig = site.site.locales.find((l) => l.code === route.localeCode);
  const chromeLocale = localeConfig ?? {
    code: route.localeCode,
    label: route.localeCode,
    prefix: "",
  };
  const localeUrlPath = localeConfig?.prefix ?? "";
  const sourceCode = sourceLocale ?? route.localeCode;
  const sourceConfig = site.site.locales.find((l) => l.code === sourceCode);
  const localeSrcPath = sourceConfig
    ? localeSourcePrefix(sourceConfig, defaultLocale, route.repo)
    : "";
  const candidates = pageCandidates(route.repo, localeSrcPath, route.pagePath);

  // Nothing below needs the page source, so it all starts now.
  //
  // OPS xrefmap: best-effort. A missing or malformed map means xref tokens
  // render as monospace fallback text.
  const xrefMapP = loadXrefMap(route.repo).catch(() => null);
  const repoFilesP = listSourceFiles(route.repo).then((list) => new Set(list));
  const chromeP = Promise.all([
    loadSidebar(route.repo, chromeLocale, defaultLocale, site),
    loadRepoNav(route.repo, chromeLocale, defaultLocale, site),
    loadVueComponents(route.repo),
    loadRepoSocialLinks(route.repo),
  ]);
  // A missing page returns without awaiting it.
  chromeP.catch(() => {});
  repoFilesP.catch(() => {});

  const own = await fetchFirstSourceFile(route.repo, candidates);
  if (!own) return { found: false, candidates };
  const source = own.text;
  const matchedPath = own.path;

  // Last updated. Overlaps the markdown render; a failure only drops the
  // "last updated" line.
  const lastUpdatedP = lastCommit(route.repo, matchedPath).catch(() => null);

  // Locale-first base: `/{localeUrlPath}/{repoSlug}` (or `/{localeUrlPath}`
  // when `mountAtRoot` is set). Cross-repo xrefs (`@slug/...`) resolve into
  // the SAME locale as the current page.
  const repoSeg = repoUrlPrefix(route.repo);
  const repoUrlBase = `${localeUrlPath ? `/${localeUrlPath}` : ""}${repoSeg}`;
  // For a multi-repo homepage landing page (canonical `/{localeUrlPath}`
  // served from homepageRepo's index), the relative-link resolver still needs
  // to anchor at the repo slug — otherwise `./foo` becomes `/{prefix}/foo`
  // instead of `/{prefix}/{homepageRepo}/foo`.
  const canonicalNoBase = stripSiteBase(route.canonicalUrl, siteBase);
  const isShortHomepageCanonical =
    !route.repo.mountAtRoot &&
    route.repoSlug === site.site.homepageRepo &&
    route.pagePath === "index" &&
    (canonicalNoBase === "/" || canonicalNoBase === `/${localeUrlPath}`);
  const linkContext: LinkContext = {
    currentUrl: isShortHomepageCanonical
      ? prependSiteBase(repoUrlBase, siteBase)
      : route.canonicalUrl,
    repoUrlBase,
    localePrefix: localeUrlPath,
    localeCode: route.localeCode,
    // The directory the page was read from.
    localeSrcDir: localeSrcPath,
    otherLocales: site.site.locales
      .filter((l) => l.code !== sourceCode)
      .map((l) => ({
        srcDir: localeSourcePrefix(l, defaultLocale, route.repo),
        repoUrlBase: `${localeBase(l)}${repoSeg}`,
      }))
      .filter((l) => l.srcDir),
    // `drivers/index.md` served at `/repo/drivers` is a directory page too.
    pageIsIndex: route.pagePath === "index" || matchedPath.endsWith("/index.md"),
    siteBase,
    resolveXref: (slug, rest) => {
      const r = site.repos.find((x) => x.slug === slug);
      if (!r) return null;
      const targetBase = `${localeUrlPath ? `/${localeUrlPath}` : ""}${repoUrlPrefix(r)}`;
      return prependSiteBase(xrefUrl(targetBase, rest), siteBase);
    },
  };

  const [xrefMap, repoFiles] = await Promise.all([xrefMapP, repoFilesP]);

  const media = new Map<string, string>();
  const krokiBase = resolveKrokiBase(site.diagrams);
  const renderDiagram = krokiBase
    ? (code: string) => renderMermaidThemed(code, krokiBase)
    : undefined;

  // OPS [!INCLUDE]: resolve a path relative to the current page back through
  // renderMarkdown so nested directives keep working. Same base directory
  // for code includes — they only need the raw file bytes.
  const dir = posix.dirname(matchedPath);
  const includeBaseDir = dir === "." ? "" : dir;
  const rewriteImage = createImageRewriter(site, route.repo, includeBaseDir, repoFiles, media);

  const rendered = await renderMarkdown({
    source,
    linkContext,
    rewriteImage,
    renderDiagram,
    resolveInclude: (path) =>
      resolveInclude(site, route, includeBaseDir, path, linkContext, xrefMap, repoFiles, media),
    resolveCodeInclude: (meta) => resolveCodeInclude(route, includeBaseDir, meta),
    resolveXref: xrefResolver(xrefMap),
  });

  // Frontmatter often carries page links and image paths (VitePress
  // `hero.actions[].link`, `hero.image.src`, `features[].link`, and
  // MSLearnHome section items) that haven't gone through markdown rewriting.
  rewriteFrontmatterLinks(rendered.frontmatter, site, route, linkContext, rewriteImage);

  const [[sidebar, repoNav, repoComponents, repoSocialFromSource], lastUpdated] = await Promise.all(
    [chromeP, lastUpdatedP],
  );

  // The repo's React components the page uses. A name its VitePress theme
  // registers too stays the Vue component.
  const used = componentNames(rendered.ast);
  const reactComponents: Record<string, ReactComponentFiles> = {};
  for (const [name, files] of Object.entries(react.components)) {
    if (used.has(name) && !repoComponents.some((c) => c.name === name)) {
      reactComponents[name] = files;
    }
  }

  // Social-link resolution: prefer what we extracted from the repo's own
  // vellum.json / VitePress config; fall back to the per-repo config in
  // vellum.config.json (RepoConfig.socialLinks). The site-level fallback is
  // applied client-side in NavBar so we don't have to ship redundant data.
  const repoSocialLinks =
    repoSocialFromSource ?? (route.repo.socialLinks?.length ? route.repo.socialLinks : null);
  const { prev, next } = neighbors(sidebar, route);

  const editUrl = route.repo.editLinkPattern
    ? route.repo.editLinkPattern.replace(":path", relativeDocsPath(matchedPath, route.repo))
    : undefined;

  // Title resolution:
  //   frontmatter.title > first h1 > plain hero.name (already folded into rendered.title) > repo display name (for index) > derived from path
  const finalTitle =
    rendered.title ||
    (route.pagePath === "index" ? route.repo.displayName : titleFromPath(route.pagePath));

  // Description: frontmatter.description > plain hero.tagline (already folded into rendered.description) > repo.description
  const finalDescription =
    rendered.description || (route.pagePath === "index" ? route.repo.description : undefined);

  // Layout renders `page.meta.title` as the page's hero `<h1>` on standard
  // docs pages, so drop a duplicate leading `<h1>` in the body when its own
  // text matches `finalTitle` (reading text directly from `firstBlock.children`
  // so a leading `[!INCLUDE]` can never mismatch against `flatOutline`).
  // Preserve `firstBlock.id` on `meta.titleId` so `#custom-id` and search
  // section jumps still land on the page's `<h1>`.
  const layoutKind = rendered.frontmatter.layout;
  const isDocLayout =
    layoutKind !== "home" &&
    layoutKind !== "ms-learn" &&
    layoutKind !== "search" &&
    layoutKind !== "languages";
  const firstBlock = rendered.ast.blocks[0];
  const dedupeLeadingH1 =
    isDocLayout &&
    !!finalTitle &&
    firstBlock?.type === "heading" &&
    firstBlock.level === 1 &&
    inlinePlainText(firstBlock.children).trim().toLowerCase() === finalTitle.trim().toLowerCase();
  const ast = dedupeLeadingH1 ? { blocks: rendered.ast.blocks.slice(1) } : rendered.ast;
  const titleId = dedupeLeadingH1 && firstBlock.id ? firstBlock.id : undefined;

  return {
    found: true,
    sourcePath: matchedPath,
    source,
    markdown: pageMarkdown(source, rendered, linkContext, rewriteImage),
    media,
    payload: {
      config: site,
      route,
      sidebar,
      repoNav,
      repoSocialLinks,
      repoComponents,
      reactComponents: Object.keys(reactComponents).length ? reactComponents : undefined,
      // Pages are rendered light; the head script switches before first paint.
      initialTheme: "light",
      page: {
        ast,
        meta: {
          title: finalTitle,
          titleId,
          description: finalDescription,
          frontmatter: rendered.frontmatter,
          outline: rendered.outline,
          editUrl,
          lastUpdated,
          prev,
          next,
          markdownUrl: markdownUrl(route.canonicalUrl, siteBase),
          fallbackLocale: sourceCode === route.localeCode ? undefined : sourceCode,
        },
      },
    },
  };
}

// Rewrites image `src` values in markdown and frontmatter:
//   - Relative paths (`./diagram.png`, `../img/shot.svg`) pointing at a real
//     media file in the repo are recorded in `media` and rewritten to
//     `{base}/_vellum/media/{repoSlug}/{resolved}`.
//   - Root-relative paths (`/logo.svg`) matching `{docsRoot}public/...` stay
//     at `{base}/logo.svg` for root-mounted repos (whose `public/` is copied
//     to `outDir`), or copy into `{base}/_vellum/media/{repoSlug}/public/...`
//     for non-root repos so untrusted repos cannot overwrite site-root files.
//   - Other root-relative paths get `site.base` prepended.
//   - External URLs, `data:`, and unsafe schemes pass through untouched
//     (`ast.ts` rejects unsafe image sources).
function createImageRewriter(
  site: VellumConfig,
  repo: RepoConfig,
  baseDir: string,
  repoFiles: ReadonlySet<string>,
  media: Map<string, string>,
): (src: string) => string {
  const siteBase = site.site.base;
  const docsRoot = docsRootPrefix(repo.docsRoot);
  return (src: string): string => {
    if (!src || !isSafeImageSrc(src)) return src;
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(src)) return src;
    const [rawPath, suffix] = splitHref(src);
    if (!rawPath) return src;
    const decoded = safeDecodePath(rawPath);

    if (decoded.startsWith("/")) {
      // Reject decoded paths starting with `//` (e.g. `/%2fevil.example/...`),
      // which would otherwise become protocol-relative cross-origin URLs.
      if (decoded.startsWith("//")) return src;
      const trimmed = decoded.replace(/^\/+/, "");
      const ext = posix.extname(trimmed).toLowerCase();
      const publicSource = `${docsRoot}public/${trimmed}`;
      if (trimmed && repoFiles.has(publicSource)) {
        if (repo.mountAtRoot && !isGitHub(repo)) {
          return prependSiteBase(encodePathSegments(`/${trimmed}`), siteBase) + suffix;
        }
        // Only copy allowlisted image media types into `_vellum/media/` so an
        // untrusted repo cannot publish `.html`/`.js` files under our origin.
        if (IMAGE_MEDIA_EXTS.has(ext)) {
          const mediaRel = `public/${trimmed}`;
          media.set(publicSource, mediaRel);
          return mediaFilePath(repo.slug, mediaRel, siteBase) + suffix;
        }
      }
      return prependSiteBase(encodePathSegments(`/${trimmed}`), siteBase) + suffix;
    }

    const resolved = resolveRelativePath(baseDir, decoded);
    if (!resolved) return src;
    const ext = posix.extname(resolved).toLowerCase();
    if (!IMAGE_MEDIA_EXTS.has(ext) || !repoFiles.has(resolved)) return src;
    media.set(resolved, resolved);
    return mediaFilePath(repo.slug, resolved, siteBase) + suffix;
  };
}

function safeDecodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

// The URL a cross-repo link `@{slug}/{rest}` leads to, under that repo's URL
// `base`. Like a link to a page of the same repo, `.md` and a final `index`
// are dropped, ahead of any `#hash` or `?query`.
export function xrefUrl(base: string, rest: string): string {
  const [path, suffix] = splitHref(rest);
  const page = path.replace(/\.md$/i, "").replace(/(^|\/)index$/i, "$1");
  return `${base}/${page}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1") + suffix;
}

function pageCandidates(repo: RepoConfig, localePath: string, pagePath: string): string[] {
  const base = docsRootPrefix(repo.docsRoot);
  const loc = localePath ? `${localePath}/` : "";
  const path = pagePath.replace(/^\/+/, "");
  const list = new Set<string>();
  list.add(`${base}${loc}${path}.md`);
  list.add(`${base}${loc}${path}/index.md`);
  if (path === "index") {
    list.add(`${base}${loc}index.md`);
    list.add(`${base}${loc}README.md`);
  }
  return [...list].map((p) => p.replace(/\/+/g, "/"));
}

function relativeDocsPath(matched: string, repo: RepoConfig): string {
  const base = docsRootPrefix(repo.docsRoot);
  return matched.startsWith(base) ? matched.slice(base.length) : matched;
}

function titleFromPath(p: string): string {
  const name = p.split("/").pop() ?? p;
  return name.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function inlinePlainText(nodes: Inline[]): string {
  let out = "";
  for (const n of nodes) {
    switch (n.type) {
      case "text":
      case "code":
        out += n.value;
        break;
      case "br":
        out += " ";
        break;
      case "strong":
      case "em":
      case "del":
      case "link":
      case "element":
      case "reactComponent":
        out += inlinePlainText(n.children);
        break;
      case "image":
        out += n.alt;
        break;
      case "xref":
        out += n.display ?? n.target;
        break;
      case "html":
        // Strip tags (e.g. `<sup>1</sup>`) while keeping visible text.
        out += n.value.replace(/<[^>]*>/g, "");
        break;
      default:
        break;
    }
  }
  return out;
}

function xrefResolver(xrefMap: XrefMap | null) {
  if (!xrefMap) return undefined;
  return (uid: string) => {
    const hit = Object.hasOwn(xrefMap.byUid, uid) ? xrefMap.byUid[uid] : undefined;
    return hit ? { href: hit.href, name: hit.name } : null;
  };
}

// Walks frontmatter and rewrites any `link` property under hero.actions[],
// features[] (HomeLayout), and getStarted/products/roles/resources items[]
// (MSLearnHome), plus local image paths in hero.image, feature icons, and
// OG image fields. Mutates in place.
function rewriteFrontmatterLinks(
  front: Record<string, unknown>,
  site: VellumConfig,
  route: RepoRoute,
  ctx: LinkContext,
  rewriteImage: (src: string) => string,
): void {
  const isHomepage = route.repoSlug === site.site.homepageRepo;
  const rewriteList = (list: unknown, allowSiteLevel: boolean) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      if (typeof obj.link === "string") {
        obj.link = resolveFrontmatterLink(obj.link, site, route.localeCode, ctx, allowSiteLevel);
      }
      if (obj.icon && typeof obj.icon === "object") {
        const iconObj = obj.icon as Record<string, unknown>;
        if (typeof iconObj.src === "string") iconObj.src = rewriteImage(iconObj.src);
      } else if (
        typeof obj.icon === "string" &&
        (obj.icon.includes("/") || obj.icon.includes("."))
      ) {
        obj.icon = rewriteImage(obj.icon);
      }
    }
  };
  const hero = front.hero as { actions?: unknown; image?: unknown } | undefined;
  rewriteList(hero?.actions, isHomepage);
  if (hero?.image && typeof hero.image === "object") {
    const img = hero.image as Record<string, unknown>;
    if (typeof img.src === "string") img.src = rewriteImage(img.src);
  }
  rewriteList(front.features, isHomepage);
  for (const key of ["getStarted", "products", "roles", "resources"] as const) {
    const section = front[key] as { items?: unknown } | undefined;
    rewriteList(section?.items, true);
  }
  for (const imgKey of ["image", "cover", "ogImage", "og_image"] as const) {
    if (typeof front[imgKey] === "string") {
      front[imgKey] = rewriteImage(front[imgKey] as string);
    }
  }
}

// Resolves a frontmatter `link`. Unsafe schemes (`javascript:`, `data:`,
// `vbscript:`, including control-char obfuscation) are cleared to `""`.
// When `allowSiteLevel` is true (homepage repo or `ms-learn` landing grids),
// site-level links (`/`, `/zh/`, `/prism/`, `/search`, `/languages`, with or
// without `.md` / `/index`) canonicalize via `canonicalHref`; repo-local links
// resolve against the current repo via `normalizeInternal`.
export function resolveFrontmatterLink(
  link: string,
  site: VellumConfig,
  localeCode: string,
  ctx: LinkContext,
  allowSiteLevel = false,
): string {
  if (!isSafeHref(link)) return "";
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(link)) return link;
  if (allowSiteLevel && link.startsWith("/")) {
    const [rawPath, suffix] = splitHref(link);
    const cleanPath = rawPath.replace(/\.md$/i, "").replace(/(^|\/)index$/i, "$1") || "/";
    const parts = cleanPath.split("/").filter(Boolean);
    // Only non-root-mounted repos claim a top-level `/{slug}` URL segment.
    const slugs = new Set(site.repos.filter((r) => !r.mountAtRoot).map((r) => r.slug));
    const locales = site.site.locales;
    const rest = [...parts];
    if (
      rest[0] &&
      !slugs.has(rest[0]) &&
      locales.some((l) => Boolean(l.prefix) && (l.prefix === rest[0] || l.code === rest[0]))
    ) {
      rest.shift();
    }
    const target = rest[0];
    if (!target || slugs.has(target) || target === "search" || target === "languages") {
      return canonicalHref(
        `${prependSiteBase(cleanPath, site.site.base)}${suffix}`,
        site,
        localeCode,
      );
    }
  }
  return normalizeInternal(link, ctx);
}

// OPS [!INCLUDE]: fetch the referenced markdown and re-render through the
// same pipeline so directives nested inside the include (more includes,
// mermaid, xref, …) keep working. We pass `null` for xref/include resolvers
// after the first level to break runaway recursion cheaply.
async function resolveInclude(
  site: VellumConfig,
  route: RepoRoute,
  baseDir: string,
  relPath: string,
  linkContext: LinkContext,
  xrefMap: XrefMap | null,
  repoFiles: ReadonlySet<string>,
  media: Map<string, string>,
): Promise<Block[] | null> {
  const path = resolveRelativePath(baseDir, relPath);
  if (!path) return null;
  const source = await readSourceFile(route.repo, path);
  if (!source) return null;

  const includeDir = posix.dirname(path);
  const codeBaseDir = includeDir === "." ? "" : includeDir;
  const krokiBase = resolveKrokiBase(site.diagrams);
  const innerRendered = await renderMarkdown({
    source,
    linkContext,
    rewriteImage: createImageRewriter(site, route.repo, codeBaseDir, repoFiles, media),
    renderDiagram: krokiBase ? (code) => renderMermaidThemed(code, krokiBase) : undefined,
    // Deliberately omit recursive markdown include resolvers while still
    // allowing code-includes inside an included snippet.
    resolveCodeInclude: (meta) => resolveCodeInclude(route, codeBaseDir, meta),
    resolveXref: xrefResolver(xrefMap),
  });
  return innerRendered.ast.blocks;
}

// OPS [!code-lang]: fetch the source file, slice per the directive, syntax-
// highlight, and return a code block ready to splice into the parent AST.
async function resolveCodeInclude(
  route: RepoRoute,
  baseDir: string,
  meta: CodeIncludeMeta,
): Promise<Extract<Block, { type: "code" }> | null> {
  const path = resolveRelativePath(baseDir, meta.path);
  if (!path) return null;
  const source = await readSourceFile(route.repo, path);
  if (!source) return null;

  const slice = extractCodeSlice(source, meta);
  if (!slice) return null;
  const info = slice.highlightLines.length
    ? `${meta.lang} {${slice.highlightLines.join(",")}}`
    : meta.lang;
  const html = await highlightCode(slice.code, info);
  // highlightCode wraps in scaffolding; extract just the inner <pre> like ast.ts does.
  const start = html.indexOf("<pre");
  const end = html.lastIndexOf("</pre>");
  const inner = start >= 0 && end >= 0 ? html.slice(start, end + "</pre>".length) : html;

  return {
    type: "code",
    lang: meta.lang,
    filename: meta.filename ?? path.split("/").pop(),
    showLineNumbers: false,
    highlightLines: slice.highlightLines,
    code: slice.code,
    html: inner,
  };
}

// Collapse `../` segments against a docs-root-relative directory. Returns null
// when the result escapes the repo root (defence against `../../../etc/passwd`
// style traversal in author-controlled INCLUDE or image paths).
function resolveRelativePath(baseDir: string, relPath: string): string | null {
  if (relPath.includes("\\") || /^[a-zA-Z]:/.test(relPath)) return null;
  const parts = `${baseDir}/${relPath}`.split("/").filter((p) => p && p !== ".");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") {
      if (!out.length) return null;
      out.pop();
    } else {
      out.push(p);
    }
  }
  return out.join("/");
}
