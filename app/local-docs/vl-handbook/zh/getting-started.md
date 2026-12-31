---
title: 快速开始
description: "安装 @siiway/vellum 构建独立文档站，或运行多仓库文档门户。"
---

# 快速开始

Vellum 支持两种使用方式：

1. **作为独立 npm 包（`@siiway/vellum`）** —— 像 VitePress 一样安装到任意项目中，使用 `vellum dev` 本地预览并自动热重载，构建产物 `dist/site` 可直接部署到 GitHub Pages、Cloudflare、Netlify、Vercel 或对象存储等任意静态托管平台。同时支持 **Node 22+** 与 **Bun**。
2. **作为多仓库文档门户** —— 将多个 GitHub 仓库与本地文档聚合为同一个站点（本仓库中的 `app/` 就是一个部署到 Cloudflare Workers 的完整示例）。

## 方式 A：独立使用（`@siiway/vellum`）

安装 `@siiway/vellum` 并初始化示例站点：

```bash
npm install -D @siiway/vellum
npx vellum init
npx vellum dev
```

使用 Bun：

```bash
bun add -d @siiway/vellum
bunx vellum init
bunx vellum dev
```

`vellum init` 会生成 `vellum.config.ts`、`docs/index.md` 和 `docs/guide/getting-started.md`。`vellum dev` 会在 `http://127.0.0.1:5173` 启动本地开发服务器，按需渲染页面，并在修改 Markdown、自定义 CSS 或 `vellum.config.ts` 时自动刷新浏览器。

也支持零配置启动：如果项目中已有 `docs/` 目录（或根目录下的 Markdown 文件），无需配置文件即可直接运行 `npx vellum dev`。

构建并预览静态站点：

```bash
npx vellum build       # 输出静态产物到 dist/site
npx vellum preview     # 在 http://127.0.0.1:4173 预览 dist/site
```

如需部署到子路径（例如 GitHub Pages），传入 `--base /my-repo/` 或在 `vellum.config.ts` 中配置 `site.base`。

## 方式 B：多仓库门户（本仓库）

运行本仓库前请确保已安装 **Bun 1.1+**、**Node 22+** 和 **git**（如需克隆私有 GitHub 文档仓库，请设置环境变量 `VELLUM_GITHUB_TOKEN`；如需部署到 Cloudflare Workers，请准备 Cloudflare 账号）。

::: tip 内置示例配置
本仓库自带的 `app/vellum.config.json` 已预置 SiiWay 文档仓库（`siiway/prism`、`siiway/glint`）以及本手册，无需修改即可直接运行 `bun run dev` 体验多仓库文档门户。
:::

### 1. 克隆并安装

```bash
git clone https://github.com/siiway/vellum.git
cd vellum
bun install
```

### 2. 本地开发

```bash
bun run dev
```

该命令会先构建工作区中的 `@siiway/vellum` 包，随后在 `app/` 中启动带热重载的 `vellum dev`（首次启动时会自动将尚未克隆的 GitHub 仓库克隆到 `app/.sources/`）。

如果同时在修改 Vellum 引擎源码（`packages/vellum/src/`），可在仓库根目录运行以下命令：

| 修改内容                             | 对应命令                   |
| ------------------------------------ | -------------------------- |
| 本地文档或 `app/vellum.config.json`  | `bun run dev` 自动热重载   |
| 引擎包源码（`packages/vellum/src/`） | `bun run build:pkg`        |
| 构建完整静态站点（`app/dist/site`）  | `bun run build`            |
| 拉取远端文档仓库的新提交并增量更新   | `bun run --cwd app update` |

传入 `--no-fetch`（`vellum build --no-fetch` 或 `vellum dev --no-fetch`）会复用 `.sources/` 中已有的克隆，跳过远端拉取。

### 3. 配置你的仓库

打开 [`app/vellum.config.json`](./configuration)（或新建使用 `defineConfig` 的 `vellum.config.ts`），将示例仓库替换为自己的配置。最简仓库配置如下：

# [GitHub 源](#tab/github)

```json
{
  "slug": "my-docs",
  "owner": "your-github-org",
  "repo": "my-repo",
  "branch": "main",
  "docsRoot": "docs",
  "displayName": "My Docs"
}
```

构建时会克隆 `https://github.com/your-github-org/my-repo` 的 `main` 分支，并渲染 `docs/` 下的 Markdown 文件。

# [本地源](#tab/local)

```json
{
  "slug": "my-docs",
  "source": "local",
  "docsRoot": "",
  "displayName": "My Docs"
}
```

将 `.md` 文件放入 `local-docs/my-docs/` 目录即可直接读取。

---

完整对比和更多选项请参阅 [数据源](./sources)。

### 4. 编写页面

新建 `docs/index.md`（或 `local-docs/my-docs/index.md`）：

````md
---
title: My Docs
description: A short tagline.
---

# Welcome

This page uses **Markdown**, plus a few Vellum extras:

::: tip
Callouts work like in VitePress.
:::

```mermaid
flowchart LR
  A --> B
```
````

单仓库模式下页面地址为 `/`；多仓库模式下地址为 `/{prefix}/my-docs`（在默认配置中为 `/en-US/my-docs`）。

### 5. 部署

将 `dist/site` 上传到任意静态托管平台即可；若使用自带的 `app/` 门户部署到 Cloudflare Workers，在仓库根目录运行：

```bash
bun run build
bun run --cwd app deploy
```

::: tip 保持多仓库内容最新
一次部署对应各文档仓库在构建时的提交快照。要同步后续提交，可运行 `vellum update` 后重新部署，或交由 **Update content** 工作流自动处理。详见 [更新内容](./updating-content)。
:::

## 各数据源支持的功能

| 功能                    | GitHub 源 | 本地源 |
| ----------------------- | :-------: | :----: |
| Markdown 渲染           |     ✓     |   ✓    |
| 侧边栏发现              |     ✓     |   ✓    |
| 搜索索引                |     ✓     |   ✓    |
| OPS 扩展                |     ✓     |   ✓    |
| Mermaid（浏览器/Kroki） |     ✓     |   ✓    |
| 数学公式（MathJax）     |     ✓     |   ✓    |
| xref 解析               |     ✓     |   ✓    |
| "最近更新" 页脚         |     ✓     |   ✓¹   |
| 在 GitHub 上编辑按钮    |     ✓     |   ✓²   |
| 增量更新                |     ✓     |   —    |

¹ 当本地文档位于 git 仓库内时会自动读取提交时间（可通过 `site.lastUpdated: false` 关闭）。
² 配置 `editLinkPattern`（单仓库模式在顶层配置，或多仓库模式在仓库项上配置）即可为本地源显示编辑链接。

## 下一步

- 浏览 [配置参考](./configuration) 了解所有配置项。
- 阅读 [Markdown 特性](./markdown) 与 [OPS 扩展](./ops-extensions) 了解可用的文档语法。
- 如需多语言文档，建议先阅读 [国际化](./i18n) 规划好 URL 前缀结构。
