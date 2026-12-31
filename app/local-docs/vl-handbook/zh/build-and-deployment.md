---
title: 构建与部署
description: "Vellum 如何把文档仓库构建成静态站点并部署到 Cloudflare。"
---

# 构建与部署

Vellum 是一个静态站点生成器：构建时预先渲染好每个页面，Cloudflare 以
[Workers 静态资源](https://developers.cloudflare.com/workers/static-assets/)
的形式提供构建结果，每个请求都不运行任何代码。

## CLI 与构建命令

使用 `@siiway/vellum` CLI（同时支持 Node 22+ 与 Bun）：

| 命令                           | 作用                                                                   |
| ------------------------------ | ---------------------------------------------------------------------- |
| `vellum init [dir] [--force]`  | 生成 `vellum.config.ts` 与示例文档。                                   |
| `vellum dev [root]`            | 启动按需渲染与实时重载的本地开发服务器（默认 `:5173`）。               |
| `vellum build [root]`          | 克隆或更新 GitHub 仓库（如有），并将所有页面渲染到 `dist/site`。       |
| `vellum build --no-fetch`      | 复用 `.sources/` 中已有的克隆进行构建，不重新拉取。                    |
| `vellum preview [root]`        | 本地预览 `dist/site`（支持干净 URL、`site.base` 与本地化 `404.html`）。|
| `vellum update [root]`         | 只重新渲染有变更的 GitHub 仓库。详见 [更新内容](./updating-content)。  |

常用参数：`-c, --config <path>`、`-o, --out <dir>`、`--base <path>`、
`--no-fetch`、`-p, --port <port>` 与 `--host [host]`。

在本 monorepo 仓库开发时，在仓库根目录运行：`bun run build:pkg` 构建
`@siiway/vellum`（预构建客户端、Node/Bun 产物、CLI、类型与 schema），
`bun run build` 还会构建 `app/dist/site`，`bun run --cwd app deploy`
执行 `wrangler deploy`。

### 构建产物

```
dist/site/
  index.html                       / —— 选择语言后重定向
  404.html, {prefix}/404.html      各语言的 404 页面
  {prefix}/index.html              落地页（主页仓库）
  {prefix}/{repo}/…/index.html     每个页面一个
  {prefix}.md, {prefix}/{repo}/….md   每个页面的 Markdown，见下文
  {prefix}/search/, languages/     搜索页和语言页
  _vellum/pages/{page}.json        每个页面的数据，见下文
  _vellum/hydrate/{page}.json      同上，但不含 HTML 已显示的内容
  _vellum/404/{locale}.json        404 页面的，同上
  _vellum/search/{locale}/{repo}.json   搜索索引
  _vellum/vue/{repo}/{Name}.vue    页面挂载的 Vue 组件
  _vellum/react/{repo}/            页面渲染的 React 组件、它们共享的 chunk 和样式表
  _vellum/media/{repo}/            文档仓库中引用的相对图片（以及非根仓库的
                                   `public/` 图片）；SVG 会经过净化处理
  _redirects, _headers             由 Cloudflare / Netlify 应用（当 `host` 为
                                   `"cloudflare"` 或 `"netlify"` 时写出）
  robots.txt, sitemap.xml
  .well-known/                     给 AI 智能体的文件，见下文
  assets/                          客户端 bundle、自定义 CSS，以及 React 组件引擎
```

在单仓库（`mountAtRoot`）模式下，`{docsRoot}/public/` 下的文件会直接复制到
`dist/site/` 根目录（跳过 Vellum 保留的 `_vellum`、`assets`、`_redirects` 与
`_headers` 路径）。Markdown 或 frontmatter 中引用的相对图片（`./diagram.png`、
`../img/shot.svg`）会自动复制到 `_vellum/media/{repo}/`，且 `.svg` 文件会去除
潜在脚本。

每个页面的 HTML 都是完整的：预渲染的标记、样式和 SEO head，不运行 JavaScript
也能阅读。页面内容只存在于 HTML 中。客户端从 `_vellum/hydrate/` 下该页面的 JSON
hydrate 页面，由页面的 head 预加载：其中是站点配置、侧边栏和页面元数据，以及需要
JavaScript 的块（代码块、标签页、pivot、组件），但不含 HTML 已显示的代码和图表。
其余部分直接沿用 HTML 中的内容。当页面与该 JSON 来自不同的构建（浏览器保留了部署之前的页面）、JSON
没有加载成功，或页面缺少 JSON 省略的内容时，客户端改用页面的完整 JSON 渲染。在站内
点击链接时，会从
`_vellum/pages/` 拉取下一个页面的完整 JSON。

页面以浅色主题渲染。当读者选择了深色，或系统是深色时，每个页面 head 中的脚本会在
首次绘制之前切换到深色。

构建是确定性的：用未变更的源重新构建会得到相同的文件，只有 Kroki 每次绘制都略有
不同的图表例外。`wrangler deploy` 只上传内容有变化的文件。

### 外部服务

| 服务   | 用途                                | 可配置项                                     |
| ------ | ----------------------------------- | -------------------------------------------- |
| GitHub | 克隆文档仓库                        | `VELLUM_GITHUB_TOKEN`（私有仓库）            |
| Kroki  | 可选 Mermaid 图表预渲染（浅+深色） | `diagrams.kroki` 配置或 `VELLUM_KROKI_URL`   |

两者都只在构建时使用。Kroki 默认关闭（启用时会缓存到 `.cache/kroki/`）；
关闭或不可达时，图表由读者的浏览器用 Mermaid 本地渲染。

## 缓存

`_headers` 让 `/assets/` 下带 hash 的 bundle 在一年内不可变。其它文件使用
Cloudflare 对静态资源的默认设置：浏览器会重新验证，文件未变时得到 `304`。部署
立即可见，没有需要清除的缓存。

## AI 智能体

站点只用静态文件告诉 AI 智能体它有哪些内容、可以如何使用：

- 每个文档页面也以 Markdown 发布，地址是页面 URL 加上 `.md`：
  `/en-US/glint/guide` 的位于 `/en-US/glint/guide.md`，落地页 `/en-US` 的位于
  `/en-US.md`。页面的 head 会链接它（`<link rel="alternate" type="text/markdown">`），
  读者在站内点击链接时，它会一直指向当前显示的页面。Markdown 会把它的页面声明为
  canonical（`Link: rel="canonical"` 头），这样搜索引擎只会收录页面一次。把一个页面
  重定向到另一个页面的规则也会同样重定向它的 Markdown。
- `robots.txt` 声明 [Content Signal](https://contentsignals.org)，即 AI 可以
  如何使用内容，取自 [`site.contentSignal`](./configuration#siteconfig)。
- `/.well-known/agent-skills/index.json` 列出一个
  [agent skill](https://agentskills.io)，`{host}/SKILL.md`：站点有哪些文档、
  有哪些语言、怎样找到并阅读一个页面。`{host}` 是站点的主机名，点换成连字符，
  例如 `docs-example-com`。
- `/.well-known/ard.json` 是一个
  [ARD](https://agenticresourcediscovery.org) 目录，列出同一个 skill。
  它也位于 `/.well-known/ai-catalog.json`，即 ARD 前身的路径，较旧的读取方和
  智能体就绪检查会查找这里。
- `/` 的响应带有指向 skills 索引和该目录的 `Link` 头。
- 每个页面都向在读者浏览器中工作的智能体提供一个 `search_docs`
  [WebMCP](https://webmachinelearning.github.io/webmcp/) 工具。它运行站内搜索；
  不支持 WebMCP 的浏览器会跳过它。

`.well-known` 下的文件和 `Link` 头与 sitemap 一样需要 `site.url`。它们全部来自
配置，所以 `vellum update` 不会改动它们。

页面的 Markdown 就是它的源文件原样，只改了一处：链接按 HTML 页面的方式解析。指向
其他页面的链接指向那些页面的 Markdown（`./setup.md` → `/en-US/glint/guide/setup.md`），
指向其他文件的链接则指向页面所链接的 URL。这个文件发布的位置不是源文件所在的位置
（`guide/index.md` 变成 `guide.md`），所以相对链接会落空。段落里的 `<a href>` 也一样。
图片保持原路径，和页面上一样。代码、HTML 块、frontmatter 里的链接、include 和 OPS
`xref:` 链接都保持原样。

智能体就绪检查还会查找对 `Accept: text/markdown` 返回的 markdown、API 与 OAuth
元数据以及 MCP 服务器。这些需要按请求运行的代码，或站点并没有的 API，所以 Vellum
站点都不提供。它的 Markdown 改由 `.md` URL 提供。

## 部署

在仓库根目录运行（或在 `app/` 中运行 `bun run deploy`）：

```bash
bun run build && bun run --cwd app deploy
```

它在你的机器上以你的身份构建并部署：构建会用你的权限运行文档仓库的 React 组件，包括 wrangler 的登录信息（见[安全](./react-in-markdown#安全)）。你不放心交出这些的仓库，交给下面的工作流去部署。

要部署到生产环境以外的地方，使用 `app/wrangler.jsonc` 中的 `preview` 环境
（`workers.dev`，不绑定自定义域名）：

```bash
bun run build && bunx --cwd app wrangler deploy --env preview
```

### GitHub Actions

两个工作流负责部署生产环境：

| 工作流             | 触发时机                                | 作用                                       |
| ------------------ | --------------------------------------- | ------------------------------------------ |
| **Deploy**         | 推送到 `main`，或手动运行（重新部署）   | 检查、完整构建、部署。                     |
| **Update content** | 每小时、`repository_dispatch`、手动运行 | 重新渲染有变更的文档仓库；有变更时才部署。 |

两者都分成两个作业运行。构建会渲染文档仓库的 React 组件，也就会运行它们的代码（见[安全](./react-in-markdown#安全)）：它的作业拿不到 Cloudflare 令牌，检出的代码里也不保留 GitHub 令牌。部署由另一个作业完成：它重新安装 Vellum，把构建的输出当作文件接收（拒绝符号链接），再用 wrangler 上传，不运行构建中的任何代码。

`CLOUDFLARE_API_TOKEN`（Workers Scripts:Edit，自定义域名还需要 Workers Routes:Edit 与 Zone:Read）是 `production` Environment 的 secret，只有部署作业会用到。私有文档仓库还需要 `VELLUM_GITHUB_TOKEN`，它要设为仓库 secret：构建作业没有 Environment。有 Deploy 正在运行或排队时，Update content 会跳过自己，因此两者不会重叠。它的原理见[更新内容](./updating-content)。
