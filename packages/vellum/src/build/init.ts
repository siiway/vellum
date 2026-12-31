// Scaffolds a minimal single-repo Vellum documentation project (`vellum init`).

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export interface InitOptions {
  rootDir: string;
  force?: boolean;
}

export interface InitResult {
  created: string[];
  skipped: string[];
}

export async function initProject(options: InitOptions): Promise<InitResult> {
  const rootDir = resolve(options.rootDir);
  const title = toTitle(basename(rootDir)) || "My Docs";

  const files: Record<string, string> = {
    "vellum.config.ts": `import { defineConfig } from "@siiway/vellum";

export default defineConfig({
  site: {
    title: ${JSON.stringify(title)},
    tagline: "Documentation powered by Vellum.",
  },
  nav: [{ text: "Guide", link: "/guide/getting-started" }],
  sidebar: [
    {
      text: "Guide",
      items: [{ text: "Getting Started", link: "/guide/getting-started" }],
    },
  ],
});
`,
    "docs/index.md": `---
layout: home
hero:
  name: ${JSON.stringify(title)}
  tagline: Fast, static documentation with FluentUI v9 and full VitePress & OPS Markdown support.
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
features:
  - title: Static & Fast
    details: Pre-rendered HTML with client-side SPA navigation and built-in offline search.
  - title: Rich Markdown
    details: Shiki syntax highlighting, MathJax, Mermaid diagrams, containers, tabs, and code groups.
  - title: Single or Multi-Repo
    details: Start with a single docs folder and scale to multi-repo portals whenever you need.
---
`,
    "docs/guide/getting-started.md": `# Getting Started

Welcome to **${title}**.

## Development

Start the local dev server with live reload:

\`\`\`bash
npx vellum dev
\`\`\`

## Production Build

Generate a static site into \`dist/site\`:

\`\`\`bash
npx vellum build
npx vellum preview
\`\`\`

::: tip Tip
Edit \`vellum.config.ts\` to customize your site title, navigation, sidebar, base path, and locales.
:::
`,
  };

  const created: string[] = [];
  const skipped: string[] = [];

  for (const [rel, content] of Object.entries(files)) {
    const full = join(rootDir, rel);
    if (!options.force && existsSync(full)) {
      skipped.push(rel);
      continue;
    }
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content, "utf8");
    created.push(rel);
  }

  return { created, skipped };
}

function toTitle(name: string): string {
  return name
    .replace(/^@[^/]+\//, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}
