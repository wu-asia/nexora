# Nexora — BATCH D LXI 托管能力与部署可行性联合评估

- 审计时间：2026-12-16 18:56–19:05（UTC+8）
- 分支：`feature/ux-completion`；HEAD：`e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`（本轮未提交）
- 方式：**只读评估 + 既有证据复用**。未访问或修改生产数据库、未执行迁移、未修改生产服务、未重启/唤醒服务、未更改 LXI 正式网站文件、未更改 Cloudflare Pages / Resend 配置、未读取或输出任何密钥、未推送/合并/提交、未删除或整理任何报告/daily log/文件。未执行任何生产写请求；本轮未运行任何程序（结论均来自源码与既有报告）。
- 证据分级：`[V]` 已有真实测试输出/既有报告证实；`[I]` 强推断；`[U]` 未验证（需人工/面板/官方确认）。**凡平台能力无实际工单回复或实测支撑者，一律标 `[U]`，不写成平台保证。**

## 最终结论：READY WITH CONDITIONS

Nexora 后端在技术上与「Node.js + Express + SQLite」的托管形态兼容，且**已有 LXI 上实际运行的证据**（公网 `/health` 返回 Node 专有 JSON、`Server: Apache`、面板唯一监听 `0.0.0.0:8000`，见 BATCH38-A/40）。但 LXI 免费托管能否**可靠承载**当前后端仍有关键未决项：空闲休眠/冷启动（非崩溃，但影响时效敏感流程）、Apache→Node 反代与 XFF 策略未闭合（P1-1）、Cookie  SameSite 与架构不符、跨站第三方 Cookie 在 Safari/iOS 不可用、SQLite 跨休眠持久化与备份未实测、Managed Runtime 内 Resend 连通性未验证。因此**不建议把 LXI 免费档作为唯一生产后端**；推荐采用方案 A′（LXI 承载但需先完成 env/Apache 核验并接受休眠限制）或更稳妥的方案 B（常驻 Node 托管 + LXI/CF 仅静态与域名）。详见 §8–§10。

---

## 1. 执行前 Git 基线（§1）

| 项 | 实测值 |
|---|---|
| HEAD | `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f` |
| 分支 | `feature/ux-completion` |
| staged | 0 |
| modified | 2（`src/api/admin.ts`、`src/api/admin.test.ts`，BATCH B 修复） |
| untracked | 34（33 份既有报告含 BATCH C + BATCH B 报告） |
| BATCH C 报告 | 存在，`docs/NEXORA_BATCH_C_SECURITY_DATABASE_AUDIT.md`，18691 字节，mtime 2026-12-16 16:54 |
| 两个 BATCH B 源码修改 | 仍在：`adminMe()` 指向 `/api/admin/console/me`，回归用例 `restores the console from the endpoint that carries permissions` 存在；diff = 2 文件 / 31 插入 / 1 删除 |
| dev.db 指纹 | `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`，size 212992，mtime `2026-12-14 09:23:22 +0800`（与 BATCH C 基线一致） |

## 2. daily log 核查（§1.3）

| 项 | 结果 |
|---|---|
| 准确路径 | `D:/develop/Sources/nexora/.workbuddy/memory/2026-12-16.md`（2055 字节，mtime 2026-12-16 16:54，BATCH C 期间创建） |
| 是否属于 Git 工作区 | 位于工作树内（`git rev-parse --show-toplevel` = `D:/develop/Sources/nexora`），但**被 gitignore**（`.gitignore:60:.workbuddy/`）；`git ls-files` 判定 **NOT TRACKED**，`git status` 中不出现 |
| 是否新增/修改其他文件 | BATCH C 期间除本报告外，仅新增该 daily log（非 Git 跟踪、非源码/报告）与其次新增的 BATCH C 报告；本轮未新增/修改除本报告外的任何文件 |
| 处置 | 未删除、未覆盖、未回滚；保持原样。daily log 属工作区本地数据，不进入 Git、不影响交付提交范围 |

## 3. LXI 官方能力与实际测试证据（§2）

**重要前提**：本次及历史批次**均未取得 LXI 支持工单的书面回复**。既有报告多处明确「需联系 LXI 官方确认」（如 BATCH40 §5 五问：常驻 SLA、冷启动上限、XFF 策略、休眠/唤醒机制、升级路径）。因此下表凡涉平台承诺者均标 `[V]`（实测/既有报告）或 `[U]`（未验证），**不得将推测升级为平台保证**。

| # | 评估项 | 结论 | 证据 |
|---|---|---|---|
| 1 | Managed Website / Runtime 官方支持范围 | `[V]` 面板提供 Node.js website 类型；测试副本 `nexora-test` 面板显示 `Ready`、`Startup command=cd /workspace/apps/nexora-test && npm start`。`[U]` 官方对常驻/SLA/资源配额无书面承诺 | LXI_MIGRATION_TEST §3.3；BATCH40 §5 |
| 2 | Node.js 24 环境与应用启动 | `[V]` SSH 实测 Node v24.22.3 / npm 11.19.1；独立 Express 探针在自定义端口 38765 启动、health 200、优雅关闭。Nexora `engines>=20`、`start=node src/index.js`，Node 24 理论上兼容 | LXI_NODE_PROBE_REPORT §2/§3；FEASIBILITY §4 |
| 3 | SSH 断开后持久运行 | `[V]` 由面板/systemd 管理，非 SSH 会话附属；`uptimeSeconds` 曾 200→772→841 单调增长，证明有流量时进程持续存活。`[U]` 跨唤醒持久化未实测（见 #6） | BATCH40 §3.3 |
| 4 | 正式进程管理/自动重启/故障恢复 | `[V]` 面板日志显示 systemd 单元 `lxi-job` 正常停止（`Stopping`→`Deactivated successfully`→`Stopped`），无失败特征；崩溃性重启基本排除。`[U]` 自动拉起策略/SLA 未知，日志无重启风暴 | BATCH40 §3.2/§3.3 |
| 5 | Express 监听平台指定端口 | `[V]` 应用读取 `process.env.PORT`（`int("PORT",3000)`）+ 绑定 `0.0.0.0`；面板实际注入 `PORT=8000`（非代码默认 3000），公网 health 200 | FEASIBILITY §1.2；BATCH40 L2 |
| 6 | SQLite 持久化路径/写权限/并发 | `[V]` 应用目录 `/workspace/apps/nexora-data/nexora.db` 在 `public_html` 外、可写；原生持久化路径已显式设置。`[U]` **跨休眠/重启的文件持久性无官方说明、未实测**，不可推断 | MIGRATION_TEST §3.6；DIAGNOSIS §C；FEASIBILITY §5 |
| 7 | SQLite WAL/备份/恢复可靠性 | `[V]` 应用启用 WAL + synchronous=NORMAL + busy_timeout=5000；Python `Connection.backup()` 在线一致性快照思路正确（P4）。`[U]` WAL 在 LXI 文件系统的实际行为、休眠对 WAL 的影响、备份脚本在 LXI 路径的可用性均未实测 | FEASIBILITY §5；DEPLOYMENT_P4 |
| 8 | HTTPS/反向代理/请求体大小 | `[V]` 公网 `https://alexmike.lxi.be/health` 返回 Node 专有 JSON，`Server: Apache`、`X-Powered-By: PleskLin`，观测 HSTS；高置信推断 Apache→Node:8000。`[U]` `ProxyPass` 指令与 XFF 策略未确认（MANUAL）；请求体大小上限受 Apache `LimitRequestBody` 影响，未验证 | BATCH40 §4；BATCH7；infra bodyLimit=64kb |
| 9 | 环境变量注入与敏感配置 | `[V]` 面板注入 `PORT=8000`、`NODE_ENV=production`（无法由 `.env` 默认值解释）；`.env` 位于应用根；`config` 用 `dotenv.config({path})` 无 `override:true` → **已存在键不覆盖**。`[U]` 无独立密钥管理服务接入证据 | BATCH41A §env/E6；config/index.js:25 |
| 10 | 外部 HTTPS 请求 / Resend 连通 | `[V]` SSH 沙箱出站**间歇性**：首次 `npm ping` PONG 333ms、`curl registry` 200，其后连续 4 次 DNS 失败；早期甚至完全封锁。`[U]` **Managed Runtime 内出站策略与 Resend API 连通性从未实测**，不发信无法端到端验收 | MIGRATION_TEST §3.2/§3.4；FEASIBILITY §3 |
| 11 | 定时任务/日志/资源限制 | `[V]` 应用自身无定时任务；日志走面板 Recent output/systemd。`[U]` Free 档内存（曾提及 256 MiB）、50% 单核 CPU、并发上限、休眠阈值/冷启动时长均无实测或官方承诺 | FEASIBILITY §2/§4；BATCH40 U-B4 |

**工单状态说明**：既有报告多次建议「联系 LXI 官方五问」（BATCH40 §5），截至本轮**未见任何报告记录已收到书面回复**。故本评估对平台能力的最强表述止于「有实测证据的当前行为」，不构成 SLA 或未来稳定性承诺。

## 4. Node.js 持久运行结论（§二.3–4）

- **可运行**：面板 Managed Runtime 已实际承载 Node 应用，`/health` 与 CORS 预检实测通过（BATCH7/38-A/40）。
- **持久运行的性质**：表现为「有流量时常驻、空闲后挂起、请求可唤醒」。`sleeping` 是系统正常去激活，**不是崩溃**（无失败日志）；同次运行内 uptime 单调增长。
- **风险**：空闲休眠/冷启动（数值未确认，严禁断言「45s/30min」）会直接影响三类时效敏感流程：邮箱验证码 TTL 600s、proof token 900s、登录码 600s；若唤醒慢于 TTL，用户可能拿到过期结果。前端 `AbortSignal.timeout(30000)` 也可能先于冷启动超时。
- **结论**：LXI 免费档适合演示/低流量验收，**不能据此断言支持 7×24 常驻**；若业务要求稳定在线，需官方确认能否关闭休眠或升级付费档。

## 5. SQLite 持久化结论（§二.6–7）

- Nexora 已把数据库驱动从「必须原生 better-sqlite3」升级为**双驱动适配层**（`DB_DRIVER=auto|better-sqlite3|node:sqlite`，Node 24 内置 `node:sqlite` 回退），干净安装（无 `.node`）下 313 通过 / 1 明确跳过；彻底解决了早期「better-sqlite3 在 LXI 装不上」的硬阻塞 `[V]`。
- 数据文件写入应用持久目录（`/workspace/apps/nexora-data/nexora.db`），非临时目录；迁移 001–005 由 `user_version` 保护、事务化、幂等。
- **关键未决**：休眠/任务重启后该文件是否原样保留，LXI **无官方说明、未实测**；WAL 文件在 LXI 的 checkpoint/备份行为同样未验证。生产前必须做「写入记录 → 自然休眠 → 请求唤醒 → 复查记录」的持久化验证（禁止本轮执行）。

## 6. 邮件、HTTPS 与跨站配置评估（§二.8–10 / §三）

- **HTTPS**：公网入口为 HTTPS（Apache 前置 + HSTS），Node 不直连公网；前端 Cloudflare Pages 同为 HTTPS。
- **跨站会话**：前端 `https://nexora.christina.dpdns.org`（或 `*.pages.dev`）与 API `https://alexmike.lxi.be` 属**不同可注册域** → cross-site。管理员 Cookie 需 `SameSite=None; Secure`；当前生产 `.env` 为 `ADMIN_COOKIE_SAMESITE=Lax`（与架构 A 不符，BATCH38-B1 P1-2），且 BATCH41A 已备好修正方案（4 行 env + 一次重启）。Safari/iOS 默认拦截第三方 Cookie → **管理后台在 Safari/iOS 明确不可用**；Chrome/Edge 桌面默认可用（须真机验收，不得只凭文档）。
- **CORS/PUBLIC_ORIGIN**：`ALLOWED_ORIGINS` 生效值含 `localhost:5173`（P2）、`PUBLIC_ORIGIN=http://localhost` 参与 CSRF Origin 校验（P2）；生产应设为两个正式域（BATCH41A）。Cloudflare Pages **预览哈希子域**不在白名单 → 预览环境管理后台不可用（若预览不调 API 则仅 INFO）。
- **邮件外发**：Resend 为生产发信通道，配置 `RESEND_API_KEY`/`RESEND_FROM_EMAIL` 等；Managed Runtime 内到 `api.resend.com` 的连通性**从未实测**，是发信能否工作的最大未知。生产前必须先验证出站连通，再谈真实发信。
- **请求体**：后端 `BODY_LIMIT=64kb`；Apache 侧 `LimitRequestBody` 未知，超限行为需实测。

## 7. Nexora 部署兼容性（§三）

| 项 | 现状 | 兼容性判定 |
|---|---|---|
| Express 入口/启动脚本 | `backend/src/index.js`；`npm start = node src/index.js`；先 `getDb()` 再监听，失败 fail-fast | ✅ 符合 Managed Node.js 约定 |
| 生产依赖 | `express`/`cors`/`dotenv` 普通依赖；`better-sqlite3` 已改为 **optionalDependencies**；Node 24 用内置 `node:sqlite` 可运行 | ✅ 双驱动解决原生阻塞；⚠️ lockfile 根节点仍把 better-sqlite3 记为普通依赖，安装须 `npm ci --ignore-scripts` 或先重生成 lockfile |
| DB_PATH | 默认 `./data/nexora.db`（相对 cwd）；生产须显式绝对路径 | ⚠️ 必须显式设置；三处默认值不一致（历史问题），部署前统一 |
| 数据目录/权限 | `/workspace/apps/nexora-data/` 可写、在 public_html 外 | ✅ 需确保运行用户对目录有写权限 |
| migrations | 001–005，启动时自动执行，`user_version` 事务保护；005 只读 precheck 防 NOCASE 冲突 | ✅ 幂等；生产库执行 005 前须先做大小写冲突预检（禁止本批执行） |
| Resend 邮件 | `RESEND_API_KEY`/`RESEND_FROM_EMAIL`/`RESEND_API_BASE_URL`/`RESEND_TIMEOUT_MS` | ⚠️ 连通性未验证；密钥不得入 Git/日志 |
| Session 密钥/Cookie | `IP_SALT`/`FORM_SECRET` 启动必需（≥16 字符、生产拒占位符）；Cookie `ADMIN_COOKIE_*` | ⚠️ 密钥经 env 注入；Cookie SameSite 需按架构修正 |
| CORS / PUBLIC_ORIGIN | `ALLOWED_ORIGINS`、`PUBLIC_ORIGIN`；生效值当前含 localhost（P2） | ⚠️ 生产设为两个正式域 |
| 前端 VITE_API_BASE_URL | 构建期注入 `getApiBaseUrl()`；空值时表单降级「直接发邮件」 | ⚠️ 必须构建时设 `https://alexmike.lxi.be`（跨站）或同源代理方案；线上旧包无 `/api/*`，新代码尚未发布 |
| Cloudflare↔LXI 跨站 | CORS `credentials:true` + CSRF + Origin；Safari 第三方 Cookie 受限 | ⚠️ Chrome/Edge 可用；Safari/iOS 不可用；须真机验收 |
| 管理员初始密码 | `npm run admin:password -- <email>`；密码来自 `NEXORA_ADMIN_PASSWORD` env 或交互式提示，不入 argv/不明文存储 | ✅ 初始化方式清晰；须在目标库上手动执行一次（本批禁止） |
| 日志/错误处理 | 面板 Recent output/systemd；`[V]` health 不泄露敏感值；uncaught 兜底关停 | ✅ 基本可用；`trust proxy=1` 的 XFF 安全性取决于 Apache（P1-1 未闭合） |

**部署前必须配置的环境变量（仅列名，不输出任何真实值）**：
- 必填/安全相关：`IP_SALT`、`FORM_SECRET`（≥16 字符，生产禁占位符）；`RESEND_API_KEY`、`RESEND_FROM_EMAIL`（发信必需）；`NODE_ENV=production`。
- 路径/网络：`PORT`（平台注入）、`DB_PATH`（绝对路径）、`DB_DRIVER=auto` 或 `node:sqlite`、`ALLOWED_ORIGINS`（两正式域）、`PUBLIC_ORIGIN`（正式域）。
- Cookie/Session：`ADMIN_COOKIE_SAMESITE`、`ADMIN_COOKIE_SECURE`、`ADMIN_SESSION_TTL_SECONDS`、`ADMIN_SESSION_MAX_TTL_SECONDS`、`ADMIN_OWNER_EMAIL`。
- 按需：`ADMIN_TOKEN`/`ADMIN_TOKEN_ENABLED`（应急 bearer，建议关闭）、`BODY_LIMIT`、`LOG_LEVEL`、各限流/验证码策略变量（有合理默认）。
- 前端构建期：`VITE_API_BASE_URL`。
- 一次性初始化：`NEXORA_ADMIN_PASSWORD`（仅 `admin:password` CLI 消费，非常驻 env）。

## 8. 方案 A/B 对比（§四）

- **方案 A — LXI 继续承载 Express + SQLite**（含 A′：保持现状 + 完成 BATCH41 env 修正 + Apache 核验）
- **方案 B — 改用可控常驻 Node 托管（如已有 InstaBox/P4 VPS 或等价 VPS/PaaS），LXI 仅保留静态站/域名，Cloudflare Pages 继续托管前端**

| 维度 | 方案 A（LXI 免费） | 方案 B（常驻 Node 托管 + LXI/CF 静态） |
|---|---|---|
| 持久运行 | `[V]` 有流量常驻、空闲挂起可唤醒；`[U]` 7×24/SLA 无承诺 | ✅ 可控常驻（systemd/托管进程），无休眠；需自行运维或选 PaaS |
| SQLite 持久化 | `[U]` 跨休眠/重启未实测，风险高 | ✅ 自有持久盘，`[V]` P4 已在 InstaBox 验证冷启动/数据完整 |
| HTTPS | `[V]` Apache 前置 + HSTS 已就绪 | ✅ 可配 Caddy/反代 + 证书，或沿用 CF |
| 邮件外发 | `[U]` Managed Runtime 出站/Resend 连通未验证 | ✅ 常驻环境出站可控，发信可实测 |
| 备份 | `[U]` LXI 路径下未实测 | ✅ P4 `backup.py` 在线快照 + 校验 + restore 已有方案 |
| 维护复杂度 | 低（面板托管），但 env/Apache/休眠问题需人工配合，且官方支持不确定 | 中高（需运维服务器/进程/备份），但可控可审计 |
| 免费额度/成本 | 免费档，成本 0；但限制多、无 SLA | 可能付费（VPS/PaaS）；本轮**不购买、不注册**任何资源 |
| 迁移难度 | 已在 LXI 有测试副本，增量 env 修正小（A′） | 中：需迁移应用与数据库到新环境，但双驱动 + 迁移脚本使数据可移植 |

## 9. 推荐部署架构及原因

**推荐：方案 B 为主、方案 A′ 为过渡/演示。**

1. 若目标是**生产可用、可审计、邮件与数据可靠**：采用方案 B。Nexora 双驱动适配层 + 迁移脚本使应用在 Node 24 / SQLite 环境可移植（P4/InstaBox 已有先例）；LXI 继续承载静态站/域名，Cloudflare Pages 继续托管前端，跨站问题可用同源代理或 `None;Secure` 处理。
2. 若必须留在 LXI 免费档：采用 A′，且**在宣称可用前**完成四件事——① 执行 BATCH41 env 修正（4 行 + 一次重启，需授权）；② 管理员只读核验 Apache `ProxyPass`/XFF（闭合 P1-1）；③ 实测跨休眠 SQLite 持久化与冷启动对验证码时效的影响；④ 实测 Managed Runtime 出站到 Resend 的连通性。四项任一失败，则 LXI 不具备生产承载条件。
3. 不建议把「Pages Functions 同源代理（架构 B）」与本次 env 批次混做；它是架构变更，需单独评估（BATCH40 结论）。

## 10. 尚需用户手动完成的事项

1. **联系 LXI 官方**取得书面回复（至今无工单答复）：常驻 SLA、能否关闭休眠、冷启动上限、应用目录跨重启持久化、出站/Resend 连通、Apache XFF 策略、免费档资源配额。
2. **授权 env 修正批次**（BATCH41）：`ALLOWED_ORIGINS` → 两正式域；`PUBLIC_ORIGIN` → 正式域；按架构决定 `ADMIN_COOKIE_SAMESITE=None` + `ADMIN_COOKIE_SECURE=true`；改前备份、改后只读验收。
3. **管理员 vhost 只读核验**（BATCH43）：`ProxyPass` 目标端口、`LogFormat` 的 XFF、端口暴露面。
4. **确认验收浏览器范围**：是否必须支持 Safari/iOS（若是，LXI 跨站 Cookie 方案不达标）。
5. **若选方案 B**：授权目标托管环境的选型与资源（本轮不购买/不注册）。
6. **生产库迁移 005 前**做 username 大小写冲突预检（本批禁止执行）。
7. 在目标库上手动执行 `npm run admin:password` 初始化管理员密码（密码不写入任何报告/日志）。

## 11. 生产部署前检查清单

- [ ] 取得 LXI 官方对 §10.1 各项的书面答复，或选定方案 B 托管环境
- [ ] env 修正完成并重启验证：CORS 两正式域、PUBLIC_ORIGIN、Cookie `None;Secure`
- [ ] Apache `ProxyPass`/XFF 核验完成，P1-1 闭合
- [ ] `DB_PATH` 绝对路径统一；`DB_DRIVER` 显式；安装采用 `npm ci --ignore-scripts` 或已重生成官方 registry 的 lockfile
- [ ] 迁移 005 大小写冲突预检通过；启动后 `/health` 200、schema=v5
- [ ] 跨休眠/重启 SQLite 持久化实测通过；WAL/备份/恢复在目标路径实测
- [ ] Managed Runtime 出站到 `api.resend.com` 连通，真实发信端到端验收（Resend key 不入日志）
- [ ] Chrome/Edge 桌面与（若要求）Safari/iOS 的管理后台登录/会话真机验收
- [ ] 前端以正确 `VITE_API_BASE_URL` 重新构建并发布（替换线上旧包）
- [ ] `npm run admin:password` 在目标库初始化管理员，密码仅经安全通道传递
- [ ] 备份/恢复演练、监控与告警、日志留存策略就位

## 12. 最终核对（停止点）

- HEAD 保持 `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`，未提交任何内容。
- `backend/data/dev.db` 指纹 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`，size 212992，mtime `2026-12-14 09:23:22 +0800`（与基线一致，未访问/未修改）。
- 本轮新增文件仅 `docs/NEXORA_BATCH_D_HOSTING_DEPLOYMENT_ASSESSMENT.md`；未删除或整理任何报告、daily log 或其他文件；daily log 未改动。
- 未访问/修改生产数据库、未执行迁移、未修改生产服务、未重启/唤醒服务、未更改 LXI 网站文件 / Cloudflare Pages / Resend 配置、未读取或输出密钥、未推送/合并/提交、未执行任何生产写请求。
- 遇到「需改正式环境/不可逆操作」的步骤（env 修正、重启、迁移、发信、生产切换）已全部停止并记录于 §10/§11，等待授权。

检查结束。停止并等待下一步授权。
