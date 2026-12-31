// The `vellum` module a repo's React component imports (src/build/react.ts):
// `import { usePage } from "vellum"`.

import { useVellum } from "./context";
import { normalizeHex } from "./theme";

export interface PageInfo {
  lang: string;
  isDark: boolean;
  /** The site's accent colour, `#rrggbb`. */
  accent: string;
  path: string;
  title: string;
  description: string;
  frontmatter: Record<string, unknown>;
}

// The page the component is on, and its theme.
export function usePage(): PageInfo {
  const { data, theme } = useVellum();
  const { meta } = data.page;
  return {
    lang: data.route.localeCode,
    isDark: theme === "dark",
    // The site's accent colour, `#rrggbb`.
    accent: normalizeHex(data.config.site.themeColor),
    path: data.route.canonicalUrl,
    title: meta.title,
    description: meta.description ?? "",
    frontmatter: meta.frontmatter,
  };
}
