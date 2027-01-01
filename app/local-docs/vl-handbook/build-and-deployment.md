---
title: Build & deployment
description: "How Vellum builds a static site from your docs repos and deploys it to Cloudflare."
---

# Build & deployment

Vellum is a static site generator: the build renders every page ahead of
time, and Cloudflare serves the result as
[Workers static assets](https://developers.cloudflare.com/workers/static-assets/),
with no code running per request.

## CLI & build commands

Using the `@siiway/vellum` CLI (runs on Node 22+ and Bun):

| Command                         | What it does                                                                        |
| ------------------------------- | ----------------------------------------------------------------------------------- |
| `vellum init [dir] [--force]`   | Scaffold `vellum.config.ts` and starter docs.                                       |
| `vellum dev [root]`             | Start local dev server with on-demand SSR and live reload (`:5173`).                |
| `vellum build [root]`           | Clone/update GitHub repos (if any) and render every page into `dist/site`.          |
| `vellum build --no-fetch`       | Build from existing clones in `.sources/` without fetching.                         |
| `vellum preview [root]`         | Serve `dist/site` locally with clean URLs, `site.base`, and localized `404.html`.   |
| `vellum update [root]`          | Re-render only the GitHub repos that changed. See [Updating content](./updating-content). |

Useful flags: `-c, --config <path>`, `-o, --out <dir>`, `--base <path>`,
`--no-fetch`, `-p, --port <port>`, and `--host [host]`.

When working inside this monorepo, run workspace scripts at the repository
root: `bun run build:pkg` builds `@siiway/vellum` (pre-built client shell,
Node/Bun bundles, CLI, types, and schema), `bun run build` also builds the
bundled portal in `app/dist/site`, and `bun run --cwd app deploy` runs
`wrangler deploy`.

### What it writes

```
dist/site/
  index.html                       / — picks a locale, then redirects
  404.html, {prefix}/404.html      the 404 page, per locale
  {prefix}/index.html              the landing page (homepage repo)
  {prefix}/{repo}/…/index.html     one per page
  {prefix}.md, {prefix}/{repo}/….md   each page's Markdown, see below
  {prefix}/search/, languages/     search and language pages
  _vellum/pages/{page}.json        each page's data, see below
  _vellum/hydrate/{page}.json      the same without what its HTML shows
  _vellum/404/{locale}.json        the 404 page's, likewise
  _vellum/search/{locale}/{repo}.json   search indexes
  _vellum/vue/{repo}/{Name}.vue    Vue components the pages mount
  _vellum/react/{repo}/            React components the pages render, their
                                   shared chunks and their stylesheets
  _vellum/media/{repo}/            relative images (and non-root `public/`
                                   images) copied from docs repos; SVGs are
                                   sanitized
  _redirects, _headers             applied by Cloudflare / Netlify (written
                                   when `host` is `"cloudflare"` or `"netlify"`)
  robots.txt, sitemap.xml
  .well-known/                     files for AI agents, see below
  assets/                          the client bundle, custom CSS, and the
                                   engine of the React components
```

In single-repo (`mountAtRoot`) mode, files under `{docsRoot}/public/` are
copied directly to the root of `dist/site/` (skipping Vellum's own `_vellum`,
`assets`, `_redirects`, and `_headers` paths). Relative images referenced from
Markdown or frontmatter (`./diagram.png`, `../img/shot.svg`) are copied into
`_vellum/media/{repo}/` automatically, with `.svg` files sanitized against
active scripts.

Each page's HTML is complete: pre-rendered markup, styles and SEO head, readable
without JavaScript. Its content is in the HTML only. The client hydrates the page
from its JSON under `_vellum/hydrate/`, which the page's head preloads: the
site config, sidebar and page metadata, and only the blocks that need
JavaScript (code blocks, tabs, pivots, components), without the code and
diagrams the HTML already shows. The rest it takes as the HTML has it. When the page is from another build than that JSON
(the browser kept it from before a deploy), the JSON doesn't load, or the page
lacks something the JSON leaves out, the client renders the page's full JSON
instead. Following a link inside the site fetches the next page's full JSON
from `_vellum/pages/`.

Pages are rendered in the light theme. A script in each page's head switches
to dark before the first paint when the reader picked dark, or their system
is dark.

The build is deterministic: rebuilding unchanged sources gives the same
files, apart from diagrams Kroki draws differently each time. `wrangler
deploy` uploads only files whose content changed.

### External services

| Service | Used for                                      | Configurable                                          |
| ------- | --------------------------------------------- | ----------------------------------------------------- |
| GitHub  | Cloning docs repos                            | `VELLUM_GITHUB_TOKEN` (private repos)                 |
| Kroki   | Opt-in Mermaid diagrams (both light + dark)   | `diagrams.kroki` config or `VELLUM_KROKI_URL` env var |

Both are only used by the build. Kroki is off by default (cached under
`.cache/kroki/` when enabled); when disabled or unreachable, diagrams render
client-side with Mermaid in the reader's browser.

## Caching

`_headers` makes the hashed bundles under `/assets/` immutable for a year.
Everything else is served with Cloudflare's default for static assets: the
browser revalidates and gets a `304` while the file is unchanged. A deploy
is visible at once; there is no cache to purge.

## AI agents

The site tells AI agents what it holds and how they may use it, with static
files only:

- Every docs page is also published as Markdown, at its URL plus `.md`:
  `/en-US/glint/guide` at `/en-US/glint/guide.md`, the landing page
  `/en-US` at `/en-US.md`. The page's head links it
  (`<link rel="alternate" type="text/markdown">`), and keeps linking the
  page on screen as the reader follows links in the site. The Markdown
  names its page as canonical (a `Link: rel="canonical"` header), so search
  engines index the page once. The redirects that send one page to another
  send its Markdown along.
- `robots.txt` states a [Content Signal](https://contentsignals.org), how AI
  may use the content, from
  [`site.contentSignal`](./configuration#siteconfig).
- `/.well-known/agent-skills/index.json` lists one
  [agent skill](https://agentskills.io), `{host}/SKILL.md`: which docs the
  site holds, in which languages, and how to find and read a page. `{host}`
  is the site's host with hyphens for dots, e.g. `docs-example-com`.
- `/.well-known/ard.json` is an
  [ARD](https://agenticresourcediscovery.org) catalog listing the same skill.
  It's also at `/.well-known/ai-catalog.json`, the path of ARD's predecessor,
  which older readers and agent-readiness checkers look for.
- `/` answers with `Link` headers pointing to the skills index and the
  catalog.
- Every page offers a `search_docs`
  [WebMCP](https://webmachinelearning.github.io/webmcp/) tool to agents
  working in the reader's browser. It runs the site search, and is skipped in
  browsers without WebMCP.

The `.well-known` files and the `Link` headers need `site.url`, like the
sitemap. All of it comes from the config, so `vellum update` leaves it as
it is.

A page's Markdown is its source file as written, with one change: links are
resolved the way the HTML page resolves them. A link to another page points
at that page's Markdown (`./setup.md` → `/en-US/glint/guide/setup.md`), and
a link to another file at the URL the page links. The file isn't published
where its source sat (`guide/index.md` becomes `guide.md`), so relative
links wouldn't land. That goes for `<a href>` in a paragraph too. Images
keep their paths, as on the page. Code, HTML blocks, frontmatter links,
includes and OPS `xref:` links stay as written.

Agent-readiness checkers also look for markdown served on
`Accept: text/markdown`, API and OAuth metadata, and MCP servers. Those need
code running per request, or an API the site doesn't have, so a Vellum site
has none of them. Its Markdown is at the `.md` URLs instead.

## Deploying

From the repository root (or `bun run deploy` inside `app/`):

```bash
bun run build && bun run --cwd app deploy
```

That builds and deploys from your machine, as you: the build runs the docs
repos' React components with your access, wrangler's login included (see
[Safety](./react-in-markdown#safety)). Leave repos whose authors you don't
trust with that to the workflows below.

To deploy somewhere other than production, use the `preview` environment in
`app/wrangler.jsonc` (`workers.dev`, no custom domain):

```bash
bun run build && bunx --cwd app wrangler deploy --env preview
```

### GitHub Actions

Two workflows deploy production:

| Workflow           | Runs on                                    | Does                                                        |
| ------------------ | ------------------------------------------ | ----------------------------------------------------------- |
| **Deploy**         | Push to `main`, or a manual run (redeploy) | Checks, full build, deploy.                                 |
| **Update content** | Hourly, `repository_dispatch`, manual run  | Re-renders the docs repos that changed; deploys if any did. |

Each runs in two jobs. The build renders the docs repos' React components,
so it runs their code (see [Safety](./react-in-markdown#safety)): its job
gets no Cloudflare token, and its checkout keeps no GitHub token. A second
job deploys: it installs Vellum afresh, takes the build's output as files,
refusing symbolic links, and uploads it with wrangler, running none of the
build's code.

`CLOUDFLARE_API_TOKEN` (Workers Scripts:Edit, plus Workers Routes:Edit and
Zone:Read for custom domains) is a secret of the `production` Environment,
which only the deploy jobs use. Private docs repos also need
`VELLUM_GITHUB_TOKEN`, as a repository secret: the build jobs have no
Environment. Update content skips itself while a Deploy is running or
queued, so the two never overlap. See [Updating content](./updating-content)
for how it works.
