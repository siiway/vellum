---
title: Configuration reference
description: "Every field in vellum.config.json explained, with examples."
---

# Configuration reference

Vellum's build reads `vellum.config.ts` (or `.mts`, `.mjs`, `.js`, `.json`)
at the project root — or runs zero-config in single-repo mode when none is
present. TypeScript configs can import `defineConfig` from `@siiway/vellum`
for full editor type-checking. For JSON configs, `@siiway/vellum` exports a
JSON Schema at `@siiway/vellum/schema.json`
(`packages/vellum/src/shared/site-schema.json` in this repository).

The schema is generated from
[`packages/vellum/src/shared/types.ts`](https://github.com/siiway/vellum/blob/main/packages/vellum/src/shared/types.ts)
by `bun run gen:schema`; edit the types if you add new fields.

## Top-level shape

```json
{
  "$schema": "./node_modules/@siiway/vellum/dist/site-schema.json",
  "site": {
    /* SiteConfig */
  },
  "repos": [
    /* RepoConfig, ... (optional; omit for single-repo mode) */
  ],
  "nav": [
    /* NavItem, ... */
  ],
  "host": "cloudflare",
  "diagrams": { "kroki": true }
}
```

When `repos` is omitted, Vellum runs in **single-repo mode**: it reads from
`docs/` (or the project root if `docs/` doesn't exist, overridable via
top-level `docsRoot`), serves pages directly at `/` and `/getting-started`
(without a `/{slug}` segment), and defaults `host` to `"static"`. You can also
set single-repo shorthands (`docsRoot`, `sidebar`, `editLinkPattern`,
`localeDirs`, `landingPage`) directly at the top level.

`nav` is optional and is the **site-level** top navigation (each repo can
override it with inline `nav`, `vellum.json#nav`, or VitePress
`themeConfig.nav`).

`host` chooses which platform files the build writes: `"cloudflare"` or
`"netlify"` emit `_redirects` and `_headers`; `"static"` and `"vercel"` emit
plain static output without Cloudflare-specific files. Defaults to `"static"`
in single-repo mode and `"cloudflare"` when `repos` is configured.

`diagrams.kroki` controls build-time Mermaid SVG rendering via Kroki. It
defaults to `false` (client-side Mermaid rendering, no external network calls)
so private docs aren't sent to a third-party service. Set `true` to use
`https://kroki.io` (or `VELLUM_KROKI_URL`), or pass a custom Kroki origin URL.

## SiteConfig

| Field           | Required | Notes                                                                                     |
| --------------- | :------: | ----------------------------------------------------------------------------------------- |
| `title`         |    ✓¹    | Brand name in the NavBar and `<title>` suffix (inferred from `package.json` if omitted).  |
| `homepageRepo`  |    ✓¹    | Slug of the repo whose root is the landing page, served at `/{prefix}`.                   |
| `defaultLocale` |    ✓¹    | Locale that URLs without a locale prefix go to, and `/` falls back to.                    |
| `locales`       |    ✓¹    | `[ { code, label, prefix } ]`. An empty `prefix` serves the locale without one.           |
| `base`          |          | Subpath base URL when hosted under a prefix (e.g. `"/my-repo/"`). Defaults to `"/"`.      |
| `tagline`       |          | Shown on landing pages with the `home` layout.                                            |
| `logo`          |          | URL of the site logo.                                                                     |
| `favicon`       |          | URL of the favicon.                                                                       |
| `themeColor`    |          | Accent hex (buttons, links, focus) and `<meta name="theme-color">`, e.g. `#0078d4`.       |
| `footer`        |          | Footer text rendered below every page.                                                    |
| `url`           |          | Public origin, e.g. `https://docs.example.com`. See below.                                |
| `lastUpdated`   |          | Read git commit timestamps for "Last updated" (defaults to `true`, local and GitHub).     |
| `head`          |          | Extra `<head>` elements as `[tag, attrs, content?]` tuples, as in VitePress.              |
| `customCss`     |          | Project-relative CSS files copied into `/assets/` and linked in every page's `<head>`.    |
| `socialLinks`   |          | NavBar icon links, `[ { icon, link, ariaLabel? } ]`, as in VitePress.                     |
| `searchAliases` |          | Search synonyms, `{ term: [synonyms] }`. See [Search](./search#synonyms).                 |
| `contentSignal` |          | How AI may use the content, `{ search, "ai-input", "ai-train" }`. See below.              |

¹ Optional in single-repo / zero-config mode: Vellum supplies sensible
defaults (`en` with empty prefix, inferred title, and root-mounted local docs).

`url` makes the canonical, Open Graph and hreflang URLs in each page's head
absolute, and is what the sitemap and the
[files for AI agents](./build-and-deployment#ai-agents) need. Without it those
URLs stay root-relative, `og:url` is left out, and the build writes neither
`sitemap.xml` nor the agent files.

`contentSignal` states how AI may use the site's content, as a
[Content-Signal](https://contentsignals.org) line in `robots.txt`. Each of
`search` (search engines), `ai-input` (as input to an AI's answer) and
`ai-train` (training models) is `true` or `false`; one left out states no
preference.

```json
"contentSignal": { "search": true, "ai-input": true, "ai-train": false }
```

writes `Content-Signal: search=yes, ai-input=yes, ai-train=no`.

::: tip One homepage, many sources
Set `homepageRepo` to a local-source repo with `layout: ms-learn` if you want
a Microsoft Learn-style landing page (see [Layouts](./layouts)). The bundled
config does exactly this — the landing page lives in `local-docs/homepage/`.
:::

## RepoConfig

A repo is a slice of documentation — one section in the URL space
(`/{prefix}/{slug}/...`), one sidebar, one search index. You'll typically have one
RepoConfig per actual GitHub repo you're documenting, plus optional local
sources for your handbook and landing page.

| Field               | Required | Notes                                                                                  |
| ------------------- | :------: | -------------------------------------------------------------------------------------- |
| `slug`              |    ✓     | URL segment. Must match `^[a-z0-9][a-z0-9-]*$`.                                        |
| `displayName`       |    ✓     | Shown in the brand crumb and 404 suggestions.                                          |
| `docsRoot`          |    ✓     | Path inside the source to the docs tree. Empty string means the source root.           |
| `source`            |          | `"github"` (default) or `"local"`. See [Sources](./sources).                           |
| `owner`             |    ✓¹    | GitHub owner. Required when `source: "github"`.                                        |
| `repo`              |    ✓¹    | GitHub repo. Required when `source: "github"`.                                         |
| `branch`            |    ✓¹    | Branch the build clones. Required when `source: "github"`.                             |
| `localPath`         |          | Override for `local-docs/{slug}`. Local sources only.                                  |
| `description`       |          | Description of the repo's index page when its frontmatter sets none.                   |
| `logo`              |          | Per-repo logo URL.                                                                     |
| `editLinkPattern`   |          | Template for "Edit this page" — `:path` is replaced with the docs-root-relative path.  |
| `versions`          |          | `[ { label, branch, default? } ]`. Only the `default` entry (else the first) is built. |
| `localeDirs`        |          | Source directory per locale code. See [i18n](./i18n#per-repo-content-layout).          |
| `landingPage`       |          | Path the repo's root URL redirects to, e.g. `"v0.4"` for docs versioned by directory.  |
| `hideInBrand`       |          | Hides the repo's displayName crumb after the site title. Useful for the homepage repo. |
| `excludeFromSearch` |          | Leaves the repo out of cross-repo search, e.g. the homepage repo.                      |
| `socialLinks`       |          | NavBar icon links inside this repo, instead of the site's.                             |
| `searchAliases`     |          | Search synonyms for this repo, on top of the site's.                                   |
| `mountAtRoot`       |          | Serves this repo at `/{prefix}/{page}` without a `/{slug}` URL segment.                |
| `sidebar`           |          | Inline sidebar groups, taking precedence over `vellum.json` and VitePress config.      |
| `nav`               |          | Inline per-repo top navigation override.                                               |

¹ Conditionally required: the JSON schema enforces `owner` / `repo` / `branch`
when `source` is `"github"` (or omitted).

::: details Full example

```json
{
  "slug": "prism",
  "owner": "siiway",
  "repo": "prism",
  "branch": "main",
  "docsRoot": "docs",
  "displayName": "Prism",
  "description": "Self-hosted OAuth 2.0 / OpenID Connect on Cloudflare Workers.",
  "logo": "https://icons.siiway.org/prism/icon.svg",
  "editLinkPattern": "https://github.com/siiway/prism/edit/main/docs/:path",
  "searchAliases": { "idp": ["identity provider", "oidc"] }
}
```

:::

## NavItem

The site-level top nav. Per-repo navs (from `vellum.json#nav`, per-locale
`vellum.json#locales[code].nav`, or VitePress `themeConfig.nav`) take
precedence when a reader is inside that repo.

| Field         | Required | Notes                                                                           |
| ------------- | :------: | ------------------------------------------------------------------------------- |
| `text`        |    ✓     | Label shown in the NavBar.                                                      |
| `link`        |    ✓²    | Destination URL or site-relative path. Either `link` or `items` is required.    |
| `items`       |    ✓²    | Sub-items, turning the entry into a dropdown.                                   |
| `activeMatch` |          | Regex against the page's path in the docs (`/zh/guide/intro`), as in VitePress. |

² Exactly one of `link` / `items` must be set (enforced by the JSON schema's `oneOf`).

## Environment variables

The build reads these from its environment:

| Var                   | Default | Purpose                                                                                             |
| --------------------- | :-----: | --------------------------------------------------------------------------------------------------- |
| `VELLUM_GITHUB_TOKEN` |  empty  | Token for cloning private repos. Public repos don't need it.                                        |
| `VELLUM_KROKI_URL`    |  empty  | Kroki endpoint for build-time Mermaid SVGs (enables Kroki unless `diagrams.kroki` is `false`).      |

In GitHub Actions, set `VELLUM_GITHUB_TOKEN` as a repository secret; the
workflows pass it to the build. The deployed site needs no variables or
bindings: it's static assets only.

## Regenerating the schema

When you edit `packages/vellum/src/shared/types.ts`:

```bash
bun run gen:schema
```

This re-derives `packages/vellum/src/shared/site-schema.json` from the
TypeScript types, preserving the curated descriptions, regex patterns, and
conditional requireds defined in `packages/vellum/scripts/gen-site-schema.ts`.
