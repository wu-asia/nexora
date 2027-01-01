# NEXORA — G3 UX 页面与导航提交前检查

- 检查时间：2026-12-15 10:53–11:00（UTC+8）
- 基线：分支 `feature/ux-completion`，HEAD `c510800`（Migration 005 独立提交）
- 依据：`docs/NEXORA_POST_005_WORKTREE_AUDIT.md` §3 G3 段落
- 方式：**只读**。未修改任何项目文件、未暂存/提交/推送、未操作数据库、未访问生产。验证用临时 worktree（`nexora-g3-sim`）已清除，主工作区保持 `M=34 / ??=32 / staged=0`，`dev.db` 指纹 `c718871d…` 不变。

## 0. 结论：**PARTIAL**

G3 的 **5 个源文件**（`SupportCTA.tsx`、`Navbar.tsx`、`Footer.tsx`、`Hero.tsx`、`Home.tsx`）是干净的 UX 改动，`tsc` 0 错误、依赖闭包全为 HEAD 已提交模块，**可独立提交**。

但第 6 个文件 `src/App.test.tsx` 中有 **2 个用例依赖尚未提交的 G2 英文化文案**。若六文件作为一个整体独立提交，这 2 个用例会失败（实测 2 failed / 2 passed）。因此「G3 六文件整体」**不满足独立提交条件**，需要把 `App.test.tsx` 移出 G3、并入英文化提交组后，G3 才可提交。

这是对上游审计报告 §3「G3 边界最干净，可优先提交」判断的修正：源文件部分判断成立，测试文件部分不成立。

---

## 1. G3 六个文件完整清单与变更目的

| # | 文件 | 状态 | 变更目的 |
|---|---|---|---|
| 1 | `src/components/home/SupportCTA.tsx` | 新（73 行） | 首页新增反馈 CTA 区：两张卡片分别指向 `/support`（提交）与 `/ticket`（查件），明确「无需账号」，底部指向页脚 staff 入口 |
| 2 | `src/components/Navbar.tsx` | M（+9） | 移动端抽屉新增 `/ticket` →「My Tickets」入口（带 `Search` 图标，点击后关闭抽屉） |
| 3 | `src/components/Footer.tsx` | M（+28/−1） | 页脚底部新增 `<nav aria-label="Support and staff links">`，含 `/support`、`/ticket`、`/admin` 三个链接与 `Lock` 图标；桌面/移动响应式排布 |
| 4 | `src/components/home/Hero.tsx` | M（+27） | Hero 行动按钮下新增常显的 support 快捷链接（`/support`、`/ticket`），注释说明移动端无需滚动即可见 |
| 5 | `src/pages/Home.tsx` | M（+2） | 在 `<Process />` 与 `<ContactCTA />` 之间挂载 `<SupportCTA />` |
| 6 | `src/App.test.tsx` | 新（76 行） | 端到端入口测试：首页入口数量、support 页双入口、staff 登录页返回链接、未知路由 404 布局 |

六文件合计：4 改 +2 新，diff 为纯新增入口/导航/测试，无任何删除既有功能。

## 2. 对其他分组的依赖

### 5 个源文件：无跨组依赖

在临时 worktree 中以 `HEAD(c510800) + 仅 5 个源文件` 模拟独立提交态：

- `tsc -b --noEmit`：**0 错误**
- 依赖闭包全部为 HEAD 已提交模块：`react` / `react-router-dom` / `lucide-react` / `../config/site` / `../hooks/useScrollReveal` / `../hooks/useScrollReveal` 及各 home 组件。
- 未引用任何 G1（密码登录）、G2（英文化）或 G7（用户名规则）的新增符号/文案。
- 未提供、未消费 `username` / `password` / `adminPasswordLogin` / `credentials` 等符号。

### `App.test.tsx`：**3 个断言依赖 G2 未提交改动**

| 用例 | 依赖文案 | 来源文件 | 该来源在 HEAD 的状态 |
|---|---|---|---|
| `offers both submit and lookup entries on the support page` | heading `Create a ticket`、链接 `#new-ticket` | `src/pages/Support.tsx` | 中文「需要帮助？提交一张工单。」，无英文标题、无 `#new-ticket` |
| `serves the staff sign-in page with a way back to the site` | heading `Support admin console`、链接 `Back to the website` | `src/pages/admin/AdminLogin.tsx` | 中文「客服管理后台」，无「Back to the website」链接 |
| `puts feedback, ticket and staff entries on the home page` | `Need help` 标题、`/support`≥4、`/ticket`≥3、`/admin` staff 链接 | G3 自身 + `NotFound`/`Home` | 由 G3 五文件提供，无跨组依赖 |
| `keeps unknown routes on the styled 404` | `Page not found.`、`back to home` | `src/pages/NotFound.tsx` | 该文件未在改动清单，HEAD 已是此英文文案，无依赖 |

**关键**：`App.test.tsx` 的 4 个用例中，2 个（support 页、staff 登录页）实际测试的是 G2 英文化 + G1 登录页结构，而非 G3 导航本身。它们只有在 G2/G1 前端改动已提交后才成立。

### 是否混入 G1 / G2 / G7 功能

- 5 个源文件：**未混入**。diff 全部是路由链接、图标导入、响应式 class、CTA 文案（英文，但为全新内容而非替换中文，故不属 G2 的「中→英」改动）。
- `App.test.tsx`：**混入了 G2 的验证职责**（见上表 2 个用例）。这是唯一的功能越界。

## 3. 测试与验证结果

| 场景 | 命令 | 结果 |
|---|---|---|
| 当前工作区（全改动共存） | `npx vitest run src/App.test.tsx` | **4 / 4 通过** |
| 模拟「六文件独立提交」 | 临时 worktree：`HEAD + 六文件`，`node vitest run src/App.test.tsx` | **2 failed / 2 passed** ❌ |
| 模拟态失败详情 | 同上 | `Unable to find heading /Create a ticket/`、`Unable to find heading /Support admin console/` |
| 模拟「仅 5 源文件提交」 | 临时 worktree：`HEAD + 5 源文件`，`tsc -b --noEmit` | **0 错误** ✅ |
| 全量基线（主工作区） | 后端 `npm test` / 前端 `npx vitest run` / `tsc` | 398/398、57/57、0 错误（上一轮审计结果，本轮未重复全量） |

> React Router 的 2 条 Future Flag 警告为框架升级提示，非失败，与主工作区一致。

## 4. 桌面与移动端已知问题

静态核对响应式实现，未发现新增缺陷：

- **Navbar**：`/ticket` 入口位于移动抽屉内，`onClick` 关闭抽屉；桌面主导航未改动（HEAD 中 `/support`、`/ticket` 本就不在主导航，由 Hero/Footer 承担，设计一致）。
- **Footer**：`flex-col` → `md:flex-row`、`flex-wrap` + `gap-y-2`，窄屏可换行；分隔线 `hidden sm:block`；`tagline` 在 `md` 以下隐藏以避免拥挤。
- **Hero**：`flex-wrap` + `justify-center`，窄屏换行；`reveal` class 依赖 `IntersectionObserver`，此前 UX 验收用 CDP 截图时需 `scrollIntoView` + 等待 ≥2.6s，属**测试脚本约束**，非页面缺陷。
- **SupportCTA**：`grid` → `md:grid-cols-2`，两卡在窄屏纵向堆叠；`scroll-mt-20` 保证锚点跳转不被固定导航遮挡。
- **无障碍**：Footer `<nav aria-label>`、Hero 分隔点 `aria-hidden`、CTA 卡为语义 `<Link>`，均正常。
- 本轮未启动浏览器做真实视口截图（禁止修改文件/操作环境），移动端结论基于 class 静态分析，标记为「静态检查通过，未做真机复验」。

## 5. 是否适合独立提交

| 方案 | 判定 | 说明 |
|---|---|---|
| 六文件一起提交 | ❌ **不适合** | `App.test.tsx` 2/4 用例依赖未提交的 G2 文案，提交后测试红 |
| 仅 5 源文件提交 | ✅ **适合** | `tsc` 0 错误、无跨组依赖、纯 UX 增量 |
| `App.test.tsx` 随 G2 一起提交 | ✅ **推荐** | 其 2 个跨组用例在 G2 落地后自然成立；建议同时调整其中「首页入口」用例——若 G3 先提交则该用例已可运行，可保留在 G2 中一并测试 |

## 6. 建议 commit message

**若采用推荐方案（G3 提交 5 个源文件）：**

```
feat(web): surface support and staff entry points

- add a home-page support CTA with submit and lookup destinations
- add ticket lookup links to the mobile nav, hero and footer
- add a staff sign-in link to the footer
- keep the admin console entry discoverable but unobtrusive
```

**`App.test.tsx` 建议并入英文化提交（G2），message 中可注明：**

```
test(web): cover public entry points and English UI copy

- add App-level routing coverage for home/support/admin-login/404
- assert English copy introduced by the UI localisation
```

## 7. 仍需人工决策

1. **是否接受把 `App.test.tsx` 从 G3 移到 G2**（本报告推荐）；若坚持六文件同批，则需先提交 G2 前端改动，使 G3 成为「G2 之后」的提交——这与审计报告建议的提交顺序相反，但同样可行。
2. 是否需要本轮补做移动端真机/浏览器视口截图验收（本轮仅静态检查）。
3. `App.test.tsx` 若拆到 G2，其中「首页入口」用例会在 G3 未提交时依赖 SupportCTA 等文件——请确认 G2 提交时 G3 已先行提交，或该用例随 G3 一起提交、另两个用例随 G2 提交（后者需要按 hunk 拆测试文件，不推荐）。

---

检查结束。未修改任何项目文件、未暂存/提交/推送、未操作数据库、未访问生产。临时 worktree 已清除，主工作区保持原状。等待进一步授权。
