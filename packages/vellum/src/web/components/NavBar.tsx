import {
  Button,
  Image,
  Link,
  Menu,
  MenuDivider,
  MenuItem,
  MenuItemLink,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Text,
  Tooltip,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import { makeStyles } from "../css";
import {
  Search16Regular,
  Search20Regular,
  Globe20Regular,
  Desktop16Regular,
  WeatherSunny16Regular,
  WeatherMoon16Regular,
  WeatherSunny20Regular,
  WeatherMoon20Regular,
  ChevronDown12Regular,
  Navigation20Regular,
} from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { useVellum, type ThemeMode } from "../context";
import {
  canonicalHref,
  localizeConfigHref,
  prependSiteBase,
  repoUrlPrefix,
} from "../../shared/paths";
import { isSafeHref } from "../../shared/url";
import { localeSourcePrefix, type NavItem } from "../../shared/types";
import { getSocialIconSvg, defaultSocialLabel } from "./SocialIcons";
import { Segmented } from "./Segmented";

// Shell header in the Prism style: a solid strip of the page canvas with a
// hairline under it, compact 32px controls, and grey (not brand) selection.
export const HEADER_HEIGHT = 52;

const useStyles = makeStyles({
  root: {
    position: "sticky",
    top: 0,
    zIndex: 100,
    background: "var(--vellum-canvas)",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    display: "flex",
    alignItems: "center",
    gap: "8px",
    paddingInline: "16px 12px",
    height: `${HEADER_HEIGHT}px`,
    boxSizing: "border-box",
    "@media (max-width: 720px)": {
      gap: "4px",
      paddingInline: "8px",
    },
  },
  brandGroup: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    minWidth: 0,
    flexShrink: 1,
  },
  brand: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    minWidth: 0,
    color: tokens.colorNeutralForeground1,
    textDecoration: "none",
    "&:hover": { color: tokens.colorNeutralForeground1, textDecoration: "none" },
  },
  brandText: {
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // Repo crumb: muted, like a path segment after the site name.
  brandRepo: {
    gap: "8px",
    color: tokens.colorNeutralForeground3,
    "&:hover": { color: tokens.colorNeutralForeground1, textDecoration: "none" },
    "@media (max-width: 540px)": { display: "none" },
  },
  brandRepoText: {
    fontSize: tokens.fontSizeBase300,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  brandSep: {
    color: tokens.colorNeutralStroke1,
    fontSize: tokens.fontSizeBase400,
    userSelect: "none",
    "@media (max-width: 540px)": { display: "none" },
  },
  // Hamburger button wrapper: opens the mobile Drawer sidebar. Only shown
  // on narrow viewports; the desktop sticky sidebar handles the same role
  // at >=960px. Wrapped in a span because FluentUI's Button enforces its
  // own `display: inline-flex` at the same specificity our className uses,
  // so a direct `display: none` on the Button doesn't stick.
  menuBtn: {
    display: "none",
    "@media (max-width: 960px)": { display: "inline-flex" },
  },
  // On layouts without a sidebar, only show the menu button below 720px where
  // the horizontal navLinks row hides.
  menuBtnNavOnly: {
    display: "none",
    "@media (max-width: 720px)": { display: "inline-flex" },
  },
  logo: {
    width: "24px",
    height: "24px",
    display: "block",
    flexShrink: 0,
    borderRadius: "7px",
  },
  logoSmall: {
    width: "20px",
    height: "20px",
    display: "block",
    flexShrink: 0,
    borderRadius: "6px",
  },
  spacer: { flex: 1 },
  navLinks: {
    display: "flex",
    alignItems: "center",
    gap: "1px",
    marginLeft: "12px",
    "@media (max-width: 720px)": { display: "none" },
  },
  navLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    minHeight: "32px",
    paddingInline: "10px",
    borderRadius: tokens.borderRadiusMedium,
    color: tokens.colorNeutralForeground2,
    textDecoration: "none",
    fontSize: "13px",
    fontWeight: tokens.fontWeightMedium,
    whiteSpace: "nowrap",
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground3,
      color: tokens.colorNeutralForeground1,
      textDecoration: "none",
    },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px",
    },
  },
  // && beats FluentUI Link's own colour rules.
  navLinkActive: {
    "&&": {
      backgroundColor: tokens.colorNeutralBackground3,
      color: tokens.colorNeutralForeground1,
    },
  },
  navMenuTrigger: {
    background: "transparent",
    border: "none",
    cursor: "pointer",
    fontFamily: "inherit",
  },
  navChevron: {
    color: tokens.colorNeutralForeground3,
  },
  actions: { display: "flex", alignItems: "center", gap: "2px" },
  // Social-link row. Sits between the locale picker and the theme switch in
  // the actions strip. Hidden when no links are configured.
  socials: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    "@media (max-width: 540px)": { display: "none" },
  },
  socialIcon: {
    display: "inline-flex",
    width: "18px",
    height: "18px",
    "& svg": { width: "100%", height: "100%", display: "block" },
  },
  // Looks like a field, acts as a button: opens the search dialog.
  searchBtn: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    width: "240px",
    height: "32px",
    marginRight: "6px",
    padding: "0 8px 0 10px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    background: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground3,
    fontFamily: "inherit",
    fontSize: "13px",
    cursor: "pointer",
    "& > svg": { flexShrink: 0 },
    ":hover": {
      borderTopColor: tokens.colorNeutralStroke1,
      borderRightColor: tokens.colorNeutralStroke1,
      borderBottomColor: tokens.colorNeutralStroke1,
      borderLeftColor: tokens.colorNeutralStroke1,
      color: tokens.colorNeutralForeground2,
    },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "1px",
    },
    "@media (max-width: 900px)": { width: "180px" },
    // Below 540px the field duplicates the weight of the icon actions; the
    // icon-only `searchIconBtn` takes over.
    "@media (max-width: 540px)": { display: "none" },
  },
  searchIconBtn: {
    display: "none",
    "@media (max-width: 540px)": { display: "inline-flex" },
  },
  searchLabel: { flex: 1, textAlign: "left" },
  kbd: {
    padding: "0 5px",
    borderRadius: tokens.borderRadiusSmall,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    fontSize: "11px",
    lineHeight: "18px",
    fontFamily: "inherit",
    "@media (max-width: 900px)": { display: "none" },
  },
  // Appearance panel. PopoverSurface ships its own drop-shadow filter and a
  // transparent border; replace both so there is one soft shadow and a
  // hairline edge, like Prism's account panel.
  prefPanel: {
    padding: "4px",
    minWidth: "220px",
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    filter: "none",
    boxShadow: tokens.shadow8,
    background: tokens.colorNeutralBackground1,
    fontSize: "13px",
  },
  prefRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    minHeight: "36px",
    padding: "0 4px 0 8px",
    color: tokens.colorNeutralForeground2,
  },
});

export interface NavBarProps {
  onOpenSearch: () => void;
  // When set, NavBar renders a hamburger button that calls this — used to
  // open the mobile Drawer on narrow viewports.
  onOpenSidebar?: () => void;
  // "sidebar" shows the hamburger below 960px; "nav" shows it only below 720px
  // (for layouts with top nav links but no sidebar).
  mobileMenuMode?: "sidebar" | "nav";
}

export function NavBar({ onOpenSearch, onOpenSidebar, mobileMenuMode = "sidebar" }: NavBarProps) {
  const styles = useStyles();
  const { data, t } = useVellum();
  const { site } = data.config;
  // SSR renders "Ctrl K"; the platform is only known in the browser.
  const [isMac, setIsMac] = useState(false);
  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform));
  }, []);

  // Every internal link here is canonical and in the reader's locale, so a
  // click loads the page in place (no redirect, no reload) and a zh reader
  // stays in zh. `repoNav` is already localized by the build; fallback
  // `config.nav` items are localized into the active locale + `site.base`.
  const local = (href: string) => canonicalHref(href, data.config, data.route.localeCode);
  const localNav = (href: string) =>
    data.repoNav
      ? canonicalHref(href, data.config, data.route.localeCode)
      : localizeConfigHref(href, data.config, data.route.localeCode);
  const localItem = (item: NavItem): NavItem => ({
    ...item,
    link: item.link && localNav(item.link),
    items: item.items?.map(localItem),
  });
  // Built with the reader's prefix: an unprefixed link belongs to a locale
  // without one, when the site has such a locale.
  const localePrefix =
    data.config.site.locales.find((l) => l.code === data.route.localeCode)?.prefix ?? "";
  const prefix = localePrefix ? `/${localePrefix}` : "";
  const homepageHref = local(prependSiteBase(prefix || "/", site.base));
  const repo = data.route.repo;
  const repoHref = repo
    ? local(prependSiteBase(`${prefix}${repoUrlPrefix(repo)}` || "/", site.base))
    : homepageHref;
  // The page's path in the docs, locale directory included, for activeMatch.
  const srcDir = localeSourcePrefix(
    { code: data.route.localeCode },
    data.config.site.defaultLocale,
    data.route.repo,
  );
  const srcPage = data.route.pagePath === "index" ? "" : data.route.pagePath;
  const srcPath = `/${srcDir ? `${srcDir}/` : ""}${srcPage}`;

  return (
    <header className={styles.root}>
      <div className={styles.brandGroup}>
        <Link href={homepageHref} className={styles.brand} appearance="subtle">
          {site.logo && (
            <Image src={prependSiteBase(site.logo, site.base)} alt="" className={styles.logo} />
          )}
          <Text className={styles.brandText}>{site.title}</Text>
        </Link>
        {repo && !repo.hideInBrand && (
          <>
            <span className={styles.brandSep} aria-hidden="true">
              /
            </span>
            <Link
              href={repoHref}
              className={mergeClasses(styles.brand, styles.brandRepo)}
              appearance="subtle"
            >
              {repo.logo && (
                <Image
                  src={prependSiteBase(repo.logo, site.base)}
                  alt=""
                  className={styles.logoSmall}
                />
              )}
              <Text className={styles.brandRepoText}>{repo.displayName}</Text>
            </Link>
          </>
        )}
      </div>
      <nav className={styles.navLinks} aria-label={t("ui.nav.primary")}>
        {(data.repoNav ?? data.config.nav ?? []).map(localItem).map((item) => {
          const active = isActiveNav(item, srcPath, data.route.canonicalUrl);
          if (item.items) {
            // Highlight the dropdown trigger if any of its children match.
            const childActive = item.items.some((sub) =>
              isActiveNav(sub, srcPath, data.route.canonicalUrl),
            );
            return (
              <Menu key={item.text}>
                <MenuTrigger disableButtonEnhancement>
                  <button
                    type="button"
                    className={mergeClasses(
                      styles.navLink,
                      styles.navMenuTrigger,
                      childActive && styles.navLinkActive,
                    )}
                  >
                    {item.text}
                    <ChevronDown12Regular className={styles.navChevron} />
                  </button>
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    {item.items.map((sub) => {
                      const isExternal = sub.link && /^[a-z]+:\/\//i.test(sub.link);
                      return sub.link ? (
                        <MenuItemLink
                          key={sub.text}
                          href={sub.link}
                          {...(isExternal ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                        >
                          {sub.text}
                        </MenuItemLink>
                      ) : (
                        <MenuItem key={sub.text} disabled>
                          {sub.text}
                        </MenuItem>
                      );
                    })}
                  </MenuList>
                </MenuPopover>
              </Menu>
            );
          }
          const isExternal = item.link && /^[a-z]+:\/\//i.test(item.link);
          return (
            <Link
              key={item.text}
              href={item.link ?? "#"}
              appearance="subtle"
              className={mergeClasses(styles.navLink, active && styles.navLinkActive)}
              {...(isExternal ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            >
              {item.text}
            </Link>
          );
        })}
      </nav>
      <div className={styles.spacer} />
      <div className={styles.actions}>
        {/* Mobile hamburger: opens the sidebar Drawer. Sits next to the
            search button so it picks up the same icon-row visual weight as
            the other actions. The wrapper span carries the responsive
            display rule because FluentUI's Button enforces its own
            `display: inline-flex` at our class's specificity. */}
        {onOpenSidebar && (
          <span className={mobileMenuMode === "nav" ? styles.menuBtnNavOnly : styles.menuBtn}>
            <Button
              appearance="subtle"
              icon={<Navigation20Regular />}
              onClick={onOpenSidebar}
              aria-label={t("ui.nav.sidebar")}
            />
          </span>
        )}
        {/* Desktop / tablet: a field-style button with label + shortcut hint.
            Mobile (<540px): a plain subtle icon button with the same weight
            as the other actions. */}
        <button
          type="button"
          className={styles.searchBtn}
          onClick={onOpenSearch}
          aria-keyshortcuts="Control+K Meta+K"
        >
          <Search16Regular />
          <span className={styles.searchLabel}>{t("ui.search")}</span>
          <kbd className={styles.kbd}>{isMac ? "⌘K" : "Ctrl K"}</kbd>
        </button>
        <Button
          appearance="subtle"
          icon={<Search20Regular />}
          onClick={onOpenSearch}
          aria-label={t("ui.search")}
          className={styles.searchIconBtn}
        />
        <LocalePicker />
        <SocialLinks />
        <ThemeSwitch />
      </div>
    </header>
  );
}

// Theme picker: an icon button opening a small panel with the same
// System / Light / Dark segmented switch Prism has in its account menu.
function ThemeSwitch() {
  const styles = useStyles();
  const { theme, themeMode, setThemeMode, t } = useVellum();
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={(_, d) => setOpen(d.open)}
      positioning={{ position: "below", align: "end", offset: 6 }}
      trapFocus
    >
      <PopoverTrigger disableButtonEnhancement>
        <Tooltip content={t("ui.theme.label")} relationship="label">
          <Button
            appearance="subtle"
            icon={theme === "dark" ? <WeatherMoon20Regular /> : <WeatherSunny20Regular />}
            aria-label={t("ui.theme.label")}
          />
        </Tooltip>
      </PopoverTrigger>
      <PopoverSurface className={styles.prefPanel}>
        <div className={styles.prefRow}>
          <span>{t("ui.theme.label")}</span>
          <Segmented<ThemeMode>
            label={t("ui.theme.label")}
            value={themeMode}
            onChange={setThemeMode}
            options={[
              { value: "system", label: t("ui.theme.system"), content: <Desktop16Regular /> },
              { value: "light", label: t("ui.theme.light"), content: <WeatherSunny16Regular /> },
              { value: "dark", label: t("ui.theme.dark"), content: <WeatherMoon16Regular /> },
            ]}
          />
        </div>
      </PopoverSurface>
    </Popover>
  );
}

// VitePress-style social-link strip. Each link is an icon-only FluentUI
// Button that opens in a new tab. Built-in icons (github, x, discord, …) come
// from src/web/components/SocialIcons.tsx; authors can also pass `{ svg }` for
// anything not in the registry.
function SocialLinks() {
  const styles = useStyles();
  const { data, t } = useVellum();
  // Per-repo overrides site-level. The build resolves vellum.json /
  // VitePress / RepoConfig sources into `repoSocialLinks`; only when none of
  // those produced anything do we fall back to the site-wide list.
  const links = data.repoSocialLinks ?? data.config.site.socialLinks ?? [];
  if (links.length === 0) return null;
  return (
    <div className={styles.socials} role="group" aria-label={t("ui.socialLinks")}>
      {links.map((l, i) => {
        if (!isSafeHref(l.link)) return null;
        const label = l.ariaLabel ?? defaultSocialLabel(l.icon) ?? t("ui.externalLink");
        const svg = getSocialIconSvg(l.icon);
        return (
          <Tooltip key={i} content={label} relationship="label">
            <Button
              as="a"
              href={l.link}
              target="_blank"
              rel="noopener noreferrer"
              appearance="subtle"
              aria-label={label}
              icon={
                <span
                  className={styles.socialIcon}
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{ __html: svg }}
                />
              }
            />
          </Tooltip>
        );
      })}
    </div>
  );
}

// VitePress-style active match: an item is active if `activeMatch` (a regex
// string) matches the page's source path, which is how VitePress tests it
// ("/zh/guide/foo" for zh/guide/foo.md), or if the item's resolved link is
// the current canonical URL.
function isActiveNav(
  item: { link?: string; activeMatch?: string },
  srcPath: string,
  canonicalUrl: string,
): boolean {
  if (item.activeMatch) {
    try {
      return new RegExp(item.activeMatch).test(srcPath);
    } catch {
      return false;
    }
  }
  if (!item.link) return false;
  // Strip query/hash from both sides for comparison.
  const stripped = item.link.split(/[?#]/)[0]!.replace(/\/$/, "");
  const current = canonicalUrl.replace(/\/$/, "");
  return stripped === current;
}

// When the site has more than this many locales the picker truncates and
// surfaces an "All languages" link to the dedicated /{prefix}/languages
// page. Picked so the menu never grows past ~12 rows on a typical screen
// — beyond that the dropdown becomes a scroll-heavy menu of dubious utility.
const LOCALE_DROPDOWN_LIMIT = 10;

function LocalePicker() {
  const { data, navigate, t } = useVellum();
  if (data.config.site.locales.length <= 1) return null;

  const currentLocale = data.route.localeCode;
  const { repoSlug, pagePath, repo } = data.route;
  const siteBase = data.config.site.base;
  const repoSeg = repoSlug && !repo?.mountAtRoot ? `/${repoSlug}` : "";
  // The page's URL after the locale prefix, in its canonical short form:
  //   - homepageRepo's index (or root-mounted repo's index) → ""
  //   - any other repo's index → `/{slug}` (no trailing "index")
  //   - a page of no repo → `/search`, `/languages`, or "" for the 404
  const page =
    pagePath === "index"
      ? repoSlug && !repo?.mountAtRoot && repoSlug !== data.config.site.homepageRepo
        ? `/${repoSlug}`
        : ""
      : `${repoSeg}/${pagePath}`;

  // A page of no repo keeps its state in its query (the search page's ?q=
  // and ?repo=, the languages page's ?page=), so the query goes along. Read
  // on click: the search page rewrites it as the reader types.
  const carried = () => (repoSlug ? "" : window.location.search);

  function linkFor(localeCode: string): string {
    const locale = data.config.site.locales.find((l) => l.code === localeCode)!;
    const prefix = locale.prefix ? `/${locale.prefix}` : "";
    return prependSiteBase(`${prefix}${page}` || "/", siteBase) + carried();
  }

  // Link to /{currentPrefix}/languages, threading the current page through
  // ?page= so a click on a tile lands on the same page in the new locale
  // rather than the locale's home.
  function languagesPageUrl(): string {
    const prefix = data.config.site.locales.find((l) => l.code === currentLocale)?.prefix;
    const base = prependSiteBase(prefix ? `/${prefix}/languages` : "/languages", siteBase);
    return `${base}?page=${encodeURIComponent((page || "/") + carried())}`;
  }

  function chooseLocale(localeCode: string) {
    // Persist the explicit choice for a year: the root page's locale picker
    // reads this cookie before the browser's languages.
    try {
      // eslint-disable-next-line react-hooks/immutability
      document.cookie = `vellum-locale=${encodeURIComponent(localeCode)}; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax`;
    } catch {
      // Some embedding contexts (sandboxed iframes) can throw on cookie writes;
      // navigation still works without the persistence.
    }
    navigate(linkFor(localeCode));
  }

  // Sort: current locale first, then alphabetical by label.
  const sorted = [...data.config.site.locales].sort((a, b) => {
    if (a.code === currentLocale) return -1;
    if (b.code === currentLocale) return 1;
    return a.label.localeCompare(b.label);
  });
  const overflow = sorted.length > LOCALE_DROPDOWN_LIMIT;
  const shown = overflow ? sorted.slice(0, LOCALE_DROPDOWN_LIMIT) : sorted;

  return (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Button appearance="subtle" icon={<Globe20Regular />} aria-label={t("ui.locale.label")} />
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {shown.map((l) => (
            <MenuItem
              key={l.code}
              onClick={() => chooseLocale(l.code)}
              disabled={l.code === currentLocale}
            >
              {l.label}
            </MenuItem>
          ))}
          {overflow && <MenuDivider />}
          <MenuItem onClick={() => navigate(languagesPageUrl())}>
            {overflow
              ? `${t("ui.locale.allLanguages")} (${data.config.site.locales.length})`
              : t("ui.locale.moreLanguages")}
          </MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
