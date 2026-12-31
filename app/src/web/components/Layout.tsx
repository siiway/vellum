import {
  Button,
  Divider,
  Drawer,
  DrawerBody,
  DrawerHeader,
  DrawerHeaderTitle,
  Link,
  Text,
  Title1,
  tokens,
} from "@fluentui/react-components";
import { Dismiss20Regular } from "@fluentui/react-icons";
import { makeStyles } from "../css";
import { useState, useEffect, lazy, Suspense } from "react";
import { useVellum } from "../context";
import { isComposing } from "../keys";
import { canonicalHref, localizeConfigHref } from "../../shared/paths";
import { canonicalLocaleCode, type NavItem } from "../../shared/types";
import { NavBar } from "./NavBar";
import { Sidebar } from "./Sidebar";
import { Outline } from "./Outline";
import { MarkdownAst } from "./MarkdownAst";
import { PageFooter } from "./PageFooter";
import { LoadingBar } from "./LoadingBar";
import { VueIslands } from "./VueIslands";
import { SearchPage } from "./SearchPage";
import { HomeLayout } from "./HomeLayout";
import { MSLearnHome } from "./MSLearnHome";
import { LanguagesPage } from "./LanguagesPage";
import { FallbackNotice } from "./FallbackNotice";

// SearchDialog stays lazy because it's only mounted after the user opens search
// (Ctrl+K / "/"), so its chunk is never SSRed and the Suspense boundary lives
// purely on the client.
//
// HomeLayout and SearchPage are imported eagerly. They render under Suspense
// boundaries during SSR, and React 18's renderToString + lazy combo is fragile:
// when a client revisits a cached HTML page after the chunk hash has rotated,
// the lazy import 404s, the Suspense boundary fails to hydrate, and the user
// sees a runtime "Switched to client rendering" error (React #419). Bundling
// these into the main entry trades a small JS size win for a reliable SSR path.
const SearchDialog = lazy(() =>
  import("./SearchDialog").then((m) => ({ default: m.SearchDialog })),
);

const useStyles = makeStyles({
  shell: {
    minHeight: "100vh",
    background: "var(--vellum-canvas)",
    color: tokens.colorNeutralForeground1,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "260px minmax(0, 1fr) 240px",
    "@media (max-width: 1200px)": {
      gridTemplateColumns: "260px minmax(0, 1fr)",
    },
    "@media (max-width: 960px)": { gridTemplateColumns: "1fr" },
  },
  // Same rhythm as Prism's content column: 32/40 on desktop, tighter below.
  main: {
    padding: "32px 40px 48px",
    minWidth: 0,
    maxWidth: "100%",
    "@media (max-width: 1024px)": { padding: "24px" },
    "@media (max-width: 768px)": { padding: "16px 16px 32px" },
  },
  article: {
    maxWidth: "760px",
    marginInline: "auto",
  },
  // Page header: title + muted subtitle, like Prism's PageHeader.
  hero: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    marginBottom: "28px",
  },
  title: {
    display: "block",
    letterSpacing: "-0.015em",
    marginBlock: 0,
    scrollMarginTop: "68px",
  },
  description: {
    display: "block",
    margin: 0,
    color: tokens.colorNeutralForeground3,
  },
  drawer: {
    background: "var(--vellum-canvas)",
  },
  drawerTitle: {
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
  },
  // Top nav links inside the mobile drawer, shown only below 720px where
  // NavBar hides its horizontal navLinks row.
  mobileNav: {
    display: "none",
    "@media (max-width: 720px)": {
      display: "flex",
      flexDirection: "column",
      gap: "2px",
      marginBottom: "12px",
    },
  },
  mobileNavGroup: {
    padding: "10px 10px 4px",
    fontSize: "12px",
    color: tokens.colorNeutralForeground3,
  },
  mobileNavLink: {
    display: "flex",
    alignItems: "center",
    minHeight: "32px",
    paddingInline: "10px",
    borderRadius: tokens.borderRadiusMedium,
    color: tokens.colorNeutralForeground2,
    textDecoration: "none",
    fontSize: "13px",
    fontWeight: tokens.fontWeightMedium,
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground3,
      color: tokens.colorNeutralForeground1,
      textDecoration: "none",
    },
  },
  mobileNavDivider: {
    display: "none",
    "@media (max-width: 720px)": {
      display: "block",
      marginBottom: "12px",
    },
  },
});

export function Layout() {
  const styles = useStyles();
  const { data, t } = useVellum();
  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Close the mobile sidebar after any navigation. Without this, clicking a
  // link inside the Drawer would route to the new page but leave the Drawer
  // covering it — surprising on mobile where there's no other escape gesture.
  useEffect(() => {
    setSidebarOpen(false);
  }, [data.route.canonicalUrl]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isComposing(e)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((s) => !s);
      } else if (
        e.key === "/" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isEditableElement(document.activeElement)
      ) {
        e.preventDefault();
        setSearchOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const { page, sidebar, config } = data;
  const outlineLabel = t("ui.outline");
  const layoutKind = page.meta.frontmatter?.layout;
  const isHome = layoutKind === "home";
  const isSearch = layoutKind === "search";
  const isMsLearn = layoutKind === "ms-learn";
  const isLanguages = layoutKind === "languages";
  const hasSidebar = !isHome && !isSearch && !isMsLearn && !isLanguages && sidebar.length > 0;
  const navItems = data.repoNav ?? config.nav ?? [];
  const hasDrawer = hasSidebar || navItems.length > 0;
  const local = (href: string) =>
    data.repoNav
      ? canonicalHref(href, config, data.route.localeCode)
      : localizeConfigHref(href, config, data.route.localeCode);
  // The language of a page shown from another locale's.
  const { fallbackLocale } = page.meta;
  const lang = fallbackLocale ? canonicalLocaleCode(fallbackLocale) : undefined;

  return (
    <div className={styles.shell}>
      <LoadingBar />
      <NavBar
        onOpenSearch={() => setSearchOpen(true)}
        onOpenSidebar={hasDrawer ? () => setSidebarOpen(true) : undefined}
        mobileMenuMode={hasSidebar ? "sidebar" : "nav"}
      />
      {isLanguages ? (
        <LanguagesPage />
      ) : isSearch ? (
        // Full-page cross-repo search. The component owns its own URL state
        // (?q=, ?repo=) and searches every repo (repo=*). Imported
        // eagerly (not lazy) so any SSR error fails the build.
        <SearchPage />
      ) : isMsLearn ? (
        // Microsoft Learn-style landing page: hero with search + product/role
        // grids declared via structured frontmatter, then the markdown body
        // (which can use any registered React component).
        <MSLearnHome />
      ) : isHome ? (
        // Hero-style landing page: full-width, no sidebar/outline. HomeLayout
        // renders its own minimal footer so the divider+content stay inside the
        // 1200px container instead of bleeding to the viewport edges.
        <HomeLayout />
      ) : (
        <div className={`${styles.grid} vellum-grid`}>
          <Sidebar key={data.route.repoSlug ?? ""} groups={sidebar} />
          <main className={styles.main}>
            <article className={styles.article}>
              <FallbackNotice />
              {page.meta.title && (
                <header className={styles.hero} lang={lang}>
                  <Title1 as="h1" id={page.meta.titleId} className={styles.title}>
                    {page.meta.title}
                  </Title1>
                  {page.meta.description && (
                    <Text as="p" size={400} className={styles.description}>
                      {page.meta.description}
                    </Text>
                  )}
                </header>
              )}
              <MarkdownAst key={data.route.canonicalUrl} ast={page.ast} lang={lang} />
              <PageFooter meta={page.meta} siteFooter={config.site.footer} />
            </article>
          </main>
          <Outline nodes={page.meta.outline} label={outlineLabel} lang={lang} />
        </div>
      )}
      {searchOpen && (
        <Suspense fallback={null}>
          <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
        </Suspense>
      )}
      {/* Mobile navigation Drawer: carries top-level nav links below 720px
          and the sidebar below 960px. */}
      {hasDrawer && (
        <Drawer
          type="overlay"
          position="start"
          open={sidebarOpen}
          onOpenChange={(_, d) => setSidebarOpen(d.open)}
          aria-label={t("ui.nav.sidebar")}
          className={styles.drawer}
          size="small"
        >
          <DrawerHeader>
            <DrawerHeaderTitle
              className={styles.drawerTitle}
              action={
                <Button
                  appearance="subtle"
                  size="small"
                  aria-label={t("ui.search.close")}
                  icon={<Dismiss20Regular />}
                  onClick={() => setSidebarOpen(false)}
                />
              }
            >
              {data.route.repo?.displayName ?? config.site.title}
            </DrawerHeaderTitle>
          </DrawerHeader>
          <DrawerBody>
            {navItems.length > 0 && (
              <>
                <nav className={styles.mobileNav} aria-label={t("ui.nav.primary")}>
                  {navItems.map((item) => (
                    <MobileNavItem key={item.text} item={item} local={local} styles={styles} />
                  ))}
                </nav>
                {hasSidebar && <Divider className={styles.mobileNavDivider} />}
              </>
            )}
            {hasSidebar && (
              <Sidebar key={data.route.repoSlug ?? ""} groups={sidebar} variant="mobile" />
            )}
          </DrawerBody>
        </Drawer>
      )}
      <VueIslands />
    </div>
  );
}

function MobileNavItem({
  item,
  local,
  styles,
}: {
  item: NavItem;
  local: (href: string) => string;
  styles: ReturnType<typeof useStyles>;
}) {
  if (item.items?.length) {
    return (
      <div>
        <div className={styles.mobileNavGroup}>{item.text}</div>
        {item.items.map((sub) => (
          <MobileNavItem key={sub.text} item={sub} local={local} styles={styles} />
        ))}
      </div>
    );
  }
  const href = item.link ? local(item.link) : "#";
  const isExternal = /^[a-z]+:\/\//i.test(href);
  return (
    <Link
      href={href}
      appearance="subtle"
      className={styles.mobileNavLink}
      {...(isExternal ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {item.text}
    </Link>
  );
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable;
}
