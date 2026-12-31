// Markdown rendering pipeline. Parses to markdown-it tokens, runs custom passes for
// anchors/containers/alerts, then converts to the shared AST that the FluentUI renderer
// consumes on the client.

import MarkdownIt from "markdown-it";
import matter from "gray-matter";
import attrs from "markdown-it-attrs";
import { full as emoji } from "markdown-it-emoji";
import footnote from "markdown-it-footnote";
// @ts-expect-error - no published types
import taskLists from "markdown-it-task-lists";
import mathjax3 from "markdown-it-mathjax3";

type MdPlugin = (md: MarkdownIt) => void;
type MdPluginWithOptions = (md: MarkdownIt, options?: unknown) => void;

import { applyContainers } from "./containers";
import { applyGithubAlerts } from "./github-alerts";
import { applyAnchorsAndOutline, nestOutline } from "./anchors";
import { applyOpsTripleColon } from "./ops";
import { applyOpsTabs } from "./ops-tabs";
import { applyOpsIncludes } from "./ops-includes";
import { applyOpsXref } from "./ops-xref";
import type { LinkContext } from "./links";
import {
  tokensToAst,
  type IncludeRenderer,
  type CodeIncludeRenderer,
  type XrefResolver,
} from "./ast";
import type { OutlineNode } from "../../shared/types";
import type { MarkdownAst } from "../../shared/markdown";
import { prependSiteBase, stripSiteBase } from "../../shared/paths";
import { isSafeHref } from "../../shared/url";

export interface RenderInput {
  source: string;
  linkContext: LinkContext;
  // Optional hook for rewriting image `src` values (e.g. relative markdown
  // images or `public/` assets copied into the build output).
  rewriteImage?: (src: string) => string;
  // Optional hook for rendering diagram code blocks to themed SVGs (e.g.
  // mermaid via Kroki). When provided, the AST builder calls it in parallel
  // with the code fence batch. Either palette may come back null — the client
  // falls back to its own mermaid bundle for whichever palette is missing.
  renderDiagram?: (code: string) => Promise<{ light: string | null; dark: string | null }>;
  // OPS [!INCLUDE]: fetch the referenced markdown file. The AST builder parses
  // it through this same pipeline and splices the resulting blocks in-place.
  resolveInclude?: IncludeRenderer;
  // OPS [!code-lang]: fetch the referenced source file. The builder slices it
  // according to range/region/start-end and turns it into a code block.
  resolveCodeInclude?: CodeIncludeRenderer;
  // OPS xref:uid resolution. Returns an href + display name when the uid is
  // present in the repo's xrefmap; null when unresolved (renderer falls back
  // to monospace text).
  resolveXref?: XrefResolver;
}

export interface RenderOutput {
  ast: MarkdownAst;
  frontmatter: Record<string, unknown>;
  outline: OutlineNode[];
  flatOutline: OutlineNode[];
  title: string;
  description?: string;
  // The source without its frontmatter, and the lines of its blocks as
  // parsed, for editing the source by line (page-markdown.ts).
  body: string;
  blocks: SourceBlock[];
}

// A block token: its type (`paragraph_open`, `fence`, ...) and the lines it
// spans in the body, end exclusive.
export interface SourceBlock {
  type: string;
  map: [number, number];
}

// MathJax TeX packages minus `html` (`\href`, `\style`, `\class`, `\cssId`,
// which emits live `javascript:` anchors) and `action` (`\toggle` / `\mathtip`,
// which crashes MathJax's server-side liteAdaptor with `addEventListener is not
// a function`).
const SAFE_TEX_PACKAGES = [
  "base",
  "ams",
  "amscd",
  "bbox",
  "boldsymbol",
  "braket",
  "bussproofs",
  "cancel",
  "cases",
  "centernot",
  "color",
  "colortbl",
  "empheq",
  "enclose",
  "extpfeil",
  "gensymb",
  "mathtools",
  "mhchem",
  "newcommand",
  "noerrors",
  "noundefined",
  "upgreek",
  "unicode",
  "verb",
  "configmacros",
  "tagformat",
  "textcomp",
  "textmacros",
];

function hasMathTokens(tokens: Array<Token>): boolean {
  for (const tok of tokens) {
    if (tok.type === "math_block" || tok.type === "math_block_eqno") return true;
    if (tok.children?.some((c) => c.type === "math_inline")) return true;
    if (tok.type === "ops_tabs") {
      const tabs = (tok.meta as { tabs?: Array<{ innerTokens: Array<Token> }> } | null)?.tabs;
      if (tabs?.some((t) => hasMathTokens(t.innerTokens))) return true;
    }
  }
  return false;
}

function createMathRenderer(): MarkdownIt {
  const mathMd = new MarkdownIt();
  mathMd.use(mathjax3 as MdPluginWithOptions, {
    tex: {
      packages: SAFE_TEX_PACKAGES,
      maxMacros: 1000,
      maxBuffer: 5 * 1024,
    },
  });
  return mathMd;
}

function renderMathTokens(tokens: Array<Token>, mathMd: MarkdownIt): void {
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.type === "math_block" || tok.type === "math_block_eqno") {
      const rule = mathMd.renderer.rules[tok.type];
      if (rule) {
        const html = rule(tokens, i, mathMd.options, {}, mathMd.renderer);
        tok.type = "html_block";
        tok.content = html;
        tok.block = true;
      }
      continue;
    }
    if (tok.type === "ops_tabs") {
      const tabs = (tok.meta as { tabs?: Array<{ innerTokens: Array<Token> }> } | null)?.tabs;
      if (tabs) {
        for (const tab of tabs) renderMathTokens(tab.innerTokens, mathMd);
      }
      continue;
    }
    if (tok.children) {
      for (let j = 0; j < tok.children.length; j++) {
        const child = tok.children[j]!;
        if (child.type !== "math_inline") continue;
        const rule = mathMd.renderer.rules.math_inline;
        if (rule) {
          const html = rule(tok.children, j, mathMd.options, {}, mathMd.renderer);
          child.type = "html_inline";
          child.content = html;
          // Mark genuine MathJax output so ast.ts trusts only build-generated
          // inline math and never author-written `<mjx-container>` HTML.
          child.meta = { vellumMath: true };
        }
      }
    }
  }
}

// Walk the token stream and convert math_block / math_inline into html_block /
// html_inline tokens whose content is the renderer's SVG output. Uses a fresh
// MathJax TeX InputJax per page (only when math is present) so `\newcommand`,
// `\def`, and `\label` state never leaks across pages or repos.
function preRenderMath(tokens: Array<Token>): void {
  if (!hasMathTokens(tokens)) return;
  renderMathTokens(tokens, createMathRenderer());
}

type Token = ReturnType<MarkdownIt["parse"]>[number];

let cachedMd: MarkdownIt | null = null;

function getMd(): MarkdownIt {
  if (cachedMd) return cachedMd;
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: true,
    breaks: false,
  });

  // `@types/markdown-it@14.2.0` ships slightly divergent ESM vs CJS types
  // (`markdown-it-attrs` and `@types/markdown-it-footnote` pull the CJS copy);
  // cast through `unknown` so strict typecheck stays happy.
  md.use(attrs as unknown as MdPluginWithOptions, {
    allowedAttributes: ["id", "class", /^data-.*/],
  });
  md.use(emoji as MdPlugin);
  md.use(footnote as unknown as MdPlugin);
  md.use(taskLists as MdPluginWithOptions, { enabled: true, label: false, lineNumber: false });
  // MathJax: renders $inline$ and $$display$$ to inline SVG at parse time so
  // the client doesn't need a math library. Output is HTML, which the AST
  // builder lifts into html_inline / html_block tokens and the renderer drops
  // into the page via dangerouslySetInnerHTML.
  md.use(mathjax3 as MdPluginWithOptions);

  applyContainers(md);
  applyGithubAlerts(md);
  // OPS extensions. Order matters:
  //   - triple-colon BEFORE paragraph so :::image::: doesn't get eaten as text
  //   - tabs run AFTER block tokenization (core ruler) to inspect headings
  //   - includes BEFORE paragraph so `[!INCLUDE ...]` lines are claimed
  //   - xref runs at inline + post-inline to convert link tokens
  applyOpsTripleColon(md);
  applyOpsTabs(md);
  applyOpsIncludes(md);
  applyOpsXref(md);
  applyAnchorsAndOutline(md);

  cachedMd = md;
  return md;
}

// A link's path, and the `?query` or `#hash` after it.
export function splitHref(href: string): [path: string, suffix: string] {
  const cut = href.search(/[?#]/);
  return cut < 0 ? [href, ""] : [href.slice(0, cut), href.slice(cut)];
}

// Resolves an internal href so it lands inside this repo's URL space.
// VitePress / Markdown convention: an absolute path like "/getting-started" is
// treated as docs-root-relative — for us that means the current repo's root.
// We also handle locale-prefixed absolute paths (e.g. "/zh/getting-started" from a
// localized hero) by collapsing them into the repo's locale prefix.
// External links (any scheme, `tel:` and OPS `xref:` too, or protocol-
// relative) and links on the page itself come back as written.
export function normalizeInternal(href: string, c: LinkContext): string {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)) return href;
  // Cross-repo xref: `@other-repo/page`.
  if (href.startsWith("@")) {
    const m = href.match(/^@([a-z0-9-]+)\/(.*)$/i);
    if (m) {
      const resolved = c.resolveXref(m[1]!, m[2]!);
      if (resolved) return resolved;
    }
  }
  const [file, suffix] = splitHref(href);
  // `index.md` (bare, or after a slash) is its directory's page.
  // Author-written links are always docs-root-relative (unprefixed by
  // `site.base`), so never strip `site.base` here — otherwise a route whose
  // first segment matches `site.base` (e.g. `/api/auth` with `base: "/api/"`)
  // would lose its leading segment.
  const path = file.replace(/\.md$/i, "").replace(/(^|\/)index$/i, "$1");

  const repoBase = c.repoUrlBase.replace(/\/$/, "");
  const localePrefix = c.localePrefix ?? "";
  // The URL the page is served at: no trailing slash (except root "/"), and a
  // locale root's README is its index page.
  const served = (p: string) => {
    let out = p.replace(/\/+/g, "/") || "/";
    if (out === `${repoBase}/README`) out = repoBase || "/";
    if (out.length > 1) out = out.replace(/\/$/, "");
    return `${prependSiteBase(out, c.siteBase)}${suffix}`;
  };

  if (path.startsWith("/")) {
    // Already includes the full repo+locale base? Leave alone (only when
    // repoBase is non-empty, otherwise single-repo root "" would match every
    // absolute path and skip locale-directory rewriting below).
    if (repoBase && (path === repoBase || path.startsWith(`${repoBase}/`))) {
      return served(path);
    }
    // Into a locale's source directory, the VitePress form (`/zh/guide`):
    // that locale's page, and the page's own locale for the directory the
    // page was read from, even when it's another locale's page. The deepest
    // directory wins: with `localeDirs` one can hold another (`en/v0.4`).
    const inDir = (dir: string) => !!dir && (path === `/${dir}` || path.startsWith(`/${dir}/`));
    const dirs = [
      { srcDir: c.localeSrcDir ?? "", repoUrlBase: repoBase },
      ...(c.otherLocales ?? []).map((l) => ({
        srcDir: l.srcDir,
        repoUrlBase: l.repoUrlBase.replace(/\/$/, ""),
      })),
    ];
    let into: (typeof dirs)[number] | undefined;
    for (const dir of dirs) {
      if (inDir(dir.srcDir) && (!into || dir.srcDir.length > into.srcDir.length)) into = dir;
    }
    if (into) {
      const rest = path.slice(into.srcDir.length + 1);
      // A locale root's README is its index page.
      return served(`${into.repoUrlBase}${rest === "/README" ? "" : rest}` || "/");
    }
    // Locale-prefixed absolute path on a page whose repoBase already encodes
    // the same locale (e.g. /zh-CN/getting-started on a zh-CN page). Strip
    // the leading /<locale> so we don't end up with /zh-CN/zh-CN/repo/...
    const localeCandidates = [localePrefix, c.localeCode ?? ""];
    for (const lp of localeCandidates) {
      if (
        lp &&
        (repoBase === `/${localePrefix}` || repoBase.startsWith(`/${localePrefix}/`)) &&
        (path === `/${lp}` || path.startsWith(`/${lp}/`))
      ) {
        const stripped = path.slice(`/${lp}`.length) || "/";
        return served(`${repoBase}${stripped}`);
      }
    }
    // Absolute path inside the current repo's URL space - prepend the repo base.
    return served(`${repoBase}${path}`);
  }

  // Relative path — resolve against the current page's directory.
  const currentNoBase = stripSiteBase(c.currentUrl, c.siteBase);
  let base: string;
  if (c.pageIsIndex) {
    base = currentNoBase.endsWith("/") ? currentNoBase : `${currentNoBase}/`;
  } else if (currentNoBase.endsWith("/")) {
    base = currentNoBase;
  } else {
    base = currentNoBase.slice(0, currentNoBase.lastIndexOf("/") + 1);
  }
  const url = new URL(path, `https://x${base}`);
  return served(url.pathname);
}

// Inline-only MD instance for frontmatter fields like hero.text, hero.tagline, and
// feature.details. We don't want block parsing (headings, lists) inside a card title,
// just basic inline formatting — code spans, emphasis, links, emoji.
let cachedInlineMd: MarkdownIt | null = null;

function getInlineMd(): MarkdownIt {
  if (cachedInlineMd) return cachedInlineMd;
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: true,
    breaks: false,
  });
  md.use(emoji as MdPlugin);
  cachedInlineMd = md;
  return md;
}

function renderInline(
  md: MarkdownIt,
  value: unknown,
  linkContext: LinkContext,
): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  const html = md.renderInline(value);
  // Rewrite internal hrefs the same way the body renderer does, so a frontmatter
  // link like /getting-started lands inside the right repo.
  return html.replace(/href="([^"]+)"/g, (_, h: string) => {
    const rewritten = normalizeInternal(h, linkContext);
    return isSafeHref(rewritten) ? `href="${escapeAttr(rewritten)}"` : "";
  });
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

// Pre-renders inline markdown in known home-layout frontmatter fields so the
// client can drop them in via dangerouslySetInnerHTML. Covers both the
// VitePress `home` layout (hero + features) and the Microsoft Learn-style
// `ms-learn` layout (hero + getStarted/products/roles/resources sections).
// Fields not present are left alone; non-string values are ignored.
function processHomeFrontmatter(front: Record<string, unknown>, linkContext: LinkContext): void {
  const md = getInlineMd();
  const inline = (v: unknown) => renderInline(md, v, linkContext);
  const applyKeys = (obj: Record<string, unknown> | undefined, keys: readonly string[]) => {
    if (!obj || typeof obj !== "object") return;
    for (const key of keys) {
      const out = inline(obj[key]);
      if (out !== undefined) obj[key] = out;
    }
  };

  // VitePress `home` hero — `name` is the gradient headline, `text` is the
  // sub-headline, `tagline` is the paragraph below.
  applyKeys(front.hero as Record<string, unknown> | undefined, ["name", "text", "tagline"]);

  // VitePress `home` features.
  if (Array.isArray(front.features)) {
    for (const f of front.features as Array<Record<string, unknown>>) {
      applyKeys(f, ["title", "details", "linkText"]);
    }
  }

  // ms-learn hero — `title` is the gradient headline, `tagline` the prose.
  // `searchPlaceholder` is an <input> placeholder, NOT user-visible content,
  // so we leave it un-rendered.
  applyKeys(front.hero as Record<string, unknown> | undefined, ["title"]);

  // ms-learn section grids. Each section has a title + description, and items
  // each have title / description / linkText. The same shape (Section { title,
  // description, items: [{ title, description, linkText }] }) is used for
  // getStarted, products, roles, and resources.
  for (const sectionKey of ["getStarted", "products", "roles", "resources"] as const) {
    const section = front[sectionKey] as Record<string, unknown> | undefined;
    if (!section || typeof section !== "object") continue;
    applyKeys(section, ["title", "description"]);
    const items = section.items;
    if (Array.isArray(items)) {
      for (const item of items as Array<Record<string, unknown>>) {
        applyKeys(item, ["title", "description", "linkText"]);
      }
    }
  }
}

export async function renderMarkdown(input: RenderInput): Promise<RenderOutput> {
  const {
    source,
    linkContext,
    rewriteImage,
    renderDiagram,
    resolveInclude,
    resolveCodeInclude,
    resolveXref,
  } = input;
  // The options object turns off gray-matter's cache, which hands every
  // parse of the same text one shared `data` object: processHomeFrontmatter
  // mutates it, so a second render would escape its output again.
  const parsed = matter(source, {});
  const front = parsed.data as Record<string, unknown>;
  const body = parsed.content;

  // Read plain hero strings BEFORE processHomeFrontmatter renders inline
  // markdown into them, so `<title>` and `<meta name="description">` never
  // receive HTML tags or double-escaped entities.
  const rawHero =
    front.hero && typeof front.hero === "object"
      ? (front.hero as Record<string, unknown>)
      : undefined;
  const rawHeroName = typeof rawHero?.name === "string" ? rawHero.name.trim() : "";
  const rawHeroTagline = typeof rawHero?.tagline === "string" ? rawHero.tagline.trim() : undefined;

  processHomeFrontmatter(front, linkContext);

  const outlineSink = { outline: [] as OutlineNode[] };
  const md = getMd();
  const tokens = md.parse(body, { outlineSink });
  // Before preRenderMath turns math blocks into HTML.
  const blocks = tokens.flatMap((t) => (t.map ? [{ type: t.type, map: t.map }] : []));
  // markdown-it-mathjax3 emits math_inline / math_block tokens, not HTML, and
  // expects md.renderer to be invoked at the end. We bypass that pipeline (we
  // build our own AST from the token stream), so the math tokens would slip
  // through as raw text. Replace them with html_inline / html_block tokens
  // carrying the renderer's SVG output.
  preRenderMath(tokens);

  const ast = await tokensToAst(tokens, {
    rewriteLink: (href) => normalizeInternal(href, linkContext),
    rewriteImage: rewriteImage ?? ((src) => src),
    renderDiagram,
    resolveInclude,
    resolveCodeInclude,
    resolveXref,
  });

  // Title: explicit frontmatter > first h1 > hero.name (plain) > derived from path.
  let title: string = typeof front.title === "string" ? (front.title as string) : "";
  if (!title) {
    const h1 = outlineSink.outline.find((n) => n.depth === 1);
    title = h1?.text ?? "";
  }
  if (!title && rawHeroName) title = rawHeroName;
  const description =
    typeof front.description === "string" ? (front.description as string) : rawHeroTagline;
  const nested = nestOutline(outlineSink.outline);

  return {
    ast,
    frontmatter: front,
    outline: nested,
    flatOutline: outlineSink.outline,
    body,
    blocks,
    title,
    description,
  };
}
