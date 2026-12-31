---
title: 快速开始
description: "安装 @siiway/vellum 构建独立文档站，或运行多仓库文档门户。"
---

# 快速开始

Vellum 支持两种使用方式：

1. **作为独立 npm 包（`@siiway/vellum`）** —— 像 VitePress 一样装进任意项目，
   运行 `vellum dev`（自带实时重载），然后把 `dist/site` 部署到任意静态托管
   （GitHub Pages、Cloudflare、Netlify、Vercel、S3）。同时支持 **Node 22+** 与 **Bun**。
2. **作为多仓库文档门户** —— 把多个 GitHub 仓库和本地文档合并成一个统一站点
   （本仓库中的 `app/` 就是一个部署到 Cloudflare Workers 的现成示例）。

## 方式 A：独立使用（`@siiway/vellum`）

安装包并初始化一个示例站点：

```bash
npm install -D @siiway/vellum
npx vellum init
npx vellum dev
```

或者使用 Bun：

```bash
bun add -d @siiway/vellum
bunx vellum init
bunx vellum dev
```

`vellum init` 会生成 `vellum.config.ts`、`docs/index.md` 和
`docs/guide/getting-started.md`。`vellum dev` 会在 `http://127.0.0.1:5173`
启动本地开发服务器，按需渲染页面，并在编辑 Markdown、自定义 CSS 或
`vellum.config.ts` 时自动刷新浏览器。

零配置同样可用：如果项目里已经有 `docs/`（或根目录 Markdown 文件），
无需配置文件即可直接运行 `npx vellum dev`。

构建并预览静态产物：

```bash
npx vellum build       # 输出到 dist/site
npx vellum preview     # 在 http://127.0.0.1:4173 预览 dist/site
```

部署到子路径（例如 GitHub Pages）时，传入 `--base /my-repo/` 或在
`vellum.config.ts` 中设置 `site.base`。

## 方式 B：多仓库门户（本仓库）

假设你已安装 **Bun 1.1+**、**Node 22+** 和 **git**（如需克隆私有 GitHub
文档仓库，请设置 `VELLUM_GITHUB_TOKEN`；如部署到 Cloudflare，请准备
Cloudflare 账号）。

::: tip 直接使用箱内已有的内容
本仓库自带的 `app/vellum.config.json` 已经接好了真实的 SiiWay 项目
（`siiway/prism`、`siiway/glint`）以及本地手册。你可以先不做修改直接运行，
体验多仓库门户效果。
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

这条命令会先构建 `@siiway/vellum` 工作区包，再在 `app/` 中启动带实时重载的
`vellum dev`（首次启动会把尚未克隆的 GitHub 仓库克隆到 `app/.sources/`）。

如果同时在开发 Vellum 引擎代码（`packages/vellum/src/`），可在仓库根目录运行：

| 你修改了                                  | 运行                         |
| ----------------------------------------- | ---------------------------- |
| 本地文档或 `app/vellum.config.json`       | `bun run dev` 中自动热重载   |
| 引擎包代码（`packages/vellum/src/`）      | `bun run build:pkg`          |
| 完整静态站点构建（`app/dist/site`）       | `bun run build`              |
| 什么都没改，只想拉取文档仓库的新提交      | `bun run --cwd app update`   |

传入 `--no-fetch`（`vellum build --no-fetch` 或 `vellum dev --no-fetch`）
可复用 `.sources/` 中已有的仓库克隆，不再重新拉取。

### 3. 配置你的仓库

打开 [`app/vellum.config.json`](./configuration)（或新建使用 `defineConfig` 的
`vellum.config.ts`），把自带的示例替换为你自己的。一条最简的仓库配置长这样：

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

构建时会克隆 `https://github.com/your-github-org/my-repo` 的 `main` 分支，
并渲染 `docs/` 下的 Markdown。

# [本地源](#tab/local)

```json
{
  "slug": "my-docs",
  "source": "local",
  "docsRoot": "",
  "displayName": "My Docs"
}
```

把 `.md` 文件放进 `local-docs/my-docs/`，构建时会从那里读取。

---

完整对比和其它配置项见 [数据源](./sources)。

### 4. 写一个页面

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

单仓库模式下页面位于 `/`；多仓库模式下位于 `/{prefix}/my-docs`（自带配置下是 `/en-US/my-docs`）。

### 5. 部署

将 `dist/site` 上传到任意静态托管平台，或在自带的 `app/` 门户中部署到 Cloudflare Workers：

```bash
bun run build
bun run --cwd app deploy
```

::: tip 保持多仓库内容最新
一次部署是文档仓库的一个快照。要获取之后的提交，运行 `vellum update` 并重新部署，
或者交给 **Update content** 工作流。详见 [更新内容](./updating-content)。
:::

## 各数据源支持的功能

| 功能                         | GitHub 源 | 本地源 |
| ---------------------------- | :-------: | :----: |
| Markdown 渲染                |     ✓     |   ✓    |
| 侧边栏发现                   |     ✓     |   ✓    |
| 搜索索引                     |     ✓     |   ✓    |
| OPS 扩展                     |     ✓     |   ✓    |
| Mermaid（浏览器/Kroki）      |     ✓     |   ✓    |
| 数学公式（MathJax）          |     ✓     |   ✓    |
| xref 解析                    |     ✓     |   ✓    |
| "最近更新" 页脚              |     ✓     |   ✓¹   |
| 在 GitHub 上编辑按钮         |     ✓     |   ✓²   |
| 增量更新                     |     ✓     |   —    |

¹ 当本地文档位于 git 仓库内时会自动读取提交时间（可通过 `site.lastUpdated: false` 关闭）。
² 配置 `editLinkPattern`（单仓库模式在顶层配置，或多仓库模式在仓库项上配置）即可为本地源显示编辑链接。

## 下一步

- 浏览 [配置参考](./configuration) 了解每一个设置项。
- 通读 [Markdown 特性](./markdown) 和 [OPS 扩展](./ops-extensions)，
  熟悉作者们能写的内容。
- 在添加非英语内容之前先看 [国际化](./i18n)——URL 前缀的形态最好在
  一开始就决定下来。
