// SSR pipeline: render the React tree to a string, extract Griffel CSS, and return a complete
// HTML document with a full SEO + social-graph head. The payload stays out of the page: the
// head preloads the JSON the client hydrates from, which leaves out what the HTML holds.

import { renderToString } from "react-dom/server";
import {
  RendererProvider,
  SSRProvider,
  createCSSRuleFromTheme,
  createDOMRenderer,
  renderToStyleElements,
} from "@fluentui/react-components";
import { App } from "../web/App";
import { DIAGRAM_DARK, DIAGRAM_LIGHT, STATIC_RUN } from "../web/prerendered";
import { createVellumTheme } from "../web/theme";
import { preloadComponents } from "../web/reactComponents";
import {
  canonicalLocaleCode,
  type BootstrapPayload,
  type HeadTag,
  type LocaleConfig,
  type SocialLink,
} from "../shared/types";
import {
  PAYLOAD_LINK_ID,
  normalizeBase,
  prependSiteBase,
  stripSiteBase,
  withSiteBase,
} from "../shared/paths";
import type { ClientAssets } from "./assets";
import { orderStyleRules } from "./style-order";

// The registry's lazy components, loaded before any page renders: pages then
// have them rendered rather than suspended, which the client would have to
// render again.
await preloadComponents();

export interface RenderOptions {
  assets: ClientAssets;
  // The site's origin (`site.url`) for absolute URLs in the head. Null leaves
  // them root-relative and drops the tags that must be absolute.
  origin: string | null;
  // Resolved URLs of any `site.customCss` stylesheets copied into `outDir`.
  customCss?: string[];
  // Optional extra HTML injected into `<head>` (used by `vellum dev` for
  // live reload; never set in static builds).
  extraHead?: string;
}

// The payload the client hydrates a page from: where the build writes it
// (hydrationPath), and the build it names (BootstrapPayload.build).
export interface Hydration {
  url: string;
  build: string;
}

export function renderPage(
  payload: BootstrapPayload,
  hydration: Hydration,
  { assets, origin, customCss, extraHead }: RenderOptions,
): string {
  const renderer = createDOMRenderer();
  const html = renderToString(
    <RendererProvider renderer={renderer}>
      <SSRProvider>
        <App data={payload} />
      </SSRProvider>
    </RendererProvider>,
  );
  // A Suspense boundary React couldn't render, which it leaves to the
  // browser: something in it threw, a repo's component say, or suspended.
  // The page fails instead, like one whose Markdown doesn't render.
  if (html.includes("<!--$!-->")) {
    const message = /<!--\$!--><template[^>]* data-msg="([^"]*)"/.exec(html)?.[1];
    throw new Error(
      `Rendering ${payload.route.canonicalUrl} failed: ${message ? unescapeAttr(message) : "a component threw"}`,
    );
  }

  // In the order the client would have added them (style-order.ts), with all
  // the attributes Griffel gives them (bucket, priority, media): the client's
  // renderer reads the page's rules from them rather than adding each again
  // (rehydrateRendererCache).
  orderStyleRules(renderer, html);
  const styleHtml = renderToStyleElements(renderer)
    .map((el) => {
      const { dangerouslySetInnerHTML, ...attrs } = el.props as Record<string, unknown>;
      const css = (dangerouslySetInnerHTML as { __html: string } | undefined)?.__html ?? "";
      const attributes = Object.entries(attrs)
        .filter(([, value]) => value != null)
        .map(([name, value]) => ` ${name}="${escapeAttr(String(value))}"`)
        .join("");
      return `<style${attributes}>${css}</style>`;
    })
    .join("");

  const cssLinks = [...assets.css, ...(customCss ?? [])]
    .map((href) => `<link rel="stylesheet" href="${escapeAttr(href)}">`)
    .join("");
  // Module scripts never block parsing and run after it, so the entry goes in
  // <head> where the browser finds it first. The preloads fetch the chunks it
  // imports in parallel with it rather than after it has been parsed. The
  // payload is preloaded the same way; `crossorigin` makes the preload the
  // same request as the client's fetch(), so it reuses the response.
  const { site } = payload.config;
  const siteBaseAttr = normalizeBase(site.base);
  const jsTags = [
    `<link rel="preload" id="${PAYLOAD_LINK_ID}" href="${escapeAttr(hydration.url)}" as="fetch" crossorigin data-build="${escapeAttr(hydration.build)}" data-client="${escapeAttr(assets.id)}"${siteBaseAttr ? ` data-base="${escapeAttr(siteBaseAttr)}"` : ""}>`,
    ...assets.preload.map((href) => `<link rel="modulepreload" href="${escapeAttr(href)}">`),
    ...assets.js.map((src) => `<script type="module" src="${escapeAttr(src)}"></script>`),
  ].join("");
  const react = reactHead(payload, assets);

  const themeColor = site.themeColor ?? "#0078d4";

  const seoHead = buildSeoHead(payload, origin);

  // Baseline reset + Shiki theme activation + print styles.
  // - Reset: kill browser default margins; pre-paint background so there's no flash.
  //   Background is keyed off [data-theme] (set by the head pre-script below) so that
  //   a user with prefers-color-scheme:dark doesn't see a flash of light before React
  //   hydrates.
  // - Shiki: highlighter emits `--shiki-light/--shiki-dark` CSS vars (so the same code
  //   block can theme-swap without re-render); activate them via [data-theme] selectors.
  // - Print: hide nav/sidebar/outline, give the content area full width, force light
  //   theme + page-friendly margins so "Save as PDF" produces a clean document.
  // --vellum-canvas is the one flat page colour that header, sidebar and
  // content share (same values as Prism's --prism-canvas); cards sit on it
  // with a hairline border. Keyed off [data-theme] so it applies before the
  // first paint.
  const baseCss = `
html{--vellum-canvas:#ffffff;color-scheme:light;}
html[data-theme="dark"]{--vellum-canvas:#1a1a1a;color-scheme:dark;}
html,body{margin:0;padding:0;min-height:100%;background:var(--vellum-canvas);color:#171717;}
html[data-theme="dark"],html[data-theme="dark"] body{color:#f0f0f0;}
html{box-sizing:border-box;-webkit-text-size-adjust:100%;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;}
*,*::before,*::after{box-sizing:inherit;}
body{font-family:"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,BlinkMacSystemFont,Roboto,Helvetica,Arial,sans-serif,"Apple Color Emoji","Segoe UI Emoji";}
#vellum-root{min-height:100vh;}
/* While a Fluent dialog or drawer is open it locks scrolling with
   overflow-y on <html> and on <body>. The one on <html> is enough, since it
   applies to the viewport. The one on <body> makes it a scroll container,
   so the sticky header (NavBar.tsx) sticks to the top of the body, off
   screen on a scrolled page, instead of the viewport. */
body{overflow-y:visible !important;}
img,svg{vertical-align:middle;}
::selection{background:color-mix(in srgb,var(--colorBrandBackground,#0078d4) 22%,transparent);}

/* The wrapper of a run of static blocks, which the client adopts from this
   HTML (MarkdownAst.tsx): the blocks lay out as if it weren't there. */
.${STATIC_RUN}{display:contents;}

/* A diagram drawn in both palettes (MermaidBlock.tsx) shows the theme's. */
.${DIAGRAM_LIGHT},.${DIAGRAM_DARK}{display:contents;}
html[data-theme="dark"] .${DIAGRAM_LIGHT},html:not([data-theme="dark"]) .${DIAGRAM_DARK}{display:none;}

/* Fluent Badge must never wrap its label or shrink inside flex rows: CJK
   text otherwise collapses onto two lines on narrow viewports. */
.fui-Badge{white-space:nowrap;flex-shrink:0;}

/* Portalled Fluent surfaces sit outside the page containers. A hairline on
   top of their shadow keeps them distinct in dark mode, where a shadow on a
   near-black canvas barely registers. */
.fui-DialogSurface,.fui-MenuPopover,.fui-PopoverSurface,.fui-Listbox{border:1px solid var(--colorNeutralStroke2);}

/* Scrollbars: thin, transparent track, neutral thumb. */
::-webkit-scrollbar{width:8px;height:8px;}
::-webkit-scrollbar-track{background:transparent;}
::-webkit-scrollbar-thumb{background:rgba(0,0,0,0.16);border-radius:4px;border:2px solid transparent;background-clip:padding-box;}
::-webkit-scrollbar-thumb:hover{background-color:rgba(0,0,0,0.32);}
html[data-theme="dark"] ::-webkit-scrollbar-thumb{background-color:rgba(255,255,255,0.14);}
html[data-theme="dark"] ::-webkit-scrollbar-thumb:hover{background-color:rgba(255,255,255,0.28);}

/* Code surface tokens: a shade off the canvas, hairline edge. */
:root{--vellum-code-bg:#fafafa;--vellum-code-border:#e8e8e8;--vellum-code-fg-muted:#6b6b6b;}
html[data-theme="dark"]{--vellum-code-bg:#1f1f1f;--vellum-code-border:#313131;--vellum-code-fg-muted:#a3a3a3;}

/* Shiki: light theme renders with direct inline colors (no CSS needed).
   For dark theme we bind --shiki-dark variables (which Shiki *does* emit) to color/bg.
   Background is forced transparent so the FluentUI Card chrome owns the surface color. */
.shiki{background:transparent !important;display:block;font-feature-settings:"calt","liga" !important;}
/* Shiki emits a literal newline between adjacent .line spans. With block-level
   lines those newlines would each render as an extra empty line inside the pre,
   doubling the gap between code rows. Collapsing line-height to 0 on .shiki code
   makes the inter-line whitespace contribute zero height; .line restores its own
   line-height so the actual code reads normally. */
.shiki code{background:transparent !important;display:block;line-height:0;}
html[data-theme="dark"] .shiki{color:var(--shiki-dark) !important;}
html[data-theme="dark"] .shiki span{color:var(--shiki-dark) !important;}
html[data-theme="dark"] .shiki span[style*="--shiki-dark-font-style"]{font-style:var(--shiki-dark-font-style) !important;}
html[data-theme="dark"] .shiki span[style*="--shiki-dark-font-weight"]{font-weight:var(--shiki-dark-font-weight) !important;}
html[data-theme="dark"] .shiki span[style*="--shiki-dark-text-decoration"]{text-decoration:var(--shiki-dark-text-decoration) !important;}
.shiki .line{display:block;line-height:1.55;min-height:1.25em;}
.vellum-line-highlight{background:#0078d420 !important;box-shadow:inset 3px 0 0 #0078d4;display:block;}

/* Line numbers (opt-in via .has-line-numbers on the pre). */
.shiki.has-line-numbers{counter-reset:line;}
.shiki.has-line-numbers .line::before{counter-increment:line;content:counter(line);display:inline-block;width:1.6em;margin-right:1em;text-align:right;color:var(--vellum-code-fg-muted);user-select:none;font-variant-numeric:tabular-nums;}

/* Shiki transformer notation classes — let authors annotate code with
   // [!code highlight], // [!code ++], // [!code focus], etc.
   See @shikijs/transformers for the full syntax. */
.shiki .line.highlighted{background:#0078d420;box-shadow:inset 3px 0 0 #0078d4;display:block;}
.shiki .line.diff.add{background:#1f883d20;box-shadow:inset 3px 0 0 #1f883d;display:block;}
.shiki .line.diff.add::before{content:"+";display:inline-block;width:1em;margin-right:0.5em;color:#1f883d;}
.shiki .line.diff.remove{background:#d1242f20;box-shadow:inset 3px 0 0 #d1242f;display:block;opacity:0.8;}
.shiki .line.diff.remove::before{content:"-";display:inline-block;width:1em;margin-right:0.5em;color:#d1242f;}
.shiki.has-focused .line:not(.focused){opacity:0.4;filter:blur(0.5px);transition:opacity 200ms ease, filter 200ms ease;}
.shiki.has-focused:hover .line:not(.focused){opacity:1;filter:none;}
.shiki .line.highlighted.error{background:#d1242f20;box-shadow:inset 3px 0 0 #d1242f;display:block;}
.shiki .line.highlighted.warning{background:#bf872720;box-shadow:inset 3px 0 0 #bf8727;display:block;}
.shiki .highlighted-word{background:#0078d433;padding:0 2px;border-radius:2px;}

@page{margin:18mm 16mm;}
@media print{
  html,body{background:#fff !important;color:#000 !important;}
  header,aside,.vellum-no-print{display:none !important;}
  main{padding:0 !important;}
  .vellum-grid{grid-template-columns:1fr !important;}
  a{color:#000 !important;text-decoration:underline;}
  a[href^="http"]::after{content:" (" attr(href) ")";font-size:0.85em;color:#444;}
  .vellum-code-block,pre{break-inside:avoid;}
  h1,h2,h3,h4{break-after:avoid;}
}
`;

  // Theme resolution runs synchronously in <head> before first paint and
  // sets <html data-theme>. Priority:
  //   1. Explicit `vellum-theme` cookie (set by the toggle button) — wins always.
  //   2. The OS preference.
  // When the result differs from the theme the page was rendered in, nothing
  // reloads: the page CSS keys off [data-theme], `themeTokenCss` below covers
  // FluentUI's tokens, and the client switches its own state after hydration.
  const pageTheme = payload.initialTheme;
  const themeScript = `(function(){var d=document.documentElement;try{var m=document.cookie.match(/(?:^|; )vellum-theme=(light|dark)/);if(m){d.dataset.theme=m[1];return;}d.dataset.theme=(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light';}catch(e){d.dataset.theme=${JSON.stringify(pageTheme)};}})();`;

  // FluentProvider renders only the page theme's tokens. This rule carries
  // the other theme's, applied when the script above picked it. It outranks
  // FluentProvider's own `.fui-FluentProviderR0` rule, and once the client
  // has switched themes the two agree.
  const otherTheme = pageTheme === "dark" ? "light" : "dark";
  const themeTokenCss = cachedThemeTokenCss(otherTheme, site.themeColor);
  const faviconHref = site.favicon ? prependSiteBase(site.favicon, site.base) : undefined;
  const faviconTag = faviconHref ? buildFaviconTag(faviconHref) : "";
  const customHead = site.head?.length ? renderHeadTags(site.head) : "";

  return `<!doctype html>
<html lang="${escapeAttr(canonicalLocaleCode(payload.route.localeCode))}" data-theme="${payload.initialTheme}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="${escapeAttr(themeColor)}">
  <script>${themeScript}</script>
${seoHead}
  ${faviconTag}
  <style id="vellum-base">${baseCss}</style>
  ${styleHtml}
  <style id="vellum-theme-tokens">${themeTokenCss}</style>
  ${cssLinks}${react.css}
  ${jsTags}${react.js}${customHead}${extraHead ? `\n  ${extraHead}` : ""}
</head>
<body>
  <div id="vellum-root">${html}</div>
</body>
</html>`;
}

const VOID_HEAD_TAGS = new Set(["base", "link", "meta"]);
const SAFE_TAG_NAME = /^[a-z][a-z0-9-]*$/i;
const SAFE_ATTR_NAME = /^[a-zA-Z_:][\w:.-]*$/;

function renderHeadTags(tags: HeadTag[]): string {
  const out: string[] = [];
  for (const entry of tags) {
    const [tag, attrs = {}, content] = entry;
    if (typeof tag !== "string" || !SAFE_TAG_NAME.test(tag)) continue;
    const lower = tag.toLowerCase();
    const attrStr = Object.entries(attrs)
      .filter(([k]) => SAFE_ATTR_NAME.test(k))
      .map(([k, v]) => ` ${k}="${escapeAttr(String(v))}"`)
      .join("");
    if (VOID_HEAD_TAGS.has(lower)) {
      out.push(`\n  <${lower}${attrStr}>`);
    } else {
      const body =
        content == null
          ? ""
          : lower === "script" || lower === "style"
            ? String(content).replace(new RegExp(`</${lower}`, "gi"), `<\\/${lower}`)
            : escapeHtml(String(content));
      out.push(`\n  <${lower}${attrStr}>${body}</${lower}>`);
    }
  }
  return out.join("");
}

const themeTokenCache = new Map<string, string>();
function cachedThemeTokenCss(theme: "light" | "dark", accent: string | undefined): string {
  const key = `${theme}:${accent ?? ""}`;
  let css = themeTokenCache.get(key);
  if (css === undefined) {
    css = createCSSRuleFromTheme(
      `html[data-theme="${theme}"] .fui-FluentProvider`,
      createVellumTheme(theme === "dark", accent),
    );
    themeTokenCache.set(key, css);
  }
  return css;
}

function buildFaviconTag(href: string): string {
  const clean = href.split(/[?#]/)[0]!.toLowerCase();
  const type = clean.endsWith(".svg")
    ? "image/svg+xml"
    : clean.endsWith(".png")
      ? "image/png"
      : clean.endsWith(".ico")
        ? "image/x-icon"
        : clean.endsWith(".webp")
          ? "image/webp"
          : null;
  return type
    ? `<link rel="icon" type="${type}" href="${escapeAttr(href)}">`
    : `<link rel="icon" href="${escapeAttr(href)}">`;
}

// The head tags for the repo's React components the page uses
// (RepoComponent.tsx): their stylesheets, which then apply from the first
// paint, and preloads of their modules, the chunks those import and the
// engine's modules those do, all fetched alongside the client's own.
function reactHead(payload: BootstrapPayload, assets: ClientAssets): { css: string; js: string } {
  const components = Object.values(payload.reactComponents ?? {});
  if (!components.length) return { css: "", js: "" };
  const unique = (urls: string[]) => [...new Set(urls)].map(escapeAttr);
  const css = unique(components.flatMap((c) => c.css));
  const js = unique([...components.flatMap((c) => c.js), ...assets.engine.loaders]);
  return {
    css: css.map((href) => `<link rel="stylesheet" href="${href}">`).join(""),
    js: js.map((href) => `<link rel="modulepreload" href="${href}">`).join(""),
  };
}

// --- SEO head -------------------------------------------------------------

// Builds the title/description/canonical/OG/Twitter/JSON-LD bundle. Kept as
// one function so all of the head's metadata reasoning lives in one place
// instead of being scattered through template literal interpolations.
function buildSeoHead(payload: BootstrapPayload, siteOrigin: string | null): string {
  const { config, route, page, error } = payload;
  const { site } = config;
  // Without `site.url` every URL below stays root-relative.
  const origin = siteOrigin ?? "";

  const frontmatter = (page.meta.frontmatter ?? {}) as Record<string, unknown>;

  const pageTitle = page.meta.title ? `${page.meta.title} · ${site.title}` : site.title;
  const description = (page.meta.description ?? site.tagline ?? "").toString().trim();

  // Canonical URL. Errors get no canonical (the URL is fictitious — pointing
  // search engines at it would propagate the bad link). A page that shows
  // another locale's page, which it has no translation of, has that page's.
  // Everything else absolutizes the route's canonical path against the site
  // origin.
  const currentLocale = site.locales.find((l) => l.code === route.localeCode);
  const sourceLocale = site.locales.find((l) => l.code === page.meta.fallbackLocale);
  const canonicalPath =
    currentLocale && sourceLocale
      ? swapLocalePrefix(route.canonicalUrl, currentLocale, sourceLocale, site.base)
      : route.canonicalUrl;
  const canonicalAbsolute = error ? null : `${origin}${canonicalPath}`;
  // The language of the page's content: that page's, too.
  const contentLocale = sourceLocale ?? currentLocale;

  // OG image: page frontmatter wins (already rewritten with `site.base` by
  // `page.ts`), then repo logo / site logo (unprefixed config paths).
  const fmImage = pickString(frontmatter, ["image", "cover", "ogImage", "og_image"]);
  const configImage = route.repo?.logo ?? site.logo ?? null;
  const ogImage = fmImage
    ? absolutize(fmImage, origin, route.canonicalUrl, site.base, true)
    : configImage
      ? absolutize(configImage, origin, route.canonicalUrl, site.base, false)
      : null;
  const ogImageAlt =
    pickString(frontmatter, ["imageAlt", "ogImageAlt"]) ??
    (page.meta.title ? `${page.meta.title} — ${site.title}` : site.title);

  // Author + keywords from frontmatter, with `tags:` folded into keywords as
  // a courtesy (a lot of doc systems use the two interchangeably).
  const author = pickString(frontmatter, ["author"]) ?? page.meta.lastUpdated?.author ?? null;
  const keywords = collectKeywords(frontmatter);

  // article:* tags only make sense for actual article-shaped pages. The
  // homepage repo's index and the layout: home pages are website-shaped.
  const isHomepageIndex = route.repoSlug === site.homepageRepo && route.pagePath === "index";
  const layout = pickString(frontmatter, ["layout"]);
  const isWebsite = isHomepageIndex || layout === "home" || layout === "search";
  const ogType = isWebsite ? "website" : "article";

  const publishedTime = pickString(frontmatter, ["date", "publishedTime", "published"]) ?? null;
  const modifiedTime =
    pickString(frontmatter, ["lastUpdated", "modifiedTime", "modified"]) ??
    page.meta.lastUpdated?.iso ??
    null;

  // Robots: noindex on error pages and the search shell. Both are dynamic
  // or transient and have no SEO value (and the search page's content lives
  // in the querystring, which crawlers should not be encouraged to enumerate).
  const noIndex = !!error || layout === "search";

  // Twitter site handle: derive from the configured x/twitter social link if
  // one exists — saves authors from configuring the same handle twice.
  const twitterSiteHandle =
    pickTwitterHandle(route.repo?.socialLinks ?? null) ??
    pickTwitterHandle(site.socialLinks ?? null) ??
    null;

  // Locale + i18n alternates. We emit a hreflang per configured locale so
  // search engines can return the right translation to the right reader.
  // Alternates are emitted for every configured locale, translated or not:
  // a locale without a translation shows another locale's page, whose
  // canonical URL is that page's, and Google ignores the alternate.
  const alternates =
    !error && currentLocale
      ? site.locales.map((loc) => ({
          loc,
          href: `${origin}${swapLocalePrefix(route.canonicalUrl, currentLocale, loc, site.base)}`,
        }))
      : [];
  const defaultLocaleConfig =
    site.locales.find((l) => l.code === site.defaultLocale) ?? currentLocale;

  // --- HTML emit ---------------------------------------------------------

  const lines: string[] = [];

  // Document basics.
  lines.push(`  <title>${escapeHtml(pageTitle)}</title>`);
  if (description) {
    lines.push(`  <meta name="description" content="${escapeAttr(description)}">`);
  }
  lines.push(`  <meta name="generator" content="Vellum">`);
  if (author) {
    lines.push(`  <meta name="author" content="${escapeAttr(author)}">`);
  }
  if (keywords) {
    lines.push(`  <meta name="keywords" content="${escapeAttr(keywords)}">`);
  }
  if (noIndex) {
    lines.push(`  <meta name="robots" content="noindex, nofollow">`);
  } else {
    lines.push(`  <meta name="robots" content="index, follow">`);
  }

  // Canonical + i18n alternates.
  if (canonicalAbsolute) {
    lines.push(`  <link rel="canonical" href="${escapeAttr(canonicalAbsolute)}">`);
  }
  for (const alt of alternates) {
    const tag = canonicalLocaleCode(alt.loc.code);
    lines.push(
      `  <link rel="alternate" hreflang="${escapeAttr(tag)}" href="${escapeAttr(alt.href)}">`,
    );
  }
  if (currentLocale && defaultLocaleConfig && !error) {
    const defaultHref = `${origin}${swapLocalePrefix(route.canonicalUrl, currentLocale, defaultLocaleConfig, site.base)}`;
    lines.push(`  <link rel="alternate" hreflang="x-default" href="${escapeAttr(defaultHref)}">`);
  }
  // The same page as Markdown, for agents. The client updates it as it
  // navigates (context.tsx).
  if (page.meta.markdownUrl) {
    lines.push(
      `  <link rel="alternate" type="text/markdown" href="${escapeAttr(`${origin}${page.meta.markdownUrl}`)}">`,
    );
  }

  // Open Graph.
  lines.push(`  <meta property="og:site_name" content="${escapeAttr(site.title)}">`);
  lines.push(`  <meta property="og:title" content="${escapeAttr(pageTitle)}">`);
  if (description) {
    lines.push(`  <meta property="og:description" content="${escapeAttr(description)}">`);
  }
  lines.push(`  <meta property="og:type" content="${ogType}">`);
  // og:url must be absolute, so it needs `site.url`.
  if (canonicalAbsolute && siteOrigin) {
    lines.push(`  <meta property="og:url" content="${escapeAttr(canonicalAbsolute)}">`);
  }
  if (contentLocale) {
    lines.push(
      `  <meta property="og:locale" content="${escapeAttr(toBcp47Underscore(contentLocale.code))}">`,
    );
    for (const loc of site.locales) {
      if (loc.code === contentLocale.code) continue;
      lines.push(
        `  <meta property="og:locale:alternate" content="${escapeAttr(toBcp47Underscore(loc.code))}">`,
      );
    }
  }
  if (ogImage) {
    lines.push(`  <meta property="og:image" content="${escapeAttr(ogImage)}">`);
    lines.push(`  <meta property="og:image:alt" content="${escapeAttr(ogImageAlt)}">`);
  }

  // article:* — only for article-shaped pages.
  if (!isWebsite && !error) {
    if (publishedTime) {
      lines.push(
        `  <meta property="article:published_time" content="${escapeAttr(publishedTime)}">`,
      );
    }
    if (modifiedTime) {
      lines.push(`  <meta property="article:modified_time" content="${escapeAttr(modifiedTime)}">`);
    }
    if (author) {
      lines.push(`  <meta property="article:author" content="${escapeAttr(author)}">`);
    }
    if (route.repo?.displayName) {
      lines.push(
        `  <meta property="article:section" content="${escapeAttr(route.repo.displayName)}">`,
      );
    }
    for (const tag of collectTags(frontmatter)) {
      lines.push(`  <meta property="article:tag" content="${escapeAttr(tag)}">`);
    }
  }

  // Twitter card. summary_large_image is the right default for docs — the
  // image is decorative, not a thumbnail of a small avatar.
  lines.push(`  <meta name="twitter:card" content="summary_large_image">`);
  lines.push(`  <meta name="twitter:title" content="${escapeAttr(pageTitle)}">`);
  if (description) {
    lines.push(`  <meta name="twitter:description" content="${escapeAttr(description)}">`);
  }
  if (ogImage) {
    lines.push(`  <meta name="twitter:image" content="${escapeAttr(ogImage)}">`);
  }
  if (twitterSiteHandle) {
    lines.push(`  <meta name="twitter:site" content="${escapeAttr(twitterSiteHandle)}">`);
    lines.push(`  <meta name="twitter:creator" content="${escapeAttr(twitterSiteHandle)}">`);
  }

  // JSON-LD structured data. Three blocks: site, breadcrumbs (when nested),
  // and the page itself (Article or WebPage). Search engines prefer the
  // schema.org vocabulary over scattering meta tags, and the marginal
  // bytes are negligible compared to the head's CSS.
  const ldBlocks: object[] = [];

  ldBlocks.push({
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: site.title,
    url: `${origin}${prependSiteBase("/", site.base)}`,
    ...(site.tagline ? { description: site.tagline } : {}),
    ...(site.logo ? { image: absolutize(site.logo, origin, undefined, site.base, false) } : {}),
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${origin}${prependSiteBase(`${currentLocale?.prefix ? `/${currentLocale.prefix}` : ""}/search?q={search_term_string}`, site.base)}`,
      },
      "query-input": "required name=search_term_string",
    },
  });

  if (!error && !isWebsite) {
    const breadcrumbs = buildBreadcrumbs(payload, origin);
    if (breadcrumbs.length > 1) {
      ldBlocks.push({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: breadcrumbs.map((b, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name: b.name,
          item: b.url,
        })),
      });
    }
  }

  if (!error) {
    const pageLd: Record<string, unknown> = {
      "@context": "https://schema.org",
      "@type": isWebsite ? "WebPage" : "TechArticle",
      headline: page.meta.title || site.title,
      ...(description ? { description } : {}),
      ...(canonicalAbsolute ? { url: canonicalAbsolute, mainEntityOfPage: canonicalAbsolute } : {}),
      ...(ogImage ? { image: ogImage } : {}),
      ...(publishedTime ? { datePublished: publishedTime } : {}),
      ...(modifiedTime ? { dateModified: modifiedTime } : {}),
      ...(author ? { author: { "@type": "Person", name: author } } : {}),
      ...(contentLocale ? { inLanguage: canonicalLocaleCode(contentLocale.code) } : {}),
      publisher: {
        "@type": "Organization",
        name: site.title,
        ...(site.logo
          ? {
              logo: {
                "@type": "ImageObject",
                url: absolutize(site.logo, origin, undefined, site.base, false),
              },
            }
          : {}),
      },
    };
    ldBlocks.push(pageLd);
  }

  for (const block of ldBlocks) {
    // </script> in the JSON would break out of the script context — escape
    // the forward slash so the browser's HTML parser leaves it alone.
    const json = JSON.stringify(block).replace(/</g, "\\u003c");
    lines.push(`  <script type="application/ld+json">${json}</script>`);
  }

  return lines.join("\n");
}

// --- helpers --------------------------------------------------------------

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

// Collects `keywords` (string or array) and `tags` from frontmatter into a
// single comma-separated meta value. Deduplicates and trims.
function collectKeywords(fm: Record<string, unknown>): string | null {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === "string") {
      v.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((s) => out.add(s));
    } else if (Array.isArray(v)) {
      v.forEach((item) => typeof item === "string" && item.trim() && out.add(item.trim()));
    }
  };
  add(fm.keywords);
  add(fm.tags);
  return out.size ? Array.from(out).join(", ") : null;
}

function collectTags(fm: Record<string, unknown>): string[] {
  const out: string[] = [];
  const v = fm.tags;
  if (typeof v === "string") {
    v.split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((s) => out.push(s));
  } else if (Array.isArray(v)) {
    v.forEach((item) => typeof item === "string" && item.trim() && out.push(item.trim()));
  }
  return out;
}

// og:locale wants underscore, not dash ("en_US" not "en-US").
function toBcp47Underscore(code: string): string {
  return canonicalLocaleCode(code).replace("-", "_");
}

// Swaps the locale prefix of a canonical URL path. "/zh/prism/foo" with
// from=zh, to=en (prefix="") becomes "/prism/foo"; the reverse direction
// re-prepends "/zh". Preserves `site.base` when configured.
function swapLocalePrefix(
  canonicalUrl: string,
  from: LocaleConfig,
  to: LocaleConfig,
  siteBase?: string,
): string {
  let stripped = stripSiteBase(canonicalUrl, siteBase);
  if (from.prefix) {
    const re = new RegExp(`^/${escapeRegExp(from.prefix)}(?=/|$)`);
    stripped = stripped.replace(re, "");
    if (stripped === "") stripped = "/";
  }
  const swapped = !to.prefix ? stripped || "/" : `/${to.prefix}${stripped === "/" ? "" : stripped}`;
  return prependSiteBase(swapped, siteBase);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Absolutize a URL string against the request origin. Already-absolute URLs
// (https://…, //…, data:…, mailto:…) pass through unchanged. Origin-rooted
// paths (/foo) get `siteBase` (unless `alreadyPrefixed`) and the origin
// prepended. Anything else is treated as relative to the current page URL.
function absolutize(
  url: string,
  origin: string,
  currentPath?: string,
  siteBase?: string,
  alreadyPrefixed = false,
): string {
  if (/^[a-z]+:\/\//i.test(url) || url.startsWith("//") || url.startsWith("data:")) {
    return url;
  }
  if (url.startsWith("/")) {
    return `${origin}${alreadyPrefixed ? withSiteBase(url, siteBase) : prependSiteBase(url, siteBase)}`;
  }
  const base = currentPath ?? prependSiteBase("/", siteBase);
  // For a page at /repo/foo, a relative "img.png" resolves to /repo/img.png.
  const baseDir = base.endsWith("/") ? base : base.replace(/\/[^/]*$/, "/");
  return `${origin}${baseDir}${url}`;
}

// Find a twitter/x social link and return its handle prefixed with `@`.
// Returns null when there's no matching link or the URL doesn't look like
// a profile URL we can parse.
function pickTwitterHandle(links: SocialLink[] | null | undefined): string | null {
  if (!links?.length) return null;
  for (const link of links) {
    const icon = typeof link.icon === "string" ? link.icon : null;
    if (icon !== "twitter" && icon !== "x") continue;
    const m = link.link.match(/(?:twitter\.com|x\.com)\/(?:#!\/)?@?([A-Za-z0-9_]+)/);
    if (m?.[1]) return `@${m[1]}`;
  }
  return null;
}

interface Crumb {
  name: string;
  url: string;
}

// Build a Home → Repo → Page breadcrumb trail. The URLs stay locale-prefixed
// so the trail makes sense for the reader's current locale.
function buildBreadcrumbs(payload: BootstrapPayload, origin: string): Crumb[] {
  const { route, config } = payload;
  const { site } = config;
  const locale = site.locales.find((l) => l.code === route.localeCode);
  const prefix = locale?.prefix ? `/${locale.prefix}` : "";

  const out: Crumb[] = [
    { name: site.title, url: `${origin}${prependSiteBase(prefix || "/", site.base)}` },
  ];

  if (route.repo && !route.repo.mountAtRoot && route.repoSlug !== site.homepageRepo) {
    out.push({
      name: route.repo.displayName,
      url: `${origin}${prependSiteBase(`${prefix}/${route.repoSlug}`, site.base)}`,
    });
  }

  if (route.pagePath && route.pagePath !== "index") {
    out.push({
      name: payload.page.meta.title || route.pagePath,
      url: `${origin}${route.canonicalUrl}`,
    });
  }

  return out;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

// An attribute value React wrote, as text.
function unescapeAttr(s: string): string {
  return s.replace(/&(quot|#x27|#39|lt|gt|amp);/g, (_, e: string) =>
    e === "quot" ? '"' : e === "lt" ? "<" : e === "gt" ? ">" : e === "amp" ? "&" : "'",
  );
}
