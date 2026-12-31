// Full-page locale chooser. Rendered when frontmatter.layout === "languages".
// Lists every configured locale grouped by continent, with a link back to whichever page the reader was
// on when they triggered the picker.
//
// Continent grouping uses `Intl.Locale.maximize().region` to get the
// likely-region for a language, then `countries-list` to map that region
// to a continent. Both are external sources — no hardcoded mapping in
// this codebase.
//
// The reader's current target page comes in via `?page=` (sanitised; must
// start with `/`, no `..`, no protocol prefix). Each card click swaps
// locale without changing page.

import { useEffect, useMemo, useState } from "react";
import {
  Badge,
  Body1,
  Caption1,
  Card,
  Input,
  Subtitle1,
  Title1,
  Title2,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import { Search24Regular } from "@fluentui/react-icons";
import { makeStyles } from "../css";
import { useVellum } from "../context";
import { prependSiteBase } from "../../shared/paths";
import { displayLocaleCode, type LocaleConfig } from "../../shared/types";
import { localeContinent } from "../../shared/continents";
import { sanitizeReturnPage } from "../../shared/url";
import type { MessageKey } from "../../shared/i18n";

const useStyles = makeStyles({
  root: {
    minHeight: "calc(100vh - 52px)",
    paddingBlock: tokens.spacingVerticalXXXL,
    paddingInline: tokens.spacingHorizontalXXXL,
    maxWidth: "1100px",
    marginInline: "auto",
    "@media (max-width: 720px)": {
      paddingInline: tokens.spacingHorizontalL,
      paddingBlock: tokens.spacingVerticalXL,
    },
  },
  header: {
    marginBottom: tokens.spacingVerticalXL,
  },
  title: {
    display: "block",
    marginBlock: 0,
    color: tokens.colorNeutralForeground1,
  },
  subtitle: {
    marginTop: tokens.spacingVerticalS,
    color: tokens.colorNeutralForeground2,
  },
  search: {
    marginTop: tokens.spacingVerticalL,
    maxWidth: "420px",
  },
  section: {
    marginTop: tokens.spacingVerticalXXL,
  },
  sectionFirst: {
    marginTop: tokens.spacingVerticalL,
  },
  sectionHeader: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.spacingHorizontalS,
    marginBottom: tokens.spacingVerticalM,
    paddingBottom: tokens.spacingVerticalS,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  sectionTitle: {
    color: tokens.colorNeutralForeground1,
  },
  sectionCount: {
    color: tokens.colorNeutralForeground3,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
    gap: tokens.spacingHorizontalM,
    // Equal-row heights: every card in a row stretches to the tallest
    // sibling so a card with a badge doesn't sit taller than the bare ones
    // next to it.
    gridAutoRows: "1fr",
  },
  // The clickable wrapper. We pair a block-level <a> with a FluentUI Card
  // so the anchor's bounding box exactly matches the card's visuals
  // (`display: block`, full width + height, takes its size from the grid
  // track). The Card supplies the FluentUI appearance / tokens; the
  // anchor handles navigation + right-click semantics.
  linkWrap: {
    display: "block",
    width: "100%",
    height: "100%",
    textDecoration: "none",
    color: "inherit",
    borderRadius: tokens.borderRadiusMedium,
    "&:focus-visible": {
      outline: `2px solid ${tokens.colorBrandStroke1}`,
      outlineOffset: "2px",
    },
  },
  // Card-level styling. The Card already supplies the appearance tokens;
  // we only need to wire up the colour-only interaction states (no
  // transform / shadow — the hitbox must stay aligned with the visuals).
  card: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    cursor: "pointer",
    boxShadow: "none",
    transition: "background-color 80ms ease",
    // Fluent Card draws its border on ::after.
    "&::after": {
      borderTopColor: tokens.colorNeutralStroke2,
      borderRightColor: tokens.colorNeutralStroke2,
      borderBottomColor: tokens.colorNeutralStroke2,
      borderLeftColor: tokens.colorNeutralStroke2,
    },
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
    "&:hover::after": {
      borderTopColor: tokens.colorNeutralStroke1Hover,
      borderRightColor: tokens.colorNeutralStroke1Hover,
      borderBottomColor: tokens.colorNeutralStroke1Hover,
      borderLeftColor: tokens.colorNeutralStroke1Hover,
    },
    "&:active": {
      backgroundColor: tokens.colorNeutralBackground1Pressed,
    },
  },
  // Current locale gets the grey "selected" fill used for the current page
  // in the nav, and is non-interactive — no pointer cursor, no hover shift.
  cardCurrent: {
    backgroundColor: tokens.colorNeutralBackground3,
    cursor: "default",
    "&::after": {
      borderTopColor: tokens.colorNeutralStroke1,
      borderRightColor: tokens.colorNeutralStroke1,
      borderBottomColor: tokens.colorNeutralStroke1,
      borderLeftColor: tokens.colorNeutralStroke1,
    },
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground3,
    },
  },
  cardLabel: {
    display: "block",
    color: "inherit",
  },
  cardCode: {
    display: "block",
    marginTop: tokens.spacingVerticalXXS,
    color: tokens.colorNeutralForeground3,
    fontFamily: tokens.fontFamilyMonospace,
  },
  badgeRow: {
    display: "flex",
    gap: tokens.spacingHorizontalXS,
    // Pushes the badge row to the bottom of the card via flex; combined
    // with the card's `height: 100%` this keeps badged and bare cards at
    // the same height in any row.
    marginTop: "auto",
    paddingTop: tokens.spacingVerticalS,
    flexWrap: "wrap",
  },
  // Reserves the same vertical space when a card has no badges, so the
  // header (label + code) sits at the same Y position on every card.
  // Height matches the badge row's content height (~24px badge plus the
  // paddingTop above).
  badgeRowPlaceholder: {
    marginTop: "auto",
    paddingTop: tokens.spacingVerticalS,
    minHeight: "24px",
  },
  empty: {
    color: tokens.colorNeutralForeground2,
    marginTop: tokens.spacingVerticalXXL,
  },
});

// Ordered list of continent buckets shown on the page. Keeping the order
// hardcoded (rather than alphabetical) lets us put densely-populated
// continents first so the reader sees relevant entries above the fold.
const CONTINENT_ORDER = ["AS", "EU", "AF", "NA", "SA", "OC", "AN", "OTHER"] as const;

type Bucket = (typeof CONTINENT_ORDER)[number];

export function LanguagesPage() {
  const styles = useStyles();
  const { data, navigate, navigations, t } = useVellum();
  const locales = data.config.site.locales;
  const defaultLocale = data.config.site.defaultLocale;

  // Read after mount, as the build rendered the page without a target:
  // reading the URL during the first render would differ from that HTML,
  // and hydration keeps the HTML's links. Read again when a navigation
  // (back and forward among them) lands here.
  const [target, setTarget] = useState("");
  useEffect(() => setTarget(readTargetFromUrl()), [navigations]);

  const [filter, setFilter] = useState("");

  // Bucket locales by continent. Each bucket is sorted by native label so
  // readers can scan alphabetically inside a section. Filter applies before
  // bucketing — empty buckets get pruned from the rendered output.
  const buckets = useMemo(() => {
    const lower = filter.trim().toLowerCase();
    const filtered = lower
      ? locales.filter(
          (l) =>
            l.label.toLowerCase().includes(lower) ||
            l.code.toLowerCase().includes(lower) ||
            (l.prefix && l.prefix.toLowerCase().includes(lower)) ||
            displayLocaleCode(l).toLowerCase().includes(lower),
        )
      : locales;

    const map = new Map<Bucket, LocaleConfig[]>();
    for (const l of filtered) {
      const continent = localeContinent(l.code) ?? "OTHER";
      const bucket = (CONTINENT_ORDER as readonly string[]).includes(continent)
        ? (continent as Bucket)
        : ("OTHER" as Bucket);
      const arr = map.get(bucket) ?? [];
      arr.push(l);
      map.set(bucket, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => a.label.localeCompare(b.label));
    }
    return map;
  }, [locales, filter]);

  function urlFor(locale: LocaleConfig): string {
    const prefix = locale.prefix ? `/${locale.prefix}` : "";
    const siteBase = data.config.site.base;
    // The page's query (the search page's ?q=) is kept as it is.
    const { path, query } = splitTarget(target);
    if (!path || path === "/") return prependSiteBase(prefix || "/", siteBase) + query;
    const rel = `${prefix}${path}`.replace(/\/+/g, "/").replace(/\/$/, "") || prefix || "/";
    return prependSiteBase(rel, siteBase) + query;
  }

  function onChoose(e: React.MouseEvent<HTMLAnchorElement>, locale: LocaleConfig) {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    try {
      // eslint-disable-next-line react-hooks/immutability
      document.cookie = `vellum-locale=${encodeURIComponent(locale.code)}; Path=/; Max-Age=${
        60 * 60 * 24 * 365
      }; SameSite=Lax`;
    } catch {
      // ignore
    }
    navigate(urlFor(locale));
  }

  const totalShown = Array.from(buckets.values()).reduce((sum, arr) => sum + arr.length, 0);

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <Title1 className={styles.title}>{t("ui.languages.title")}</Title1>
        <Body1 className={styles.subtitle}>{t("ui.languages.subtitle")}</Body1>
        <div className={styles.search}>
          <Input
            placeholder={t("ui.search.placeholder")}
            value={filter}
            onChange={(_, d) => setFilter(d.value)}
            contentBefore={<Search24Regular />}
            appearance="outline"
          />
        </div>
      </header>

      {totalShown === 0 ? (
        <Body1 className={styles.empty}>{t("ui.languages.empty")}</Body1>
      ) : (
        CONTINENT_ORDER.map((bucket, sectionIndex) => {
          const items = buckets.get(bucket);
          if (!items || !items.length) return null;
          const continentKey = `ui.languages.continent.${bucket}` as MessageKey;
          return (
            <section
              key={bucket}
              className={sectionIndex === 0 ? styles.sectionFirst : styles.section}
            >
              <header className={styles.sectionHeader}>
                <Title2 className={styles.sectionTitle}>{t(continentKey)}</Title2>
                <Caption1 className={styles.sectionCount}>({items.length})</Caption1>
              </header>
              <div className={styles.grid}>
                {items.map((l) => {
                  const isCurrent = l.code === data.route.localeCode;
                  const isSource = l.code === defaultLocale;
                  const href = urlFor(l);
                  const displayCode = displayLocaleCode(l);

                  const badges: Array<{
                    label: string;
                    appearance: "tint" | "outline";
                    color: "brand" | "informative" | "subtle";
                  }> = [];
                  if (isCurrent)
                    badges.push({
                      label: t("ui.languages.current"),
                      appearance: "tint",
                      color: "brand",
                    });
                  if (isSource)
                    badges.push({
                      label: t("ui.languages.source"),
                      appearance: "outline",
                      color: "informative",
                    });

                  return (
                    <a
                      key={l.code}
                      href={href}
                      onClick={(e) => !isCurrent && onChoose(e, l)}
                      className={styles.linkWrap}
                      aria-current={isCurrent ? "page" : undefined}
                      aria-disabled={isCurrent || undefined}
                    >
                      <Card
                        appearance={isCurrent ? "filled-alternative" : "outline"}
                        className={mergeClasses(styles.card, isCurrent && styles.cardCurrent)}
                      >
                        <Subtitle1 className={styles.cardLabel}>{l.label}</Subtitle1>
                        <Caption1 className={styles.cardCode}>{displayCode}</Caption1>
                        {badges.length > 0 ? (
                          <div className={styles.badgeRow}>
                            {badges.map((b) => (
                              <Badge key={b.label} appearance={b.appearance} color={b.color}>
                                {b.label}
                              </Badge>
                            ))}
                          </div>
                        ) : (
                          <div className={styles.badgeRowPlaceholder} aria-hidden="true" />
                        )}
                      </Card>
                    </a>
                  );
                })}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}

function readTargetFromUrl(): string {
  if (typeof window === "undefined") return "";
  const params = new URLSearchParams(window.location.search);
  return sanitizeReturnPage(params.get("page") ?? "", window.location.origin);
}

// A target page's path, and its query from the `?` on.
function splitTarget(target: string): { path: string; query: string } {
  const cut = target.indexOf("?");
  return cut < 0
    ? { path: target, query: "" }
    : { path: target.slice(0, cut), query: target.slice(cut) };
}
