// The `_redirects` file. Static hosting can't redirect from code, so the URL
// forms the site answers with a redirect are spelled out here. Cloudflare /
// Netlify apply the first rule that matches.
//
// A docs page's Markdown is at its URL plus `.md`, so a rule that sends one
// page to another sends that page's Markdown along too (`page`). A splat rule
// already covers it: `/en/*` takes `/en/glint.md` to `/en-US/glint.md`.

import type { VellumConfig } from "../shared/types";
import { landingPath, prependSiteBase, repoUrlPrefix } from "../shared/paths";
import { localeBase, markdownUrl } from "./routes";

export function buildRedirects(site: VellumConfig): string {
  const siteBase = site.site.base;
  const p = (path: string) => prependSiteBase(path, siteBase);
  const md = (path: string) => markdownUrl(prependSiteBase(path, siteBase), siteBase);
  const lines: string[] = [];
  const add = (from: string, to: string, status: 301 | 302) =>
    lines.push(`${p(from)} ${p(to)} ${status}`);
  // A path with and without a trailing slash; rules match the path exactly.
  const exact = (from: string, to: string, status: 301 | 302) => {
    add(from, to, status);
    add(`${from}/`, to, status);
  };
  // From one page to another, and from its Markdown to the other's.
  const page = (from: string, to: string, status: 301 | 302) => {
    if (from === "/") add(from, to, status);
    else exact(from, to, status);
    lines.push(`${md(from)} ${md(to)} ${status}`);
  };
  const { locales, homepageRepo } = site.site;
  const slugs = new Set(site.repos.filter((r) => !r.mountAtRoot).map((r) => r.slug));

  // A locale's short code leads to its canonical prefix: /en/... → /en-US/...
  for (const l of locales) {
    if (!l.prefix || l.code === l.prefix || slugs.has(l.code)) continue;
    if (locales.some((other) => other.prefix === l.code)) continue;
    add(`/${l.code}`, `/${l.prefix}`, 301);
    lines.push(`${md(`/${l.code}`)} ${md(`/${l.prefix}`)} 301`);
    add(`/${l.code}/*`, `/${l.prefix}/:splat`, 301);
  }

  // The landing page has one URL: /{prefix}, not /{prefix}/{homepageRepo}.
  // When the homepage repo has a `landingPage`, /{prefix} has no page and
  // redirects there.
  const homeRepo = site.repos.find((r) => r.slug === homepageRepo);
  const homeLanding = landingPath(homeRepo);
  for (const l of locales) {
    const base = localeBase(l);
    if (homeLanding) {
      const target =
        `${base}${homeRepo ? repoUrlPrefix(homeRepo) : `/${homepageRepo}`}/${homeLanding}`.replace(
          /\/+/g,
          "/",
        );
      page(base || "/", target, 302);
      if (!homeRepo?.mountAtRoot) {
        page(`${base}/${homepageRepo}`, target, 302);
        page(`${base}/${homepageRepo}/index`, target, 302);
      }
    } else if (!homeRepo?.mountAtRoot) {
      page(`${base}/${homepageRepo}`, base || "/", 301);
      page(`${base}/${homepageRepo}/index`, base || "/", 301);
    }
  }

  // A repo without a home page of its own sends its root to its landing page.
  for (const repo of site.repos) {
    const landing = landingPath(repo);
    if (!landing || repo.slug === homepageRepo || repo.mountAtRoot) continue;
    for (const l of locales) {
      const base = localeBase(l);
      page(`${base}/${repo.slug}`, `${base}/${repo.slug}/${landing}`, 302);
    }
  }

  // URLs without a locale go to the default one.
  const fallback = locales.find((l) => l.code === site.site.defaultLocale) ?? locales[0];
  if (fallback?.prefix) {
    for (const repo of site.repos) {
      if (repo.mountAtRoot) continue;
      // Straight to the page, not through a second redirect.
      const landing = landingPath(repo);
      const root =
        repo.slug === homepageRepo && !landing
          ? ""
          : `/${repo.slug}${landing ? `/${landing}` : ""}`;
      page(`/${repo.slug}`, `/${fallback.prefix}${root}`, 302);
      add(`/${repo.slug}/*`, `/${fallback.prefix}/${repo.slug}/:splat`, 302);
    }
    exact("/search", `/${fallback.prefix}/search`, 302);
    exact("/languages", `/${fallback.prefix}/languages`, 302);
  }

  // `/` plus `.md` is `/.md`. A locale at `/` has its Markdown at
  // `/index.md`; without one, `/` picks a locale, and its Markdown is the
  // default locale's.
  if (locales.some((l) => !l.prefix)) add("/.md", "/index.md", 301);
  else if (fallback) {
    lines.push(`${p("/.md")} ${md(`/${fallback.prefix}`)} 302`);
    lines.push(`${p("/index.md")} ${md(`/${fallback.prefix}`)} 302`);
  }

  return `${lines.join("\n")}\n`;
}
