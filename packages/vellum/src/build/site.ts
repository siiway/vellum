// The static site build. Renders every page of every repo to HTML (plus the
// JSON payload client-side navigation swaps in, a lean one the client
// hydrates the HTML from, and the page's Markdown) under `outDir` (default
// `dist/site`), next to a copy of the client bundle.
//
// The work is per repo: `renderRepo` writes a repo's pages, its media/public
// assets, its search indexes and its Vue and React components, and records its
// commit and page list in `stateFile`. Everything else depends only on the
// config and those page lists, so `updateSite` can re-render just the repos
// whose commit changed and keep the rest of the previous build.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import type { BootstrapPayload, LocaleConfig, RepoConfig, VellumConfig } from "../shared/types";
import { contentKey, leanAst } from "../shared/markdown";
import {
  hydrationPath,
  landingPath,
  mediaDir,
  notFoundPayloadPath,
  payloadPath,
  prependSiteBase,
  reactDir,
  reactFilePath,
  repoUrlPrefix,
  searchIndexPath,
  stripSiteBase,
  vueComponentPath,
  vueDir,
} from "../shared/paths";
import { t } from "../shared/i18n";
import { readClientAssets } from "./assets";
import { loadConfig } from "./config";
import {
  createBuildContext,
  DEFAULT_APP_ROOT,
  runWithBuildContext,
  type BuildContext,
} from "./context";
import { buildPagePayload, IMAGE_MEDIA_EXTS } from "./page";
import { renderPage, type Hydration, type RenderOptions } from "./ssr";
import {
  fallbackLocale,
  htmlFile,
  listRepoPages,
  localeBase,
  markdownUrl,
  pageRoute,
  stubRoute,
} from "./routes";
import { buildSearchIndex, type IndexPage } from "./search-index";
import { loadVueComponents } from "./vue";
import { bundleReactComponents, importReactComponents } from "./react";
import { buildRedirects } from "./redirects";
import { buildHeaders } from "./headers";
import { buildAgentFiles } from "./agents";
import { redirectPage, rootPage } from "./root-page";
import { sanitizeSvg } from "./sanitize-svg";
import { buildRobots, buildSitemap } from "./sitemap";
import {
  appSha,
  docsRootPrefix,
  hasClone,
  headSha,
  isGitHub,
  isWorkingTreeClean,
  listSourceFiles,
  readSourceBytes,
  readSourceFile,
  remoteSha,
  syncRepo,
} from "./sources";

// Pages rendered at once.
const CONCURRENCY = 8;

// Top-level paths owned by Vellum that a repo's `public/` directory must not
// overwrite (checked case-insensitively so Windows/macOS filesystems cannot
// collide with `_VELLUM`, `Assets`, `_REDIRECTS`, etc.).
const RESERVED_PUBLIC_ROOTS = new Set([
  "_vellum",
  "assets",
  "_redirects",
  "_headers",
  ".well-known",
  "robots.txt",
  "sitemap.xml",
  "404.html",
]);

export interface SiteContextOptions {
  rootDir?: string;
  config?: VellumConfig;
  configPath?: string;
  outDir?: string;
  clientDir?: string;
  sourcesDir?: string;
  cacheDir?: string;
  stateFile?: string;
  stageDir?: string;
}

export interface BuildSiteOptions extends SiteContextOptions {
  fetch: boolean;
}

interface RepoState {
  // The commit the repo's pages were rendered from ("local" for local repos).
  sha: string;
  // Page paths per locale code.
  pages: Record<string, string[]>;
  // The paths of the pages each locale shows another locale's page at, as it
  // has no translation of them, per locale code.
  fallbacks: Record<string, string[]>;
}

// What the last build rendered. Not deployed.
interface BuildState {
  // The commit of this repository (app, config, local docs) it was built
  // from; null when it wasn't built from a git checkout.
  app: string | null;
  // The client build its pages link (ClientAssets.id).
  client: string;
  repos: Record<string, RepoState>;
}

async function resolveSiteContext(
  options: SiteContextOptions,
): Promise<{ ctx: BuildContext; site: VellumConfig }> {
  const rootDir = resolve(options.rootDir ?? DEFAULT_APP_ROOT);
  const site = options.config ?? (await loadConfig(rootDir, options.configPath)).config;
  const ctx = createBuildContext({
    rootDir,
    config: site,
    outDir: options.outDir,
    clientDir: options.clientDir,
    sourcesDir: options.sourcesDir,
    cacheDir: options.cacheDir,
    stateFile: options.stateFile,
    stageDir: options.stageDir,
  });
  return { ctx, site };
}

// Clones (or, with `fetch`, updates) every GitHub repo and renders the whole
// site. Needs the client build in `clientDir`.
export async function buildSite(options: BuildSiteOptions): Promise<void> {
  const { ctx, site } = await resolveSiteContext(options);
  return runWithBuildContext(ctx, async () => {
    const customCssFiles = await readCustomCss(ctx, site);
    const opts = await renderOptions(
      ctx,
      site,
      customCssFiles.map((c) => c.url),
    );
    // Until this build is complete, there's no build to update.
    await rm(ctx.stateFile, { force: true });
    // Emptied rather than removed: a dev/preview server may be watching it.
    await mkdir(ctx.outDir, { recursive: true });
    for (const entry of await readdir(ctx.outDir)) {
      await rm(join(ctx.outDir, entry), { recursive: true, force: true });
    }
    // The Vite manifest is only for the build.
    await cp(ctx.clientDir, ctx.outDir, {
      recursive: true,
      filter: (src) => basename(src) !== ".vite",
    });
    for (const css of customCssFiles) {
      await writeOut(css.outPath, css.content, ctx.outDir, site.site.base);
    }

    // Without `fetch`, a repo is still cloned when it has no clone of the
    // repository the config names.
    await Promise.all(
      site.repos.map(async (repo) => {
        if (options.fetch || (isGitHub(repo) && !(await hasClone(repo)))) await syncRepo(repo);
      }),
    );

    const repos: Record<string, RepoState> = {};
    for (const repo of site.repos) {
      console.log(`[vellum] rendering ${repo.slug}`);
      repos[repo.slug] = await renderRepo(ctx, site, repo, opts);
    }
    await writeSiteFiles(ctx, site, opts, repos);
    // Only stamp the git HEAD sha when the working tree is clean so a later
    // clean `update` never reuses pages built with local edits.
    const app = (await isWorkingTreeClean(ctx.rootDir)) ? await appSha(ctx.rootDir) : null;
    await writeState(ctx.stateFile, { app, client: opts.assets.id, repos });
  });
}

export interface UpdateResult {
  // Repos re-rendered.
  changed: string[];
  // Repos that couldn't be checked or rendered. Each keeps the pages it had.
  failed: string[];
}

// Re-renders the GitHub repos whose commit changed since the last build.
// Returns null when there's no last build to update, or it was built from
// another commit of this repository (or the commit can't be told); then only
// a full build is correct.
//
// One repo failing (its branch is gone, a page throws) doesn't hold up the
// others: it's rendered into a staging directory first, so on a failure its
// last pages stay as they were.
export async function updateSite(options: SiteContextOptions = {}): Promise<UpdateResult | null> {
  const { ctx, site } = await resolveSiteContext(options);
  return runWithBuildContext(ctx, async () => {
    const state = await readState(ctx.stateFile);
    const app = await appSha(ctx.rootDir);
    if (!state || !app || state.app !== app || !(await isWorkingTreeClean(ctx.rootDir))) {
      return null;
    }
    if (!existsSync(ctx.outDir) || !existsSync(join(ctx.clientDir, ".vite", "manifest.json"))) {
      return null;
    }
    if (
      Object.keys(state.repos).length !== site.repos.length ||
      site.repos.some((repo) => !state.repos[repo.slug])
    ) {
      return null;
    }
    const customCssFiles = await readCustomCss(ctx, site);
    const opts = await renderOptions(
      ctx,
      site,
      customCssFiles.map((c) => c.url),
    );
    // dist/client was rebuilt since: outDir has the old bundles, which new
    // pages wouldn't link.
    if (state.client !== opts.assets.id) return null;

    const failed: string[] = [];
    const fail = (repo: RepoConfig, e: unknown) => {
      failed.push(repo.slug);
      console.error(
        `[vellum] ${repo.slug} failed, keeping its last pages: ${(e as Error).message}`,
      );
    };

    const remote = await Promise.all(
      site.repos.map(async (repo) => {
        if (!isGitHub(repo)) return null;
        try {
          return await remoteSha(repo);
        } catch (e) {
          fail(repo, e);
          return null;
        }
      }),
    );
    const outdated = site.repos.filter(
      (repo, i) => remote[i] != null && remote[i] !== state.repos[repo.slug]!.sha,
    );

    const changed: string[] = [];
    for (const repo of outdated) {
      console.log(`[vellum] ${repo.slug} changed, rendering`);
      await rm(ctx.stageDir, { recursive: true, force: true });
      await mkdir(ctx.stageDir, { recursive: true });
      try {
        await syncRepo(repo);
        const next = await renderRepo(ctx, site, repo, opts, ctx.stageDir);
        await removeRepo(ctx, site, repo, state.repos[repo.slug]!);
        await cp(ctx.stageDir, ctx.outDir, { recursive: true });
        state.repos[repo.slug] = next;
        changed.push(repo.slug);
      } catch (e) {
        fail(repo, e);
      } finally {
        await rm(ctx.stageDir, { recursive: true, force: true });
      }
    }
    if (changed.length) {
      await writeSitemap(ctx, site, opts, state.repos);
      await writeState(ctx.stateFile, state);
    }
    return { changed, failed };
  });
}

async function renderOptions(
  ctx: BuildContext,
  site: VellumConfig,
  customCss: string[] = [],
): Promise<RenderOptions> {
  const origin = site.site.url?.replace(/\/+$/, "") || null;
  if (!origin) {
    console.warn("[vellum] site.url is not set: no sitemap or agent files, root-relative URLs");
  } else if (!isOrigin(origin)) {
    // Before a build starts deleting anything.
    throw new Error(
      `site.url must be an origin like "https://docs.example.com", not ${JSON.stringify(site.site.url)}`,
    );
  }
  return {
    assets: await readClientAssets(ctx.clientDir, site.site.base),
    origin,
    ...(customCss.length ? { customCss } : {}),
  };
}

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      /^https?:$/.test(url.protocol) &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      !url.username
    );
  } catch {
    return false;
  }
}

interface CustomCssFile {
  outPath: string;
  url: string;
  content: string;
}

async function readCustomCss(ctx: BuildContext, site: VellumConfig): Promise<CustomCssFile[]> {
  const entries = site.site.customCss ?? [];
  if (!entries.length) return [];
  const rootReal = await realpath(ctx.rootDir);
  const rootPrefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  const out: CustomCssFile[] = [];
  for (const rel of entries) {
    const full = await realpath(resolve(rootReal, rel));
    if (full !== rootReal && !full.startsWith(rootPrefix)) {
      throw new Error(`site.customCss entry ${JSON.stringify(rel)} escapes the project root`);
    }
    const content = await readFile(full, "utf8");
    const hash = createHash("sha256").update(content, "utf8").digest("hex").slice(0, 8);
    const outPath = `assets/custom-${hash}.css`;
    out.push({ outPath, url: prependSiteBase(`/${outPath}`, site.site.base), content });
  }
  return out;
}

// --- Repos --------------------------------------------------------------------

// Writes under `root`: `ctx.outDir`, or the staging directory of an update.
async function renderRepo(
  ctx: BuildContext,
  site: VellumConfig,
  repo: RepoConfig,
  opts: RenderOptions,
  root = ctx.outDir,
): Promise<RepoState> {
  const siteBase = site.site.base;

  // For local root-mounted repos (single-repo mode), copy `{docsRoot}/public/*`
  // to the site root before writing rendered pages (matching VitePress).
  // Remote GitHub repos never write arbitrary files to the site root: their
  // referenced `public/` images go through the allowlisted, SVG-sanitized
  // `_vellum/media/{slug}/public/` path instead.
  if (repo.mountAtRoot && !isGitHub(repo)) {
    await copyRootPublicFiles(repo, root, siteBase);
  }

  const pages = await listRepoPages(site, repo);
  const rendered: Record<string, string[]> = {};
  const fallbacks: Record<string, string[]> = {};
  // The pages each locale's search index holds, by locale code.
  const indexes = new Map<string, IndexPage[]>(site.site.locales.map((l) => [l.code, []]));
  // Referenced relative images (and non-root `public/` images) across pages.
  const repoMedia = new Map<string, string>();

  // First: the pages render the components, and the head of a page that
  // uses one links its files. One that doesn't build fails the repo, like a
  // page that doesn't render.
  const react = await bundleReactComponents(repo, opts.assets, siteBase);
  for (const [file, content] of react.files) {
    await writeOut(reactFilePath(repo.slug, file, siteBase), content, root, siteBase);
  }
  importReactComponents(repo, react);

  // Renders a page in `locale`, from `source`'s page when that's another
  // locale. False for an empty file, which has no page.
  const render = async (locale: LocaleConfig, pagePath: string, source?: string) => {
    const route = pageRoute(site, repo, locale, pagePath);
    let build;
    try {
      build = await buildPagePayload(site, route, react, source);
    } catch (e) {
      throw new Error(`Rendering ${route.canonicalUrl} failed: ${(e as Error).message}`, {
        cause: e,
      });
    }
    if (!build.found) return false;
    for (const [srcPath, mediaRel] of build.media) {
      repoMedia.set(srcPath, mediaRel);
    }
    await writePage(build.payload, opts, root, siteBase, build.markdown);
    indexes.get(locale.code)!.push({
      url: route.canonicalUrl,
      path: build.sourcePath,
      raw: build.source,
      fallback: source !== undefined,
    });
    return true;
  };

  for (const locale of site.site.locales) {
    const done: string[] = [];
    await pool(pages[locale.code] ?? [], async (pagePath) => {
      if (await render(locale, pagePath)) done.push(pagePath);
    });
    rendered[locale.code] = done.sort();
  }

  // A page a locale has no translation of is still at its URL there, showing
  // another locale's page (fallbackLocale), so a link to it or a switch to
  // that locale doesn't end in a 404.
  const own = new Map(site.site.locales.map((l) => [l.code, new Set(rendered[l.code])]));
  const every = [...new Set(Object.values(rendered).flat())].sort();
  for (const locale of site.site.locales) {
    const done: string[] = [];
    const missing = every.filter((pagePath) => !own.get(locale.code)!.has(pagePath));
    await pool(missing, async (pagePath) => {
      const source = fallbackLocale(site, (code) => own.get(code)!.has(pagePath))!;
      if (await render(locale, pagePath, source.code)) done.push(pagePath);
    });
    fallbacks[locale.code] = done.sort();
    await writeJson(
      searchIndexPath(locale.code, repo.slug, siteBase),
      buildSearchIndex(indexes.get(locale.code)!, repo.displayName),
      root,
      siteBase,
    );
  }

  // Publish referenced relative images (and non-root `public/` images).
  // SVGs are sanitized so a docs repo cannot ship active script payloads
  // served from the same origin. Write under the unencoded disk path so
  // static HTTP servers resolve percent-encoded URLs (spaces, CJK, etc.).
  for (const [srcPath, mediaRel] of [...repoMedia.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // Defense-in-depth: only allowlisted image extensions may be published
    // under `_vellum/media/` so untrusted repos cannot ship active `.html`/`.js`.
    const ext = extname(srcPath).toLowerCase();
    if (!IMAGE_MEDIA_EXTS.has(ext)) continue;
    const bytes = await readSourceBytes(repo, srcPath);
    if (!bytes) continue;
    let output: string | Uint8Array = bytes;
    if (ext === ".svg") {
      const clean = sanitizeSvg(new TextDecoder().decode(bytes), {
        allowForeignObject: false,
        allowStyle: true,
      });
      if (!clean) continue;
      output = clean;
    }
    const diskRel = `_vellum/media/${repo.slug}/${mediaRel.replace(/^\/+/, "")}`;
    await writeOut(diskRel, output, root, siteBase);
  }

  for (const component of await loadVueComponents(repo)) {
    if (!/^[\w-]+$/.test(component.name)) continue;
    const source = await readSourceFile(repo, component.path);
    if (source !== null) {
      await writeOut(vueComponentPath(repo.slug, component.name, siteBase), source, root, siteBase);
    }
  }

  return { sha: await headSha(repo), pages: rendered, fallbacks };
}

async function copyRootPublicFiles(
  repo: RepoConfig,
  root: string,
  siteBase?: string,
): Promise<void> {
  const publicPrefix = `${docsRootPrefix(repo.docsRoot)}public/`;
  const files = (await listSourceFiles(repo)).filter((f) => f.startsWith(publicPrefix));
  for (const file of files) {
    const rel = file.slice(publicPrefix.length);
    if (!rel) continue;
    const top = rel.split("/")[0]!.toLowerCase();
    if (RESERVED_PUBLIC_ROOTS.has(top)) continue;
    const bytes = await readSourceBytes(repo, file);
    if (bytes === null) continue;
    await writeOut(rel, bytes, root, siteBase);
  }
}

// Deletes what `renderRepo` wrote for the repo last time.
async function removeRepo(
  ctx: BuildContext,
  site: VellumConfig,
  repo: RepoConfig,
  last: RepoState,
): Promise<void> {
  const siteBase = site.site.base;
  const removals: string[] = [
    vueDir(repo.slug, siteBase),
    reactDir(repo.slug, siteBase),
    mediaDir(repo.slug, siteBase),
  ];
  for (const locale of site.site.locales) {
    removals.push(searchIndexPath(locale.code, repo.slug, siteBase));
    // A state from before fallback pages has none.
    const paths = [...(last.pages[locale.code] ?? []), ...(last.fallbacks?.[locale.code] ?? [])];
    for (const pagePath of paths) {
      const { canonicalUrl } = pageRoute(site, repo, locale, pagePath);
      removals.push(
        htmlFile(canonicalUrl, siteBase),
        markdownUrl(canonicalUrl, siteBase),
        payloadPath(canonicalUrl, siteBase),
        hydrationPath(canonicalUrl, siteBase),
      );
    }
  }
  await Promise.all(
    removals.map((path) =>
      rm(outPath(path, ctx.outDir, siteBase), { recursive: true, force: true }),
    ),
  );
}

// --- Pages --------------------------------------------------------------------

// A docs page also gets its Markdown, at its URL plus `.md`.
async function writePage(
  payload: BootstrapPayload,
  opts: RenderOptions,
  root: string,
  siteBase?: string,
  markdown?: string,
): Promise<void> {
  payload = { ...payload, client: opts.assets.id };
  const url = payload.route.canonicalUrl;
  const json = JSON.stringify(payload);
  const hydration = { url: hydrationPath(url, siteBase), build: contentKey(json) };
  await writeOut(htmlFile(url, siteBase), renderPage(payload, hydration, opts), root, siteBase);
  await writeJson(hydration.url, leanPayload(payload, hydration), root, siteBase);
  await writeOut(payloadPath(url, siteBase), json, root, siteBase);
  const md = payload.page.meta.markdownUrl;
  if (md && markdown !== undefined) await writeOut(md, markdown, root, siteBase);
}

// Pages that belong to no repo, the redirects and headers, and the files for
// crawlers and agents.
async function writeSiteFiles(
  ctx: BuildContext,
  site: VellumConfig,
  opts: RenderOptions,
  repos: Record<string, RepoState>,
) {
  const { locales, defaultLocale, base: siteBase, homepageRepo } = site.site;
  for (const locale of locales) {
    const base = localeBase(locale);
    await writePage(
      shellPayload(site, locale, "search", prependSiteBase(`${base}/search`, siteBase)),
      opts,
      ctx.outDir,
      siteBase,
    );
    await writePage(
      shellPayload(site, locale, "languages", prependSiteBase(`${base}/languages`, siteBase)),
      opts,
      ctx.outDir,
      siteBase,
    );
    const notFoundFile = base ? `${base.slice(1)}/404.html` : "404.html";
    await writeNotFound(ctx, site, locale, notFoundFile, opts);
  }

  // The 404 for URLs outside every locale, and `/` unless a locale lives there.
  const fallback = locales.find((l) => l.code === defaultLocale) ?? locales[0]!;
  if (fallback.prefix) await writeNotFound(ctx, site, fallback, "404.html", opts);
  if (locales.every((l) => l.prefix)) {
    await writeOut("index.html", rootPage(site), ctx.outDir, siteBase);
  }

  if (site.host === "cloudflare" || site.host === "netlify") {
    await writeOut("_redirects", buildRedirects(site), ctx.outDir, siteBase);
    await writeOut("_headers", buildHeaders(opts.origin, siteBase), ctx.outDir, siteBase);
  } else {
    // On plain static hosts without `_redirects`, emit HTML redirect stubs for
    // any repo/homepage `landingPage` whose root index page was skipped.
    const homeRepo = site.repos.find((r) => r.slug === homepageRepo);
    const homeLanding = landingPath(homeRepo);
    for (const locale of locales) {
      const base = localeBase(locale);
      if (homeRepo && homeLanding) {
        const target = prependSiteBase(
          `${base}${repoUrlPrefix(homeRepo)}/${homeLanding}`.replace(/\/+/g, "/"),
          siteBase,
        );
        const file = htmlFile(prependSiteBase(base || "/", siteBase), siteBase);
        await writeOut(file, redirectPage(site.site.title, target), ctx.outDir, siteBase);
      }
      for (const repo of site.repos) {
        const landing = landingPath(repo);
        if (!landing || repo.slug === homepageRepo) continue;
        const target = prependSiteBase(
          `${base}${repoUrlPrefix(repo)}/${landing}`.replace(/\/+/g, "/"),
          siteBase,
        );
        const file = htmlFile(pageRoute(site, repo, locale, "index").canonicalUrl, siteBase);
        await writeOut(file, redirectPage(repo.displayName, target), ctx.outDir, siteBase);
      }
    }
  }
  await writeOut("robots.txt", buildRobots(site, opts.origin), ctx.outDir, siteBase);
  await writeSitemap(ctx, site, opts, repos);
  if (opts.origin) {
    for (const [path, content] of Object.entries(buildAgentFiles(site, opts.origin))) {
      await writeOut(path.replace(/^\/+/, ""), content, ctx.outDir, siteBase);
    }
  }
}

async function writeSitemap(
  ctx: BuildContext,
  site: VellumConfig,
  opts: RenderOptions,
  repos: Record<string, RepoState>,
) {
  if (!opts.origin) return;
  const pages = Object.fromEntries(Object.entries(repos).map(([slug, s]) => [slug, s.pages]));
  await writeOut("sitemap.xml", buildSitemap(site, opts.origin, pages), ctx.outDir, site.site.base);
}

// The search and languages pages: empty chrome around a client component
// that reads its state from the URL.
function shellPayload(
  site: VellumConfig,
  locale: LocaleConfig,
  layout: "search" | "languages",
  canonicalUrl: string,
): BootstrapPayload {
  const multiRepo = site.repos.filter((r) => !r.excludeFromSearch).length > 1;
  const title = t(locale.code, layout === "search" ? "ui.search" : "ui.languages.title");
  const description = t(
    locale.code,
    layout === "search"
      ? multiRepo
        ? "ui.search.fullPageSubtitle"
        : "ui.search.fullPageSubtitleSingle"
      : "ui.languages.subtitle",
  );
  return {
    config: site,
    route: stubRoute(locale, layout, canonicalUrl),
    sidebar: [],
    initialTheme: "light",
    page: {
      ast: { blocks: [] },
      // `layout` is the switch Layout.tsx reads.
      meta: { title, description, frontmatter: { layout }, outline: [] },
    },
  };
}

// Writes the locale's 404 page to `file`, and its payload.
async function writeNotFound(
  ctx: BuildContext,
  site: VellumConfig,
  locale: LocaleConfig,
  file: string,
  opts: RenderOptions,
) {
  const siteBase = site.site.base;
  const payload: BootstrapPayload = { ...notFoundPayload(site, locale), client: opts.assets.id };
  const hydration = {
    url: notFoundPayloadPath(locale.code, siteBase),
    build: contentKey(JSON.stringify(payload)),
  };
  await writeOut(file, renderPage(payload, hydration, opts), ctx.outDir, siteBase);
  await writeJson(hydration.url, leanPayload(payload, hydration), ctx.outDir, siteBase);
}

// The payload the client hydrates a page's HTML from: everything but the
// content the HTML already holds (leanAst), and the build it's from.
function leanPayload(payload: BootstrapPayload, { build }: Hydration): BootstrapPayload {
  return { ...payload, build, page: { ...payload.page, ast: leanAst(payload.page.ast) } };
}

// The localized 404, with links to the repos.
function notFoundPayload(site: VellumConfig, locale: LocaleConfig): BootstrapPayload {
  const title = t(locale.code, "ui.notFound.title");
  const message = t(locale.code, "ui.notFound.message");
  const homeUrl = prependSiteBase(localeBase(locale) || "/", site.site.base);
  return {
    config: site,
    route: stubRoute(locale, "index", homeUrl),
    sidebar: [],
    initialTheme: "light",
    error: {
      status: 404,
      title,
      message,
      suggestions: site.repos
        .filter((repo) => !repo.excludeFromSearch)
        .slice(0, 5)
        .map((repo) => ({
          text: repo.displayName,
          link: pageRoute(site, repo, locale, "index").canonicalUrl,
        })),
    },
    page: {
      ast: { blocks: [] },
      meta: { title, description: message, frontmatter: {}, outline: [] },
    },
  };
}

// --- Files --------------------------------------------------------------------

function outPath(path: string, root: string, siteBase?: string): string {
  const rel = path.startsWith("/") ? stripSiteBase(path, siteBase) : path;
  return join(root, rel.replace(/^\/+/, ""));
}

async function writeOut(
  path: string,
  content: string | Uint8Array,
  root: string,
  siteBase?: string,
): Promise<void> {
  const full = outPath(path, root, siteBase);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
}

function writeJson(path: string, value: unknown, root: string, siteBase?: string): Promise<void> {
  return writeOut(path, JSON.stringify(value), root, siteBase);
}

async function readState(stateFile: string): Promise<BuildState | null> {
  try {
    return JSON.parse(await readFile(stateFile, "utf8")) as BuildState;
  } catch {
    return null;
  }
}

async function writeState(stateFile: string, state: BuildState): Promise<void> {
  await mkdir(dirname(stateFile), { recursive: true });
  await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`);
}

// Runs `task` over `items`, CONCURRENCY at a time. The first failure stops
// new tasks and is rethrown.
async function pool<T>(items: T[], task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const item = items[next++]!;
      try {
        await task(item);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
}
