// Public Node/Bun API for `@siiway/vellum`.

export { defineConfig } from "./shared/types";
export type {
  ContentSignal,
  DiagramsConfig,
  HeadTag,
  HostTarget,
  LocaleConfig,
  NavItem,
  RepoConfig,
  RepoVersion,
  SidebarGroup,
  SidebarItem,
  SiteConfig,
  SocialIconName,
  SocialLink,
  VellumConfig,
  VellumUserConfig,
  VellumUserSiteConfig,
} from "./shared/types";

export { loadConfig, resolveConfig, findConfigFile, CONFIG_FILENAMES } from "./build/config";
export type { LoadedConfig } from "./build/config";

export {
  createBuildContext,
  defaultClientDir,
  getBuildContext,
  runWithBuildContext,
} from "./build/context";
export type { BuildContext, BuildContextOptions } from "./build/context";

export { buildSite, updateSite } from "./build/site";
export type { BuildSiteOptions, SiteContextOptions, UpdateResult } from "./build/site";

export { startDevServer } from "./build/dev-server";
export type { DevServerOptions } from "./build/dev-server";

export { startPreviewServer } from "./build/preview-server";
export type { PreviewServerOptions, RunningServer } from "./build/preview-server";

export { initProject } from "./build/init";
export type { InitOptions, InitResult } from "./build/init";
