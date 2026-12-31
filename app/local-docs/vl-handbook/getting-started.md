---
title: Getting Started
description: "Install @siiway/vellum for a standalone docs site, or run a multi-repo portal."
---

# Getting Started

You can use Vellum in two ways:

1. **As a standalone npm package (`@siiway/vellum`)** — drop it into any
   project like VitePress, run `vellum dev` with live reload, and publish
   `dist/site` to any static host (GitHub Pages, Cloudflare, Netlify, Vercel,
   S3). Works on **Node 22+** and **Bun**.
2. **As a multi-repo docs portal** — combine multiple GitHub repositories and
   local docs into one unified site (the `app/` workspace in this repository
   is a live example deployed to Cloudflare Workers).

## Option A: Standalone package (`@siiway/vellum`)

Install the package and scaffold a starter site:

```bash
npm install -D @siiway/vellum
npx vellum init
npx vellum dev
```

Or with Bun:

```bash
bun add -d @siiway/vellum
bunx vellum init
bunx vellum dev
```

`vellum init` creates `vellum.config.ts`, `docs/index.md`, and
`docs/guide/getting-started.md`. `vellum dev` starts a local dev server on
`http://127.0.0.1:5173` that renders pages on demand and reloads the browser
automatically whenever you edit Markdown, custom CSS, or `vellum.config.ts`.

Zero-config works too: if you already have Markdown files in `docs/` (or the
project root), run `npx vellum dev` directly without a config file.

Build and preview the static output:

```bash
npx vellum build       # writes dist/site
npx vellum preview     # serves dist/site on http://127.0.0.1:4173
```

Pass `--base /my-repo/` (or set `site.base` in `vellum.config.ts`) when
hosting under a subpath such as GitHub Pages.

## Option B: Multi-repo portal (this repository)

We assume you have **Bun 1.1+**, **Node 22+**, and **git** installed (plus
`VELLUM_GITHUB_TOKEN` if cloning private GitHub docs repos, and a Cloudflare
account if deploying with Wrangler).

::: tip Built-in example config
The default `app/vellum.config.json` in this repository is pre-configured with
SiiWay's docs repos (`siiway/prism`, `siiway/glint`) and this local handbook,
so you can run `bun run dev` right away to try out a multi-repo portal before
swapping in your own repos.
:::

### 1. Clone and install

```bash
git clone https://github.com/siiway/vellum.git
cd vellum
bun install
```

### 2. Develop locally

```bash
bun run dev
```

This builds the `@siiway/vellum` workspace package and starts `vellum dev` in
`app/` with live reload (cloning any missing GitHub repos into `app/.sources/`
on first start).

When developing the engine itself (`packages/vellum/src/`), rebuild the
package or full site from the repository root:

| You changed                             | Run                              |
| --------------------------------------- | -------------------------------- |
| Local docs or `app/vellum.config.json`  | Auto-reloads in `bun run dev`    |
| Package code (`packages/vellum/src/`)   | `bun run build:pkg`              |
| Full static site build (`app/dist/site`)| `bun run build`                  |
| Nothing; you want new docs repo commits | `bun run --cwd app update`       |

Pass `--no-fetch` (`vellum build --no-fetch` or `vellum dev --no-fetch`) to
reuse the repos already cloned under `.sources/` without fetching updates.

### 3. Configure your repos

Open [`app/vellum.config.json`](./configuration) (or create a
`vellum.config.ts` with `defineConfig`) and replace the bundled examples with
your own. The minimum viable repo entry is:

# [GitHub source](#tab/github)

```json
{
  "slug": "my-docs",
  "owner": "your-github-org",
  "repo": "my-repo",
  "branch": "main",
  "docsRoot": "docs",
  "displayName": "My Docs"
}
```

The build clones `https://github.com/your-github-org/my-repo` at `main` and
renders the Markdown under `docs/`.

# [Local source](#tab/local)

```json
{
  "slug": "my-docs",
  "source": "local",
  "docsRoot": "",
  "displayName": "My Docs"
}
```

Drop `.md` files into `local-docs/my-docs/`. The build reads them from
there.

---

See [Sources](./sources) for the full comparison and other config options.

### 4. Author a page

Create `docs/index.md` (or `local-docs/my-docs/index.md`):

````md
---
title: My Docs
description: A short tagline.
---

# Welcome

This page uses **Markdown**, plus a few Vellum extras:

::: tip
Callouts work like in VitePress.
:::

```mermaid
flowchart LR
  A --> B
```
````

In single-repo mode the page is at `/`; in multi-repo mode it is at
`/{prefix}/my-docs` (`/en-US/my-docs` with the bundled config).

### 5. Deploy

Upload `dist/site` to any static host, or deploy the bundled `app/` portal to
Cloudflare Workers:

```bash
bun run build
bun run --cwd app deploy
```

::: tip Keep multi-repo content current
A deploy is a snapshot of the docs repos. To pick up later commits, run
`vellum update` and redeploy, or let the **Update content** workflow do it.
See [Updating content](./updating-content).
:::

## What works for which source

| Feature               | GitHub source | Local source |
| --------------------- | :-----------: | :----------: |
| Markdown render       |       ✓       |      ✓       |
| Sidebar discovery     |       ✓       |      ✓       |
| Search index          |       ✓       |      ✓       |
| OPS extensions        |       ✓       |      ✓       |
| Mermaid (client/Kroki)|       ✓       |      ✓       |
| Math (MathJax)        |       ✓       |      ✓       |
| xref resolution       |       ✓       |      ✓       |
| "Last updated" footer |       ✓       |      ✓¹      |
| Edit-on-GitHub button |       ✓       |      ✓²      |
| Incremental update    |       ✓       |      —       |

¹ Local sources read git commit timestamps automatically when inside a git
repository (disable with `site.lastUpdated: false`).
² Configure `editLinkPattern` (at top level in single-repo mode or on the repo
entry) to show edit links for local sources.

## Next steps

- Browse the [Configuration reference](./configuration) for every setting.
- Skim [Markdown features](./markdown) and [OPS extensions](./ops-extensions)
  to learn what your authors can write.
- See [Internationalisation](./i18n) before adding non-English content — the
  URL prefix shape is best decided up front.
