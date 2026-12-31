# AGENTS

- This is a Bun workspace (`packages/vellum` and `app`). Run `bun` commands at
  the repository root, never npm or pnpm. `bun run check` must pass before you
  finish.
- Engine code is in `packages/vellum/src/`: `build/` (static site build,
  dev/preview servers, init, sources, markdown pipeline, SSR, search index,
  redirects), `web/` (React client), `shared/` (types, i18n, paths, client
  search), `cli.ts`, `index.ts`, and `client-api.ts`.
- `app/` is SiiWay's own production docs portal consuming `@siiway/vellum` via
  `workspace:*`.
- Commit messages are ASCII, conventional style only. A user-facing change to
  `@siiway/vellum` adds a changeset (`bun run changeset`); never bump versions
  or publish by hand.

## Docs

- A change in behavior updates the handbook in `app/local-docs/vl-handbook/`
  and its `zh/` copy in the same change, and the two stay in sync.

## Build & Package

- The site output is static: Cloudflare serves `app/dist/site` as-is, with no
  Worker code. Nothing in the output may depend on the request; platform
  redirects go in `_redirects` (`packages/vellum/src/build/redirects.ts`).
- `@siiway/vellum` must work on both **Node 22+** and **Bun**. Run
  `bun run build:pkg` after changing package code to verify client, ESM/CJS
  interop bundles, CLI, and `.d.ts` output.
- Build source paths with `docsRootPrefix(repo.docsRoot)` and refs with
  `repoRef(repo)`, never `repo.docsRoot` or `repo.branch` directly.
- A repo's output depends only on that repo and the config: `vellum update`
  re-renders just the repos whose commit changed. Keep it that way.
- Output is deterministic (no timestamps, sorted lists), so an unchanged page
  is an unchanged file.
- Paths the client fetches (`/_vellum/...`) come from
  `packages/vellum/src/shared/paths.ts`.

## Config

- A new config field goes in `packages/vellum/src/shared/types.ts`, then
  `bun run gen:schema`. Descriptions and patterns go in `OVERRIDES` in
  `packages/vellum/scripts/gen-site-schema.ts`.

## UI text

- All UI text goes through `t()` with keys in
  `packages/vellum/src/shared/i18n.ts`, in both `en` and `zh`, including
  placeholders and `aria-label`s.
