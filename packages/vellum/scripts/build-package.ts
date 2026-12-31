// Builds the publishable `@siiway/vellum` package into `dist/`:
//   1. Pre-built browser client shell (`dist/client/` via Vite, base: "./")
//   2. Node 22+ & Bun ESM bundles (`dist/index.js`, `dist/cli.js`, `dist/client-api.js`)
//      with a CommonJS interop shim for CJS dependencies (FluentUI, Griffel,
//      React, markdown-it plugins, etc.) so named imports and shared Griffel/React
//      instances work identically under Node 22+ and Bun.
//   3. TypeScript declarations (`dist/types/`) via `tsc -p tsconfig.build.json`.
//   4. JSON Schema (`dist/site-schema.json`) + `LICENSE` and `NOTICE.md` copies.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { build, type Plugin } from "esbuild";

const PKG_DIR = resolve(import.meta.dirname, "..");
const REPO_ROOT = resolve(PKG_DIR, "../..");
const DIST_DIR = join(PKG_DIR, "dist");

const pkgRequire = createRequire(join(PKG_DIR, "package.json"));

// Browser-only dependencies only imported inside client effects (already
// bundled into `dist/client/` by Vite) — never resolved on Node SSR.
const BROWSER_ONLY = new Set(["mermaid", "vue", "vue3-sfc-loader", "virtual:vellum-engine"]);

// Pure-ESM externals kept as native ESM `import` statements.
const PURE_ESM = new Set([
  "shiki",
  "@shikijs/transformers",
  "markdown-it-emoji",
  "markdown-it/lib/common/utils.mjs",
  "html-dom-parser",
  "html-dom-parser/lib/server/html-to-dom",
  "esbuild",
  "@babel/parser",
]);

// CommonJS dependencies whose named exports cannot be statically analyzed by
// Node's CJS-module-lexer (notably `@fluentui/react-components` and
// `@fluentui/react-icons`), plus React/Griffel so SSR and `importReactComponents`
// share the exact same CommonJS module instances under Node 22+ and Bun.
const CJS_PREFIXES = [
  "react",
  "react-dom",
  "@fluentui/",
  "@griffel/",
  "markdown-it",
  "markdown-it-",
  "gray-matter",
  "html-react-parser",
  "countries-list",
];

const JS_RESERVED = new Set([
  "default",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "let",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
  "await",
]);

function isCjsInteropSpec(spec: string): boolean {
  if (spec.startsWith("node:") || PURE_ESM.has(spec) || BROWSER_ONLY.has(spec)) return false;
  return CJS_PREFIXES.some((prefix) =>
    prefix.endsWith("/") || prefix.endsWith("-")
      ? spec.startsWith(prefix)
      : spec === prefix || spec.startsWith(`${prefix}/`),
  );
}

function cjsInteropPlugin(): Plugin {
  const NS = "vellum-cjs-interop";
  return {
    name: "vellum-cjs-interop",
    setup(b) {
      b.onResolve({ filter: /^[^./]/ }, (args) => {
        if (args.kind === "entry-point" || isAbsolute(args.path)) return undefined;
        if (BROWSER_ONLY.has(args.path)) return { path: args.path, external: true };
        if (args.path.startsWith("node:") || PURE_ESM.has(args.path)) {
          return { path: args.path, external: true };
        }
        if (isCjsInteropSpec(args.path)) {
          return { path: args.path, namespace: NS, sideEffects: false };
        }
        return { path: args.path, external: true };
      });
      b.onLoad({ filter: /.*/, namespace: NS }, (args) => {
        const loaded = pkgRequire(args.path) as unknown;
        const names =
          loaded && (typeof loaded === "object" || typeof loaded === "function")
            ? Object.keys(loaded)
                .filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && !JS_RESERVED.has(k))
                .sort()
            : [];
        const lines = [
          `const __m = /* @__PURE__ */ __vellumRequire(${JSON.stringify(args.path)});`,
          `export default /* @__PURE__ */ (() => (__m && __m.__esModule && "default" in __m ? __m.default : __m))();`,
        ];
        for (const name of names) {
          lines.push(
            `export const ${name} = /* @__PURE__ */ (() => __m[${JSON.stringify(name)}])();`,
          );
        }
        return { contents: `${lines.join("\n")}\n`, loader: "js" };
      });
    },
  };
}

function run(cmd: string[], cwd = PKG_DIR): void {
  const res = spawnSync(cmd[0]!, cmd.slice(1), { cwd, stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

// 1. Pre-built browser client shell (`dist/client/`).
console.log("[vellum] building client shell...");
run(["bun", "run", "build:client"]);

// 2. Main library bundle (`dist/index.js`) with Node 22+ & Bun CJS interop.
console.log("[vellum] bundling Node/Bun library (dist/index.js)...");
await build({
  entryPoints: [join(PKG_DIR, "src", "index.ts")],
  outfile: join(DIST_DIR, "index.js"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  jsx: "automatic",
  banner: {
    js: 'import { createRequire as __vellumCreateRequire } from "node:module"; const __vellumRequire = __vellumCreateRequire(import.meta.url);',
  },
  plugins: [cjsInteropPlugin()],
});

// 3. CLI entry (`dist/cli.js`) delegating to `./index.js`.
console.log("[vellum] bundling CLI (dist/cli.js)...");
await build({
  entryPoints: [join(PKG_DIR, "src", "cli.ts")],
  outfile: join(DIST_DIR, "cli.js"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  banner: {
    js: "#!/usr/bin/env node",
  },
  plugins: [
    {
      name: "external-index",
      setup(b) {
        b.onResolve({ filter: /^\.\/index(?:\.js)?$/ }, () => ({
          path: "./index.js",
          external: true,
        }));
      },
    },
  ],
});
for (const binFile of [join(DIST_DIR, "cli.js"), join(PKG_DIR, "bin", "vellum.js")]) {
  try {
    if (existsSync(binFile)) chmodSync(binFile, 0o755);
  } catch {
    // chmod is a no-op on Windows.
  }
}

// 4. Browser helper (`dist/client-api.js`).
console.log("[vellum] bundling client helper (dist/client-api.js)...");
await build({
  entryPoints: [join(PKG_DIR, "src", "client-api.ts")],
  outfile: join(DIST_DIR, "client-api.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  packages: "external",
});

// 5. TypeScript declaration files (`dist/types/`), rewritten with explicit
//    `.js` extensions on relative specifiers so ESM consumers using
//    `moduleResolution: "NodeNext"` / `"Node16"` get full types without TS2834.
console.log("[vellum] emitting declaration files (dist/types/)...");
const TYPES_DIR = join(DIST_DIR, "types");
rmSync(TYPES_DIR, { recursive: true, force: true });
run(["bunx", "tsc", "-p", "tsconfig.build.json"]);
rewriteDtsExtensions(TYPES_DIR);

function rewriteDtsExtensions(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteDtsExtensions(full);
      continue;
    }
    if (!entry.name.endsWith(".d.ts")) continue;
    const src = readFileSync(full, "utf8");
    const fileDir = dirname(full);
    const fixSpec = (spec: string): string => {
      if (!spec.startsWith(".") || /\.(?:[cm]?js|json)$/i.test(spec)) return spec;
      if (existsSync(resolve(fileDir, `${spec}.d.ts`))) return `${spec}.js`;
      if (existsSync(resolve(fileDir, spec, "index.d.ts"))) return `${spec}/index.js`;
      return `${spec}.js`;
    };
    const next = src
      .replace(/(from\s+["'])(\.[^"']+)(["'])/g, (_m, pre: string, spec: string, post: string) => {
        return `${pre}${fixSpec(spec)}${post}`;
      })
      .replace(
        /(import\s*\(\s*["'])(\.[^"']+)(["']\s*\))/g,
        (_m, pre: string, spec: string, post: string) => {
          return `${pre}${fixSpec(spec)}${post}`;
        },
      );
    if (next !== src) writeFileSync(full, next, "utf8");
  }
}

// 6. Copy JSON Schema, LICENSE, and NOTICE.md for packaging.
copyFileSync(
  join(PKG_DIR, "src", "shared", "site-schema.json"),
  join(DIST_DIR, "site-schema.json"),
);
for (const file of ["LICENSE", "NOTICE.md"]) {
  const src = join(REPO_ROOT, file);
  if (existsSync(src)) copyFileSync(src, join(PKG_DIR, file));
}

console.log("[vellum] package build complete.");
