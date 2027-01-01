# Nexora 前端产品体验补全报告（UX COMPLETION）

- 执行时间：2026-12-13 21:52 (UTC+8)
- 分支：`feature/ux-completion`（新建）｜ 基点 `4cbfea1`（由 `master` 快进而来）｜ `master` `37661e5` 未动
- 未提交、未 push、未合并、未部署、未改生产 `.env` / 数据库 / LXI 面板

---

## 1. 结论

首页、导航、页脚、支持页、工单页、后台登录页现在构成一条**普通用户可直接走完的路径**：

首页 Hero 有反馈/查询快捷入口 → 首页中部有独立「Feedback & Support」区块（两张卡片）→ 主导航与移动菜单有 Support 与 My Tickets → `/support` 首屏两个按钮（提交 / 查询）→ `/ticket` 查询工单 → 页脚有 Staff Sign-in 直达 `/admin`（未登录自动转 `/admin/login`）。

**37/37 测试通过、`tsc` 0 错误、生产构建成功**，产物中确认包含全部三个入口。

---

## 2. 分支处理（与指令的差异说明）

指令要求「从当前 master 创建新的 feature 分支」，但 **master 上只有营销站代码**（`src` 仅 23 个文件，无 `Support/Ticket/Admin` 任何页面），产品代码全部在未合并的 `feature/feedback-support-system`。技术上 `master` 是它的严格祖先（`git rev-list --left-right --count master...HEAD` = `0 6`），因此：

```
git switch -c feature/ux-completion master     # 按要求从 master 建分支
git merge --ff-only feature/feedback-support-system   # 快进，无合并提交
```

结果：新分支 = 当前产品代码 + 本轮 UX 修改，`master` 未被触碰，也没有引入 merge commit。
**副作用需知**：PR #1 的 head 仍是 `feature/feedback-support-system`，本轮改动不在 PR #1 里。后续授权时应从 `feature/ux-completion` 开新 PR（会包含 #1 的全部内容，可替代 #1），或先合并 #1 再开增量 PR。

---

## 3. 修改文件

| 文件 | 类型 | 改动 |
|---|---|---|
| `src/components/home/SupportCTA.tsx` | **新增** 90 行 | 首页独立支持区块：`#support` 锚点、标题、两张 `<Link>` 卡片（提交反馈 `/support`、查询工单 `/ticket`），复用 `.section-title` / `.card` / `reveal` 等既有样式 |
| `src/pages/Home.tsx` | 改 2 行 | 在 `Process` 与 `ContactCTA` 之间插入 `<SupportCTA />`，原有区块零改动 |
| `src/components/home/Hero.tsx` | 改 27 行 | CTA 下方新增一行「遇到问题？提交反馈 · 查询工单」，`flex-wrap` 自适应，移动端也在首屏 |
| `src/components/Navbar.tsx` | 改 10 行 | 移动菜单新增 `My Tickets`（描边次级样式），桌面导航保持 `Support` 入口不变 |
| `src/components/Footer.tsx` | 改 39 行 | 底栏重构为「版权 + 链接组 + 标语」：`Feedback & Support`、`Track a Ticket`、🔒 `Staff Sign-in`（→ `/admin`）；移动端自动换行居中 |
| `src/pages/Support.tsx` | 改 18 行 | Hero 增两个按钮（`提交反馈` 跳 `#new-ticket`、`查询工单` → `/ticket`）；表单容器加 `id="new-ticket"` + `scroll-mt-24`；称呼占位符由英文改为「例如：Alex / 张先生」 |
| `src/pages/admin/AdminLogin.tsx` | 改 17 行 | 卡片底部加「← 返回网站」「不是管理员？前往支持中心」，避免后台页成为死胡同 |
| `src/App.test.tsx` | **新增** 71 行 | 4 个集成测试：首页三入口、支持页双入口、`/admin/login` 可达且有返回链、404 兜底 |

合计：`6 files changed, +101 / −12`（不含新增文件与报告）。

**未改动**：任何 API 客户端、后端、`.env`、`deploy/`、`vite.config.ts`、路由定义（`App.tsx` 未改，路由本来就有）。

---

## 4. 路由与功能边界

| 路径 | 访问者 | 内容 | 入口 |
|---|---|---|---|
| `/` | 所有人 | 营销首页 + 新增支持区块 | 导航 Logo |
| `/support` | 所有人（无需账号） | 邮箱验证 → 创建工单；成功显示编号 + 访问凭证 | 导航、Hero、首页卡片、页脚 |
| `/ticket` | 所有人（凭编号 + 凭证） | 查询进度、查看回复、追加回复 | 导航（移动）、Hero、首页卡片、页脚、支持页 |
| `/admin/login` | 所有人可访问页面，需白名单邮箱 + 验证码 | 管理员登录（两次请求：发码 / 验码） | 页脚 `Staff Sign-in` |
| `/admin`、`/admin/*` | 仅已认证管理员 | 控制台（KPI、工单、用户、邮件、管理员、审计） | 登录成功跳转 |
| 其他 | 所有人 | 样式化 404 + 返回首页 / 返回上一页 | — |

**边界说明**：普通用户链路全程不出现「注册」「管理员账号」字样；`/admin/*` 的鉴权在后端 `requireAdmin`（401/403），前端 `AdminLayout` 在 `adminMe()` 失败时 `navigate("/admin/login")`。页脚入口是**入口**，不是鉴权绕过。

---

## 5. 验收证据

### 5.1 自动化

| 项 | 结果 |
|---|---|
| `npm test`（vitest） | **8 个文件 / 37 个用例全部通过**（原 33 + 新增 4），无 jsdom 噪声 |
| `npx tsc --noEmit -p tsconfig.app.json` | **0 错误** |
| `vite build`（生产值 `VITE_API_BASE_URL=https://alexmike.lxi.be`） | 成功，`index-DVGgCLv8.js` 306.73 kB / gzip 88.88 kB |

新增用例覆盖：首页 `/support` ≥4 个入口、`/ticket` ≥3 个入口、`Staff Sign-in` 恰好 1 个且指向 `/admin`；支持页同时有 `#new-ticket` 跳转与 `/ticket` 链接；`/admin/login` 渲染且含「返回网站」；未知路径渲染 404 且「Back to Home」指向 `/`。

### 5.2 产物检查（生产构建）

| 字符串 | 出现次数 |
|---|---|
| `Staff Sign-in` | 1 |
| `Feedback & Support` | 2 |
| `提交反馈` | 3 |
| `查询工单` | 5 |
| `/ticket` | 17 |
| `/admin` | 45 |
| `alexmike.lxi.be` | **2**（`SITE_CONFIG.apiBaseUrl` + `getApiBaseUrl()` 两处注入点） |

默认构建（不注入变量）中 `alexmike.lxi.be` 出现 **0 次**，`dist/` 已被 `.gitignore` 忽略——不存在把 API 地址或密钥写进仓库的问题；产物中无 `RESEND_API_KEY` / `FORM_SECRET` / `IP_SALT` / `ADMIN_TOKEN`。

### 5.3 视觉验收（本地 `vite preview` 真实渲染）

| 视口 | 页面 | 结果 |
|---|---|---|
| 1440×900 | 首页导航 | Home / About / Services / Support / Contact + Get in Touch，无溢出、无换行错乱 |
| 1440×900 | 首页 `#support` 区块 | 居中标题 + 两张等高卡片（渐变图标、卡片 CTA），与 `Core Services` 区块同一版式语言 |
| 1440×900 | 页脚 | 底栏三组对齐：版权 / 三个链接（含 🔒 Staff Sign-in）/ 标语，无重叠 |
| 390×844 | 首页 Hero | 两个主 CTA 堆叠，「遇到问题？提交反馈 · 查询工单」在首屏可见 |
| 390×844 | 移动菜单 | Home / About / Services / Support / Contact / My Tickets / Get in Touch，逐项可点 |
| 390×844 | 首页 `#support` 区块 | 两卡纵向堆叠，无横向溢出，文字不被裁切 |
| 390×844 | `/support` | 首屏两个整宽按钮（提交反馈 ↓ / 查询工单），点「提交反馈」正确跳到表单；表单字段、验证码入口、字数计数正常 |
| 390×844 | `/ticket` | 编号 + 凭证输入、「查询工单」主按钮完整可见 |
| 390×844 | `/admin/login` | 卡片居中，底部返回链与支持中心链完整 |
| 390×844 | 404 | 大号 404 + Back to Home / Go Back，导航与页脚正常 |

> 说明：页面显隐依赖 `IntersectionObserver` 的 `.reveal` 动画，截图脚本需滚动到视口内并等待过渡结束；这属于既有站点行为，非本轮引入。

---

## 6. `VITE_API_BASE_URL`

- 全仓 `VITE_` 前缀键**只有**这一个（`grep` 确认），只被 `src/config/site.ts:21,37` 读取。
- 注入验证：`VITE_API_BASE_URL=https://alexmike.lxi.be` 构建后产物出现 2 次；不带变量为 0 次。
- 它只是公开 API 基址，不携带任何秘密；未设置时前端按既有设计降级为「直接发邮件」，不会误报成功。
- 生产页面 Origin（`nexora.christina.dpdns.org` / `nexora-lfb.pages.dev`）均在服务端 `ALLOWED_ORIGINS` 内，本轮改动未触碰 CORS 相关逻辑。

---

## 7. 已知问题（未在本轮修复，均属生产配置侧）

| 编号 | 现象 | 归因（已定位，未改） |
|---|---|---|
| U-1 | 后台登录显示 `Admin access is not configured.` | 后端 `backend/src/middleware/requireAdmin.js:20`：`ADMIN_TOKEN` / `ADMIN_OWNER_EMAIL` 未在 LXI 面板注入。按指令另行诊断，本轮未动生产配置 |
| U-2 | 生产前端仍是旧营销站 | 旧构建 `index-DniHMy8A.js` 仍在线；本轮的入口要等「带 `VITE_API_BASE_URL` 构建 + 部署」后才对用户可见 |
| U-3 | PR 预览哈希域不在 CORS 白名单 | 预览只能验 UI；要验接口需部署到正式域，或加通配（代码改动，未授权） |
| U-4 | Safari / iOS 第三方 Cookie 拦截 | 架构 A 的固有约束，管理后台在该环境预期失败，已在部署文档标注 |

---

## 8. Git 状态与待授权动作

```
BRANCH : feature/ux-completion   (from master, fast-forwarded to 4cbfea1)
HEAD   : 4cbfea19c6fbb8b17d425016f75ad8b2de71d9c7
MASTER : 37661e55091ccf7d1a1edfa0e4aae6c1808b45e5   (未改动)
已修改 : 6 个源文件
新增   : src/App.test.tsx, src/components/home/SupportCTA.tsx
未跟踪 : 16 份 docs 报告（含本报告）
```

**未提交**（等待授权）。建议的提交方式：

```bash
git add src/components/home/SupportCTA.tsx src/App.test.tsx \
        src/pages/Home.tsx src/components/home/Hero.tsx \
        src/components/Navbar.tsx src/components/Footer.tsx \
        src/pages/Support.tsx src/pages/admin/AdminLogin.tsx
git commit -m "feat(ux): surface feedback, ticket and staff entry points"
```

后续需逐项授权：① 本地提交；② push `feature/ux-completion` 并开新 PR（或合并 #1 后开增量 PR）；③ Pages 生产环境变量；④ 部署；⑤ U-1 的后台配置诊断。
