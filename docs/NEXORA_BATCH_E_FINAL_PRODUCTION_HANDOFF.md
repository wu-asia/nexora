# Nexora — BATCH E 最终架构选型与生产交付准备

- 执行时间：2026-12-16 19:00–19:20（UTC+8）
- 分支：`feature/ux-completion`；HEAD：`e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（本轮未提交）
- 性质：**交付准备，不是生产部署**。本轮仅编写决策与手册文档，未 push / merge / commit、未部署或访问生产、未修改生产数据库或执行迁移、未改 Cloudflare / Resend / LXI 正式配置、未购买或注册任何服务、未读取或打印任何真实密钥、未修改两个既有源码文件、未删除/覆盖/整理任何旧报告或 daily log、未修改 `backend/data/dev.db`。
- 证据分级（沿用 BATCH D）：`[V]` 有真实测试输出或既有报告证实；`[I]` 强推断；`[U]` 未验证（需人工/面板/官方确认）。**凡平台能力无工单书面回复或实测支撑者一律标 `[U]`，不写成平台保证或 SLA。**
- 一句话结论：**READY WITH CONDITIONS**。代码与自动化层面已就绪；生产上线仍受「官方能力确认 + 平台选型 + 域名/密钥/迁移/部署授权 + 真机与真实邮件验收」条件约束，详见 §7。

---

## 0. 执行前检查（§二）

如发现基线变化即应停止。本轮核对结果**全部与 BATCH D 停止点一致**，无变化，故继续执行。

| 检查项 | 实测值 | 判定 |
|---|---|---|
| 分支 | `feature/ux-completion` | ✅ 一致 |
| HEAD | `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f` | ✅ 一致 |
| staged | 0 | ✅ 一致 |
| modified | 2（`src/api/admin.ts`、`src/api/admin.test.ts`） | ✅ 一致 |
| untracked | 35（35 份既有报告，含 BATCH B/C/D；生成本报告后为 36） | ✅ 一致 |
| BATCH B 两个源码修改 | `adminMe()` 指向 `/api/admin/console/me`（`admin.ts` 第 232 行）；回归用例 `restores the console from the endpoint that carries permissions`（`admin.test.ts` 第 77 行）存在；diff = 2 文件 / 31 插入 / 1 删除 | ✅ 仍在，未改 |
| `.workbuddy/memory/2026-12-16.md` | 2055 字节，mtime `2026-12-16 16:54:26.937123400 +0800`；位于工作树内、被 `.gitignore:60:.workbuddy/` 忽略、未跟踪、不出现在 `git status` | ✅ 未修改 |
| `backend/data/dev.db` | sha256 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`，size 212992，mtime `2026-12-14 09:23:22.966664800 +0800` | ✅ 与历次基线一致 |

**已阅读的 A–D 报告**：本轮完整读取 `NEXORA_BATCH_B_INTEGRATION_ACCEPTANCE.md`、`NEXORA_BATCH_C_SECURITY_DATABASE_AUDIT.md`、`NEXORA_BATCH_D_HOSTING_DEPLOYMENT_ASSESSMENT.md`；A 阶段对应 `NEXORA_FINAL_DELIVERY_BASELINE_AUDIT.md`（Phase A 基线）与 `NEXORA_FINAL_RELEASE_PREPARATION_REPORT.md`（上线准备），并检索引用 `NEXORA_FINAL_SPRINT_REPORT.md`、`NEXORA_LXI_PHASE4_1_BATCH41A_REPORT.md` 的 env 修正细节。**未重复**已有充分证据的测试与审计。

---

## 1. 最终推荐架构及理由（§三 / §八.1）

### 1.1 三方案对比

| 维度 | A. LXI Managed Website / Node Runtime 承载 Express + SQLite | B. Cloudflare Pages 前端 + 独立持久 Node 托管承载 Express | C. 独立 VPS 全栈承载 Express（+ 静态站） |
|---|---|---|---|
| Node 进程持久性/自动重启 | `[V]` 有流量常驻、空闲挂起可唤醒；`[U]` 无 7×24/SLA 承诺，冷启动时长未确认 | `[I]` 可控常驻（systemd/托管进程），可配自动重启；具体平台 SLA 待选型确认 `[U]` | `[I]` 可控常驻 + systemd `Restart=always`（`deploy/nexora-api.service` 草案已备）；平台级挂起不受进程重启保护 |
| SQLite 持久化/备份恢复 | `[U]` 跨休眠/重启的持久性未实测、无官方说明；备份脚本在该路径未实测 | `[I]` 自有持久盘可控；备份/恢复可实测 | `[I]` 自有持久盘可控；`deploy/backup.py` + `restore.sh` 草案已备，须实测 |
| HTTPS/反代/Cookie | `[V]` Apache 前置 + HSTS 已就绪；`[U]` XFF/ProxyPass 未闭合（P1-1） | `[I]` CF 前置 HTTPS + 后端反代；跨站 Cookie 仍为 `None;Secure`（同 A） | `[I]` 需自配反代 + 证书；可做成同源以规避第三方 Cookie |
| Resend 出站邮件 | `[U]` Managed Runtime 出站/Resend 连通从未实测（最大未知） | `[I]` 常驻环境出站可控，可实测 | `[I]` 出站可控；草案已考虑代理 CA（`nexora-api.service`），待实测 |
| 环境变量管理 | `[V]` 面板注入 + `.env`；无密钥管理服务证据 `[U]`；空串遮蔽陷阱（BATCH41A） | `[I]` 平台 env 面板或 secrets 文件 | `[I]` `EnvironmentFile` 权限 600 的 secrets 文件（草案） |
| 资源限制 | `[U]` Free 档内存/CPU/并发/休眠阈值无实测或承诺 | `[I]` 取决于所选平台档位，待选型 | `[I]` 取决于 VPS 规格，可监控 |
| 运维复杂度 | 低（面板托管），但 env/Apache/休眠问题需人工配合、官方支持不确定 | 中（跨两个平台 + 跨站配置） | 中高（服务器/进程/证书/备份全自维） |
| 成本 | 免费档，成本 0；限制多、无 SLA | Pages 免费 + Node 托管可能付费（本轮不购买/不注册） | VPS 通常付费（本轮不购买/不注册） |
| 迁移难度 | 已在 LXI 有测试副本，A′ 仅增量 env 修正 | 中：应用与 DB 迁至新环境；双驱动 + 迁移脚本使数据可移植 | 中：同 B，且需自建反代/证书/备份 |

### 1.2 推荐结论

**推荐方案 B 为主、方案 C 为同等可行的自托管替代、方案 A′（现状 + env 修正）仅作过渡/演示。**

1. **生产可用性优先选 B**：后端功能/安全已由 BATCH B/C 验证全绿，且双驱动适配层 + 迁移 001–005 使应用在 Node 24 / SQLite 环境可移植（P4/InstaBox 已有先例 `[V]`）。Cloudflare Pages 继续托管前端，独立常驻 Node 平台承载 Express，可规避 A 的休眠与出站不确定性。
2. **C 是 B 的等价替代**：若需完全控制（同源 Cookie、自管备份、固定资源），VPS + `deploy/` 已有 systemd / 备份 / 恢复 / smoke-test 草案，是可行路径；代价是运维复杂度与成本。若目标是**彻底解决 Safari/iOS 第三方 Cookie 不可用**，C 或 B 中采用**同源反代**（前端与 API 同域）是唯一方向，属架构变更，需单独评估（BATCH D §9.3、BATCH40 结论）。
3. **不建议把 LXI 免费档作为唯一生产后端**：除非在宣称可用前完成 BATCH D §9.2 的四项（env 修正 + Apache/XFF 只读核验 + 跨休眠持久化实测 + Resend 出站实测），任一失败即不具备生产承载条件。
4. 本轮**未注册、未购买、未部署**任何平台资源；选型与资源准备属 §6 用户手动事项。

---

## 2. 已确认事实与未验证假设（§八.2）

### 2.1 已确认事实 `[V]`

- **代码与测试**：前端 61/61、后端 403/403、TypeScript 0 错误、生产构建成功（BATCH B/C）；BATCH B 修复（B-1）经 BATCH C 四维度复核，无权限扩大/CSRF 缺失/Session 行为改变。
- **迁移**：001–005 显式有序、`user_version` 事务保护、幂等；005 `COLLATE NOCASE` 唯一索引 + 只读 precheck；v1/v3→v5 升级、未来版本守卫拒绝、失败事务回滚均经临时库实测（BATCH C）。
- **LXI 实测能力**：Node 24 环境（v24.22.3）、Express 监听平台注入 `PORT=8000`、公网 `/health` 返回 Node JSON + `Server: Apache` + HSTS、空闲挂起为 systemd 正常去激活（非崩溃）、应用目录可写、双驱动适配层解决 better-sqlite3 安装阻塞。
- **跨域与 Cookie 现状**：前端域（`nexora.christina.dpdns.org` / `*.pages.dev`）与 API 域（`alexmike.lxi.be`）为不同可注册域 → cross-site；生产 `ALLOWED_ORIGINS` 生效含 `localhost:5173`（P2），`PUBLIC_ORIGIN` 曾为 `http://localhost`（P2）；BATCH38-B1 P1-2 记录 `ADMIN_COOKIE_SAMESITE=Lax` 与跨站架构不符。
- **配置校验行为**：`IP_SALT`/`FORM_SECRET` 生产拒占位符、最短 16 字符；`ADMIN_COOKIE_SAMESITE` 无枚举校验/无大小写规范化（须写 `None`，小写 `none` 静默回退 `Lax`）；`ADMIN_COOKIE_SECURE` 用 `bool()`，拼错如 `ture` 静默为 false；面板 env 空串会遮蔽 `.env` 值（`optional()` 回落代码默认）。均见 BATCH41A。
- **部署脚本草案存在**：`deploy/` 下 `nexora-api.service`、`backup.py`、`restore.sh`、`smoke-test.sh`、`nexora-backup.service/timer`、`env.production.example`、`README.md`，均为"未部署、未执行"的配置草案。

### 2.2 未验证假设 `[U]`（需人工/官方/真机确认，不得写成保证）

- LXI 官方**至今无支持工单书面回复**：常驻 SLA、能否关闭休眠、冷启动上限、应用目录跨重启持久化、Managed Runtime 出站/Resend 连通、Apache XFF 策略、免费档资源配额。
- SQLite 跨休眠/重启持久化、WAL 在 LXI 文件系统的 checkpoint/备份行为。
- `api.resend.com` 在 Managed Runtime 内的连通性与真实发信端到端。
- 跨站 Cookie 在正式域的实际行为：Chrome/Edge 桌面（须真机）、Safari/iOS（已知第三方 Cookie 被拦截 → 明确不可用）、CF Pages 预览哈希域不在白名单。
- 多实例共享单库写竞争、`synchronous=NORMAL` 断电丢末几个事务（已知取舍）。
- 最终托管平台选型、域名/DNS、生产密钥、生产库迁移 005 冲突预检、正式部署授权——**一律假设用户尚未完成**（§6）。

### 2.3 术语校正（本轮发现）

- 用户清单中的 `SESSION_SECRET` 在本仓库**不存在**（全仓 `grep` 零命中）。实际会话安全输入为 `IP_SALT`、`FORM_SECRET`（密钥校验见 `config/index.js:166-167`）；管理员会话 token 仅以 SHA-256 存 DB、Cookie 为不透明随机串，并非由某个 `SESSION_SECRET` 派生。§3 按**实际变量**列举，避免按不存在的键配置导致误配。此项为文档口径校正，非代码缺陷。

---

## 3. 完整生产配置清单（§四）

**原则：仅列变量名、用途与配置要求，不输出任何真实值/密钥。** 变量名取自 `backend/.env.example` 与 `deploy/env.production.example`（本轮只读键名）。

### 3.1 安全密钥（生产强制校验）

| 变量 | 用途 | 配置要求 |
|---|---|---|
| `IP_SALT` | 访客/管理员验证码哈希盐 | 必填，≥16 字符，生产禁占位符；经 env 注入，不入 Git/日志 |
| `FORM_SECRET` | 工单表单 token HMAC 密钥 | 必填，≥16 字符，生产禁占位符 |
| `NODE_ENV` | 环境开关 | `production`（触发占位符拒绝、`Secure` Cookie 等行为） |
| `ADMIN_TOKEN` / `ADMIN_TOKEN_ENABLED` | 应急 bearer 通道 | 建议生产关闭（`ADMIN_TOKEN_ENABLED=false`）；若启用须独立强随机值 |

> 会话安全靠上述盐/密钥 + 服务端随机 token + DB 内 SHA-256 存储实现；**没有** `SESSION_SECRET` 这个键（§2.3）。

### 3.2 域名 / CORS / CSRF / Cookie（跨站架构重点）

| 变量 | 用途 | 配置要求 |
|---|---|---|
| `PUBLIC_ORIGIN` | 站点对外权威 Origin；进入 admin CSRF 的 Origin 允许集；`/api/feedback/types` 的 `site.publicOrigin`；邮件元数据链接 | 设为**正式前端域**（如 `https://nexora.christina.dpdns.org`），去尾斜杠；**不进 CORS 白名单**。改后 `http://localhost` 移出 CSRF 集（预期收紧） |
| `ALLOWED_ORIGINS` | CORS 白名单（与硬编码生产域取并集）+ admin CSRF Origin 集 | 显式写两个正式域（custom + `*.pages.dev`）。注意：并集中 builtin 已含两正式域，净效果是**移除 `localhost:5173`**；空串会回落代码默认（遮蔽陷阱） |
| `ADMIN_COOKIE_SAMESITE` | `Set-Cookie` 的 `SameSite` | 跨站直连架构（A/A′/B/C 非同源）**必须为 `None`（大写 N）**；小写 `none` 静默回退 `Lax` → 跨站失效。同源反代架构才改 `Lax` |
| `ADMIN_COOKIE_SECURE` | 是否追加 `Secure` | 必须与 `None` 同时为 true；`bool()` 仅认 `1/true/yes/on`，拼错静默 false；须经 HTTPS 访问，纯 HTTP 下 Cookie 不下发 |
| `ADMIN_COOKIE_NAME` | Cookie 名 | 默认 `nexora_admin`；`Path=/api/admin`、`HttpOnly` 由代码固定 |

**CSRF 机制**（代码层，非 env）：Cookie 写操作需 `X-CSRF-Token` + Origin 在允许集（`ALLOWED_ORIGINS ∪ PUBLIC_ORIGIN`）；`requireJsonBody` 拒非 JSON 的 POST/PATCH/PUT；GET/HEAD/OPTIONS 为安全方法。

**Cloudflare Pages ↔ 独立 API 跨站专项审查**：
- **Origin 关系**：前端与 API 为不同可注册域 → 浏览器判定 cross-site；`credentials:"include"` + `SameSite=None; Secure` 才携带 Cookie。
- **CSRF**：Origin 校验覆盖两正式域；CF 预览哈希域不在白名单 → 预览环境管理后台不可用（若预览不调 API 则仅 INFO）。
- **Safari/iOS**：ITP 默认拦截第三方 Cookie，`SameSite=None` 无效 → **管理后台在 Safari/iOS 明确不可用**（已知产品约束，非缺陷）。`Partitioned`（CHIPS）在 Safari 26.2 有已知缺陷，不能作为保证。要全平台须转同源反代架构（属架构变更，需单独授权评估）。
- **Chrome/Edge 桌面**：`None;Secure` 下理论可用，但须真机验收；关闭第三方 Cookie 时表现为"登录成功、随后 401"。
- **HTTPS**：公网入口 HTTPS（Apache/CF 前置 + HSTS）；若用 `http://` 访问 API，`Secure` Cookie 不下发 → 登录无效。

### 3.3 数据库 / 迁移

| 变量 | 用途 | 配置要求 |
|---|---|---|
| `DB_PATH` | SQLite 文件路径 | 生产**显式绝对路径**，统一三处默认值；位于 public_html 外、运行用户可写；确保 WAL/SHM 侧文件不被清理 |
| `DB_DRIVER` | 驱动选择 | `auto` 或 `node:sqlite`（Node 24 内置，规避原生编译）；安装建议 `npm ci --ignore-scripts` 或重生成官方 registry 的 lockfile |

迁移由启动自动执行（001–005，`user_version` 事务保护）；生产库执行 005 前**必须先做 username 大小写冲突只读预检**（本轮禁止执行）。可用 `npm run db:init`（应用迁移）/`npm run db:check`（+ 完整性/外键/表校验）；`/health` 返回 `schema: ok|outdated`、`schemaVersion`，版本高于构建时拒绝启动。

### 3.4 邮件（Resend）

| 变量 | 用途 | 配置要求 |
|---|---|---|
| `RESEND_API_KEY` | 发信密钥 | 必填（发信），经 env 注入，不入 Git/日志；当前 key 为 send-only |
| `RESEND_FROM_EMAIL` | 发件地址 | 必填，须为 Resend 已验证域 |
| `RESEND_API_BASE_URL` | API 基址 | 默认官方；如需代理/测试端点按需设 |
| `RESEND_TIMEOUT_MS` | 请求超时 | 有合理默认，按网络调整 |

发信相关：`EMAIL_CODE_LENGTH`(6)、`EMAIL_CODE_TTL_SECONDS`(600)、`EMAIL_CODE_MAX_ATTEMPTS`(5)、`EMAIL_CODE_DAILY_LIMIT`(3)、`EMAIL_CODE_RESEND_COOLDOWN_SECONDS`(300)、`EMAIL_PROOF_TTL_SECONDS`、`EMAIL_SEND_RATE_LIMIT_*` / `EMAIL_VERIFY_RATE_LIMIT_*`。生产前**先验证到 `api.resend.com` 的出站连通**，再谈真实发信。

### 3.5 会话 / 管理员 / 限流 / 其他

| 组 | 变量（节选） | 配置要求 |
|---|---|---|
| 会话 | `ADMIN_SESSION_TTL_SECONDS`、`ADMIN_SESSION_MAX_TTL_SECONDS`、`ADMIN_OWNER_EMAIL` | 有合理默认；owner 邮箱须与初始化账号一致 |
| 管理验证码 | `ADMIN_CODE_TTL_SECONDS`、`ADMIN_CODE_MAX_ATTEMPTS`、`ADMIN_CODE_RESEND_COOLDOWN_SECONDS` | 有默认 |
| 登录限流 | `LOGIN_MAX_ATTEMPTS_PER_IP/USER`、`LOGIN_IP/USER_WINDOW_SECONDS` | 有默认 |
| 反馈/查询限流 | `FEEDBACK_RATE_LIMIT_*`、`LOOKUP_RATE_LIMIT_*`、`RATE_LIMIT_*`、`BODY_LIMIT`(64kb) | 有默认；`BODY_LIMIT` 须与反代 `LimitRequestBody` 协调 |
| 表单时效 | `MAX_FORM_AGE_SECONDS`、`MIN_SUBMIT_SECONDS` | 有默认 |
| 日志 | `LOG_LEVEL` | 生产建议 `info`/`warn`；日志不得包含密钥 |

### 3.6 前端构建期（Cloudflare Pages 面板）

| 设置项 | 值/要求 |
|---|---|
| `VITE_API_BASE_URL` | 构建期注入 API 基址（跨站架构：`https://<api域>`，如 `https://alexmike.lxi.be`）；空值时表单降级"直接发邮件"。仅构建期、不携带密钥；线上旧包无 `/api/*`，新代码须重新构建发布 |
| `NODE_VERSION` | 显式设 `20`（Pages 不读 `.nvmrc`） |
| 构建命令 / 输出 | `npm run build` / `dist`；SPA 路由由 `public/_redirects` 保证 |
| 生产分支 | 按团队约定；PR 未合并前不要指向未合并分支 |

---

## 4. 部署及回滚手册（§八.4）

> 本节为**待授权执行的手册**，本轮未执行任何一步。`deploy/` 下脚本均为"配置草案，未部署、未执行"。

### 4.1 部署顺序（以方案 B/C 常驻 Node 为例）

1. **前置授权与准备**：确认 §6 全部人工事项已完成（平台选型、域名/DNS、密钥、迁移授权、部署授权）。
2. **环境注入**：按 §3 配置 env（ secrets 文件权限 600 / 平台 secrets 面板），核对无占位符、无空串遮蔽、`SameSite=None` 大写、`Secure=true`。
3. **数据库**：设 `DB_PATH` 绝对路径 → 生产库 005 冲突预检（只读）→ `npm run db:check`（或启动自动迁移）→ 确认 `/health` 返回 `schema:ok`、`schemaVersion=5`。
4. **管理员初始化**：在目标库执行 `npm run admin:password -- <email>`；密码来自 `NEXORA_ADMIN_PASSWORD` env 或交互式提示，**不入 argv、不明文存储、不写入任何报告/日志**。
5. **启动服务**：方案 C 用 `systemctl --user daemon-reload && systemctl --user enable --now nexora-api.service`（草案）；方案 B 按平台启动方式。`Restart=always` 仅处理进程崩溃，无法对抗平台级挂起。
6. **前端**：CF Pages 面板设 `VITE_API_BASE_URL` + `NODE_VERSION=20` → 部署 → 校验入口脚本哈希已变、`grep -c <api域>` ≥1（确认变量已注入）。
7. **连通与发信**：验证出站到 `api.resend.com` → 授权后跑 `deploy/smoke-test.sh`（`API_BASE` + 可选 `TEST_EMAIL`，交互输入 `yes` 才发信，非交互一律 ABORT/SKIP）。
8. **验收**：按 §5 清单逐项验证；Chrome/Edge 桌面真机确认 Cookie 为 `SameSite=None; Secure; HttpOnly; Path=/api/admin` 且写操作 200。

### 4.2 回滚手册

| 场景 | 回滚动作 | 判定/注意 |
|---|---|---|
| 前端部署后异常 | CF Pages → Deployments → 上一版 `Rollback` | 秒级，**不改 DNS、不动后端** |
| env 修正后异常 | 改前已备份 env → 恢复旧 env → 重启 → 只读复验 | BATCH41 env 修正须"改前备份、改后只读验收" |
| 数据库损坏/迁移失败 | `deploy/restore.sh <backup.db>`：停服 → **先备份当前库（含 WAL 侧文件）** → 校验选定备份 → 恢复到临时路径并 `db:check` → 原子替换 → 启动 → `/health` → 人工抽查 | 强制顺序，绝不覆盖未备份的现有库；可恢复版本窗口 `user_version` 4–5（4 启动时会迁移到 5） |
| 后端新版本异常 | 切回上一版本构建 + 已验证 DB 快照；`db:check` 通过后再对外 | 版本高于代码时拒绝启动，避免新库被旧代码破坏性打开 |
| 平台级休眠/冷启动导致首包慢 | 属已知约束，**非崩溃**；不可用保活规避（既定要求）；必要时按 §1 升级到常驻平台 | 前端超时与冷启动提示已考虑 |

**备份策略**：`deploy/backup.py` 用 SQLite 在线备份 API 做一致性快照（`data-<UTC时间戳>.db`），配合 `nexora-backup.service/timer` 定时；生产前须在目标路径实测备份/恢复演练（§5.12）。

---

## 5. 上线验收测试清单（§五）

分类：**[A]** 自动化测试 / **[I]** 隔离环境实测 / **[M]** 必须人工或生产环境验证。本轮**未执行**任何与生产相关的项；下表是待执行清单。基线自动化结果见 §2.1（BATCH B/C 实测）。

| # | 项目 | 分类 | 判定标准 | 本轮状态 |
|---|---|---|---|---|
| 1 | 前端生产构建 | [A] | `npm run build` 成功；以正确 `VITE_API_BASE_URL` 重建后产物含 API 域 | 基线已通过；生产变量构建待授权 |
| 2 | 后端启动与健康检查 | [I] | `/health` 200，`ok:true`、`dbUp:true`、`schema:ok`、`schemaVersion=5`；不泄露路径/计数/env | 隔离已验证；生产待验 |
| 3 | 数据库 fresh migration | [A]/[I] | 全新临时库迁移至 v5、integrity ok、FK 0 错误；v1/v3→v5 通过 | 临时库已实测（BATCH C） |
| 4 | 管理员初始化 | [I]/[M] | `npm run admin:password` 在目标库执行一次；密码经安全通道传递，无日志/argv 泄露 | 待用户在目标库执行 |
| 5 | 密码登录 | [A]/[M] | 错误统一 `401 invalid_credentials`、时序一致；正式域真实账号可登录 | 自动化已验证；生产待验 |
| 6 | 邮箱验证码登录 | [A]/[M] | 6 位码、TTL/错误次数/冷却/日配额、真实收信→验证 200 | stub 已验证；真实邮件待授权 |
| 7 | Session 和 CSRF | [A]/[M] | 会话创建/读取/销毁、写操作 CSRF+Origin；正式域 Cookie 为 `None;Secure;HttpOnly`；Chrome/Edge 写操作 200 | 隔离已验证；正式域真机待验 |
| 8 | 游客工单提交及查询 | [A]/[M] | 提交带 formToken+emailProof、双凭证查询、错误同响、内部备注隔离；正式域端到端 | 自动化已验证；生产待验 |
| 9 | 管理员权限和管理功能 | [A]/[M] | owner 边界、末位 owner、改角色吊销会话、username NOCASE 唯一；控制台导航含 permissions | 自动化已验证；生产待验 |
| 10 | Resend 邮件发送 | [M] | 出站连通 → 真实发信 → 配额/冷却端到端；key 不入日志 | 未验证（最大未知） |
| 11 | 重启后的数据库持久化 | [M] | 写入记录 → 自然休眠 → 唤醒 → 复查记录；LXI 免费档尤其必做 | 未验证（禁止本轮执行） |
| 12 | 备份和恢复演练 | [I]/[M] | `backup.py` 快照 → `restore.sh` 恢复到临时库 → `db:check` → 数据一致；绝不覆盖未备份库 | 草案已备，目标路径待实测 |

**分层小结**：
- **自动化 + 隔离已覆盖**：#1（构建）、#3（迁移）、#5/6/7/8/9 的核心逻辑分支、后端 403/403、前端 61/61、tsc、CSRF/Origin 组合、诱饵哈希时序。
- **仅隔离验证、未上生产**：迁移 v1/v3→v5、005 冲突拒绝、诱饵时序、Session/CSRF 组合。
- **必须人工/生产验证**：#2 生产 health、#4 初始化、#5–9 正式域真实账号与真机 Cookie、#10 真实发信、#11 跨休眠持久化、#12 目标路径备份恢复、多实例写竞争。

**未覆盖的关键业务分支（沿用 BATCH B/C）**：真实邮件投递与配额、生产库 005 冲突预检、跨站 Cookie 在正式域与 Safari/iOS 行为、浏览器真机视口、`AdminLayout` 组件级导航断言（现为 API 层回归）、普通用户系统（范围外）。

---

## 6. 用户必须手动完成的事项（§六）

**不假设其中任何一项已完成。**

1. **LXI 官方工单回复或能力确认**：常驻 SLA、能否关闭休眠、冷启动上限、应用目录跨重启持久化、Managed Runtime 出站/Resend 连通、Apache XFF 策略、免费档资源配额。至今无书面回复——无回复则按 `[U]` 处理，不得当作保证。
2. **最终托管平台选择**：在 A′/B/C 中定案；若选 B/C，授权目标平台与资源（本轮不注册、不购买）。
3. **域名与 DNS**：确认正式前端域与 API 域、DNS 指向、HTTPS 证书；决定是否要求 Safari/iOS 支持（若要求，须规划同源反代架构变更）。
4. **生产环境密钥配置**：按 §3 注入 `IP_SALT`、`FORM_SECRET`、`RESEND_API_KEY` 等，核对占位符/空串遮蔽/大小写/`Secure`，密钥仅经安全通道传递。
5. **生产数据库迁移授权与预检**：授权在目标库执行迁移 005，并先做 username 大小写冲突只读预检。
6. **正式部署授权**：前端 Pages 部署（含 `VITE_API_BASE_URL`）、后端启动/重启、env 修正批次（改前备份、改后只读验收）。
7. **真实邮件与真机验收授权**：至少 1 封真实验证码邮件、Chrome/Edge 桌面与（如要求）Safari/iOS 真机验收。
8. **管理员初始化**：在目标库执行 `npm run admin:password`，密码不进入任何文档/日志。
9. **源码修复与报告的入库/推送决策**：BATCH B 两处源码修复仍在工作树未提交；35 份既有报告 + 本报告共 36 份为 untracked。需单独授权提交前审计、入库方式与分支推送（`git ls-remote` 确认远端仍无 `feature/ux-completion`）。

---

## 7. 最终结论（§八.7）

**READY WITH CONDITIONS**

- **已就绪**：代码与自动化层面全绿（前端 61/61、后端 403/403、TypeScript 0 错误、生产构建成功）；迁移、安全、认证、集成链路经 BATCH A–D 联合审计无遗留功能性/安全缺陷；BATCH B 修复复核通过；本轮已产出完整架构决策、生产配置清单、部署/回滚手册、上线验收清单与人工操作清单。
- **条件（未满足前不得上线）**：
  1. LXI 官方能力确认或改选 B/C 平台（§6.1–6.2）；
  2. 域名/DNS、生产密钥、迁移授权、部署授权、真实邮件与真机验收全部由用户完成（§6）；
  3. BATCH B 两处源码修复 + 全部报告尚未提交/推送（流程条件）；
  4. 跨站 Cookie 在 Safari/iOS 明确不可用——若列为需求，须先做同源架构变更（单独评估）；
  5. 跨休眠 SQLite 持久化、Managed Runtime → Resend 出站连通、生产路径备份恢复演练均为 `[U]`，须实测通过。
- **明确声明**：本轮**只完成交付准备（文档），不代表已经部署，也不代表当前可以直接上线**。

---

## 8. 结束核查（§九）

| 项 | 结果 |
|---|---|
| HEAD / 分支 | `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f` / `feature/ux-completion`（未变） |
| staged / modified / untracked | 0 / 2 / 36（生成本报告后；进入时为 0/2/35） |
| 新增文件清单 | 仅 `docs/NEXORA_BATCH_E_FINAL_PRODUCTION_HANDOFF.md`（本文件） |
| `backend/data/dev.db` 指纹 | `c718871d…3845a3`，size 212992，mtime `2026-12-14 09:23:22.966664800 +0800`（与基线一致，未访问/未修改） |
| 两个既有源码修改 | `src/api/admin.ts`（`adminMe` → `/console/me`）与 `src/api/admin.test.ts`（回归用例）均保持原样，本轮未改 |
| daily log | `.workbuddy/memory/2026-12-16.md`，2055 字节，mtime `2026-12-16 16:54:26.937123400 +0800`——保持原样，未修改 |
| 严格禁止项 | 未 push/merge/commit；未部署或访问生产；未改生产 DB/未执行迁移；未改 CF/Resend/LXI 配置；未购买/注册；未读取或打印密钥；未改两个源码文件；未删改旧报告/daily log；未改 dev.db |

检查结束。停止并等待下一步授权。
