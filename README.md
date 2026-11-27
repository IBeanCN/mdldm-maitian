# 麦田 · `ibean` 定制分支（Chrome 工作台版）

本仓库是基于 [CzzzzzzJ/mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian) 的个人自用改造分支（默认分支 `ibean`）。

> **原项目说明、基础架构、发布 Skill 规范与全量 CLI 命令请直接参考原仓库**：[https://github.com/CzzzzzzJ/mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian)

以下内容仅记录本仓库在 `ibean` 分支上所做的**改造与优化**。

---

## 本分支做了哪些改造

### 1. 根目录一键启动与双向生命周期托管
- **零问答启动**：新增 [start.sh](start.sh) 与 [src/start.mjs](src/start.mjs)（依赖 [src/settings.mjs](src/settings.mjs)），直接在当前仓库根目录运行 `./start.sh` 即可完成环境检查、首次自动生成最小 `config.json`（工程目录默认 `~/Movies/maitian-projects`，随机生成 `web.key`，剔除未配置的占位项）、拉起守护进程与网页大屏，并直接打开专用 Chrome 首 Tab 进入麦田。
- **双向强绑定退出**：由 `start.mjs` 统一托管守护进程与专用 Chrome——终端按 `Ctrl+C` 或在专用 Chrome 按 `Cmd+Q` 退出时，两边一并干净退出（macOS 点红叉仅关窗口不强杀，避免误触打断上传）。
- **全局单实例智能唤醒**：重复执行 `./start.sh` 时，若麦田服务与专用 Chrome 都在运行，不再启动第二个实例，而是直接激活麦田首 Tab 并将专用 Chrome 窗口拉到前台。

### 2. 网页「系统 → 基础配置」与自动平滑重启
- 在网页「系统」页新增「基础配置」表单与 `/api/basic-settings` 接口（[src/web.mjs](src/web.mjs)、[src/web/pages.html](src/web/pages.html)），支持在线修改 `rootPath`、`nasUrl`、`xHandle`、`sampleHours`、`webPort`、`webKey`、`chromePort`、`chromeProfile`（口令脱敏不回传，进行中任务会拦截需重启的保存）。
- 按改动范围自动分级：热更新项立即生效；修改 `webPort` / `webKey` 时自动平滑重启守护进程并跳转新地址；修改 `chromePort` / `chromeProfile` 时自动平滑重启服务与专用 Chrome。
- 未安装「麦田发布助手」商店插件时，在系统页展示轻提示与商店直达按钮。

### 3. 麦田工作台 Chrome 扩展（唯一窗口 + 首 Tab 锁死 + 侧边栏）
在 [extensions/maitian-workspace/](extensions/maitian-workspace/) 新增独立 MV3 扩展，与商店版「麦田发布助手」互补：
- **全局单主窗口 + 首 Tab 锁死**：主窗口 `index: 0` 永久固定麦田大屏（防关闭、防拖走、防取消固定、重复打开自动去重、从首 Tab 跳出域名自动转新 Tab 打开）；误开第二个普通窗口自动合并回主窗口（放行登录 `popup` 小窗）。同时在 [src/chrome-shim.mjs](src/chrome-shim.mjs) 加 `isProtectedUrl` 保护，防止自动化误关或误认领大屏 Tab。
- **主域自动归类 + 登录血统保持**：仅将麦田支持的创作者平台域名（按主域通配匹配如 `*.bilibili.com`、`*.douyin.com`、`*.xiaohongshu.com` 等，微信精确区分视频号与公众号）统一收进一个平台分组（有待发布时自动变橙色显示 `待发布(N)`），并按状态自动改写 Tab 标题（如 `🔴 登录 · B站`、`🟠 待发布 · 抖音`、`🟢 已发布 · 小红书`）。YouTube 等跨域跳转到 `accounts.google.com` 时保留原平台归属；跳到无关网页自动移出分组。
- **右侧 Side Panel 控制台**：支持一键回大屏、切换期数、点平台直接切/开对应 Tab、待发布平台一键标记「我已发布」、展开核对并一键复制标题 / 正文 / 标签。
- **大屏双向联动**：网页「系统 → 平台」与单期详情「等你点发布」行支持点击「切到标签页」直接跳转到已打开的平台 Tab。
- **交互式安装引导页**：新增 `/workspace-setup`（[src/workspace-page.mjs](src/workspace-page.mjs)），支持一键通过 CDP 打开 `chrome://extensions`、一键复制本地扩展路径、并实时检测扩展是否生效。

### 4. 分支与上游自动同步
- `main` 分支保持 100% 纯净镜像，所有改造集中在 `ibean` 分支（尽量通过独立模块与最小挂载实现，降低合并冲突）。
- 新增 [.github/workflows/sync-upstream.yml](.github/workflows/sync-upstream.yml)，每天定时通过 GitHub Sync Fork API 将上游 `main` 快进同步到本仓库 `main`；需要吸收上游更新时在 `ibean` 分支执行 `git merge origin/main` 即可。

---

## 快速使用

```bash
# 1. 一键启动（首次自动生成最小 config.json 并打开专用 Chrome 首 Tab）
./start.sh

# 2. 首次启用工作台扩展（仅需一次）
#    在「系统」页点「配置工作台扩展」（或访问 http://localhost:8787/workspace-setup）按引导加载 extensions/maitian-workspace

# 3. 运行全量测试
node --test --test-concurrency=1 tests/*.test.mjs
```

---

## License

本项目沿用原仓库的 [MIT License](LICENSE)（Copyright (c) 2026 麦当 mdldm），`ibean` 分支的定制修改同样以 MIT 协议开源。
