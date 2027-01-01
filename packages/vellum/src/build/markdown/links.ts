// Context passed into the markdown pipeline for rewriting internal links,
// locale-prefixed paths, and cross-repo `@slug/page` xrefs.

export interface LinkContext {
  // Canonical URL of the current page, e.g. "/prism/getting-started".
  currentUrl: string;
  // Base URL prefix for this repo, e.g. "/en-US/prism" or "/zh-CN/prism".
  repoUrlBase: string;
  // Active locale URL prefix, e.g. "zh-CN"; empty string for a root locale.
  localePrefix: string;
  // Locale code (e.g. "zh") — may differ from localePrefix (e.g. "zh-CN").
  // Authors in source files use the code in docs-root-relative links
  // (`/zh/getting-started`); we need both to strip either form.
  localeCode?: string;
  // Source directory the page was read from, relative to docsRoot (e.g.
  // "zh", or "en" for a repo whose default locale has its own directory).
  localeSrcDir?: string;
  // The other locales with a source directory of their own, and the repo's
  // URL base in each. An absolute link into one (`/zh/guide` on an English
  // page) leads to that locale's page.
  otherLocales?: Array<{ srcDir: string; repoUrlBase: string }>;
  // True when the current page renders an index file (its URL is a directory
  // in URL space — e.g. "/vl-handbook" maps to vl-handbook/index.md).
  // Relative links from an index resolve INSIDE that directory.
  pageIsIndex: boolean;
  // Optional site base path (e.g. "/my-repo/") prepended to emitted internal URLs.
  siteBase?: string;
  // Resolve a cross-repo xref `@otherRepo/page` to a site URL, or null if unknown.
  resolveXref: (slug: string, rest: string) => string | null;
}
