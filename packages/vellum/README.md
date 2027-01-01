# @siiway/vellum

Static documentation generator with FluentUI v9, full VitePress and Microsoft
OPS Markdown support, built-in offline search, and single-repo or multi-repo
builds. Runs on **Node 22+** and **Bun**.

## Quick start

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

Zero-config works too: drop Markdown files into `docs/` (or your project root)
and run `npx vellum dev` or `npx vellum build`.

## CLI commands

| Command                       | What it does                                                |
| ----------------------------- | ----------------------------------------------------------- |
| `vellum init [dir] [--force]` | Scaffold `vellum.config.ts` and starter docs                |
| `vellum dev [root]`           | Local dev server with file watching and live reload         |
| `vellum build [root]`         | Pre-render static site to `dist/site`                       |
| `vellum preview [root]`       | Serve the built static site locally (clean URLs, base, 404) |
| `vellum update [root]`        | Incrementally re-render changed GitHub repos                |

Common options:

- `-c, --config <path>` — Path to `vellum.config.{ts,mts,mjs,js,json}`
- `-o, --out <dir>` — Output directory (default: `dist/site`)
- `--base <path>` — Override `site.base` subpath (e.g. `/my-repo/`)
- `--no-fetch` — Skip fetching GitHub repos (reuse `.sources/`)
- `-p, --port <port>` — Server port (`5173` for `dev`, `4173` for `preview`)
- `--host [host]` — Bind host (default: `127.0.0.1`; bare `--host` binds `0.0.0.0`)

## Configuration

### Single-repo site

```ts
import { defineConfig } from "@siiway/vellum";

export default defineConfig({
  site: {
    title: "My Project",
    tagline: "Fast, static documentation.",
    base: "/my-project/", // optional subpath (e.g. GitHub Pages)
    url: "https://example.com", // enables sitemap.xml & agent files
  },
  nav: [{ text: "Guide", link: "/guide/getting-started" }],
  sidebar: [
    {
      text: "Guide",
      items: [{ text: "Getting Started", link: "/guide/getting-started" }],
    },
  ],
});
```

### Multi-repo portal

Add a `repos` array to combine multiple GitHub repositories and local docs
into one static portal (set `host: "cloudflare"` or `"netlify"` to emit
`_redirects` and `_headers`, or keep `"static"` for GitHub Pages / S3 /
Vercel). JSON configs can reference
`"$schema": "./node_modules/@siiway/vellum/dist/site-schema.json"`.

## Custom React components

Register components in `docs/vellum.json` (`{ "components": { "Demo": "components/Demo.tsx" } }`)
and use `<Demo />` in Markdown. Components can read page metadata and theme via:

```tsx
import { usePage } from "@siiway/vellum/client";
```

## Programmatic API

```ts
import { buildSite, startDevServer, startPreviewServer } from "@siiway/vellum";

await buildSite({ fetch: true, rootDir: process.cwd() });
```

## Requirements

- **Node 22+** or **Bun 1.1+**
- **git** (optional, for GitHub-sourced repos and git `lastUpdated` timestamps)

## License

Apache License 2.0. See [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md).
