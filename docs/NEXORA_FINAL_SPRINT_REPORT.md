# Nexora 最终冲刺报告 — BATCH41-B（生产配置修复）+ BATCH42（功能验收）

- 执行日期：2026-12-13 20:19–20:55（+0800），含 30 分钟空闲窗口等待
- 分支：`feature/feedback-support-system`，HEAD `46fdc5bad7dc211d72d0396ea64bde4f52514d8d`（未变）
- 授权范围：仅生产 `.env` 四项非密钥配置 + 必要只读验证；边界见 §11
- 全程**未**合并 PR、**未**推送 GitHub、**未**部署 Cloudflare Pages、**未**发真实邮件、**未**改 DNS/Apache/`trust proxy`、**未**改数据库结构、**未**删除 DB/WAL/SHM
- 生产请求：GET/HEAD/OPTIONS **11 次**（0 POST/PUT/PATCH/DELETE，0 Cookie，0 认证）
- 生产数据库：仅只读连接（`mode=ro`）3 次（基线 / 指纹 / 唤醒后复核）

---

## 0. 总览

| # | 任务 | 状态 | 关键证据 |
|---|---|---|---|
| 1 | 备份生产配置 + 权限 + SHA-256 | ✅ **通过** | `/workspace/backups/nexora-test.env.20261213-121950`，600，`0a06cfe8…a30f` |
| 2 | 修正四项配置 | ✅ **通过** | 仅 4 行变更，其余行过滤哈希两侧一致（`b23e94b9…938b`） |
| 3 | 保留其他配置与密钥 | ✅ **通过** | 过滤非目标键后内容哈希完全相同；行数 16 未变 |
| 4 | 重启一次 | ✅ **通过（以空闲挂起→冷启动实现）** | 唤醒首包 `uptimeSeconds=0`，耗时 6.37 s |
| 5 | 启动 / CORS / CSRF / Cookie / 会话 | ⚠️ **部分**：启动✅ CORS✅；CSRF/Cookie/会话**本地复刻✅、生产未直接观测** | 见 §4、§6 |
| 6 | 公开反馈类型 + 反馈功能 | ⚠️ **部分**：`types` 生产✅；完整写入流程本地✅，生产写入**未执行** | 需邮件/写操作，未获授权 |
| 7 | 邮件验证码完整流程 | ⚠️ **部分**：本地 mock 全流程✅；真实发送**未执行** | 未获邮件授权 |
| 8 | SQLite 持久化 + 休眠唤醒 | ✅ **通过** | DB SHA 与基线**完全一致**；`schemaVersion=4`；`quick_check=ok`；冷启动后同进程 `uptime 0→37` |
| 9 | 完整测试 + 构建 | ✅ **通过** | 后端 355/355、前端 33/33、`tsc` 0 错误、`vite build` 可复现 |
| 10 | 生产边界约束 | ✅ **遵守** | 无 schema 变更、DB 数据零变化、未改 Apache/`trust proxy` |
| 11 | 端到端浏览器验收 | ❌ **未通过（被"禁止部署前端"阻塞）** | 线上前端为旧构建 / 预览构建未注入 API 地址，见 §8 |

**结论一句话**：后端生产配置已按其正确值生效，CORS、公开接口、进程冷启动、数据库持久化均已实测通过；**管理后台登录态、真实邮件、访客写入、浏览器端到端**因"未授权发信 + 禁止部署前端"而无法在本轮完成，属明确的未执行项，不是失败。

---

## 1. 变更清单

### 1.1 生产环境（唯一改动）

| 项 | 内容 |
|---|---|
| 文件 | `/workspace/apps/nexora-test/.env`（`chmod 600`，属主 alexmike） |
| 备份 | `/workspace/backups/nexora-test.env.20261213-121950`（`-rw-------`，639 B，与改前逐字节相同） |
| 改动 | **4 行**，见 §2 表 |
| 大小/哈希 | 639 B → 699 B；`0a06cfe8…a30f` → `d18cc9f703233183ba46c344cf8b31c9dafd3f9f584825161c8bf9ff9dc4f40e` |
| 写入方式 | Python 逐行替换 + `os.replace` 原子替换，临时文件同目录、600、无残留 |
| 未改动 | `NODE_ENV`、`PORT`、`DB_PATH`、`DB_DRIVER`、`ADMIN_OWNER_EMAIL`、`ADMIN_TOKEN_ENABLED`、`IP_SALT`、`FORM_SECRET`、`RESEND_*`、注释与空行、行序 |

### 1.2 仓库 / 本地

| 项 | 内容 |
|---|---|
| 源码 | **未修改任何文件**（无必须修复的代码缺陷，见 §10） |
| 构建产物 | `dist/` 被本地重建（gitignored）：最终为默认构建 `index-BGQsT1gE.js`（301.41 kB，与 PR 预览产物哈希一致），**未部署** |
| 新增文档 | 本报告 |
| Git | 0 tracked 变更、0 暂存；未跟踪 13 → 14（历史报告 + 本报告） |

---

## 2. 配置修正明细（仅 4 行）

| 变量 | 改前 | 改后 | 作用域 |
|---|---|---|---|
| `ALLOWED_ORIGINS` | `http://localhost:5173` | `https://nexora.christina.dpdns.org,https://nexora-lfb.pages.dev` | CORS 白名单 ∪ builtin；admin CSRF Origin 集 |
| `PUBLIC_ORIGIN` | `http://localhost` | `https://nexora.christina.dpdns.org` | `GET /api/feedback/types` 回传值；admin CSRF Origin 集 |
| `ADMIN_COOKIE_SAMESITE` | `Lax` | `None`（大写，无引号） | `Set-Cookie` 的 `SameSite` |
| `ADMIN_COOKIE_SECURE` | `false` | `true` | `Set-Cookie` 的 `Secure` |

**完整性校验**（SSH 实测）：

```
过滤掉 4 个目标键后的内容哈希：
  改后 .env   b23e94b9dda68e057c00dd85682ebd0658c5b8fb1bc306d45faec003d022938b
  备份文件    b23e94b9dda68e057c00dd85682ebd0658c5b8fb1bc306d45faec003d022938b   ← 完全一致
行数 16 → 16；无重复键（每键 grep -c = 1）；无 .tmp 残留；权限保持 600
```

> 已知事实：`.env` 中 `PORT=3000`，而线上监听 `0.0.0.0:8000` → **面板注入了 `PORT` 且优先于 `.env`**（dotenv 不覆盖已存在变量）。这证明"面板 env > `.env`"，因此本次特别验证了四项是否被面板同名变量遮蔽 —— 三键已被 HTTP 观测证明**未被遮蔽**，Cookie 两项见 §4.4。

---

## 3. 生效方式：一次冷启动（未使用面板重启，未使用保活）

| 事实 | 证据 |
|---|---|
| 改配置时进程仍在跑旧值 | 12:21:35 `/health` → `uptimeSeconds=106`（进程启动于 12:19:49，早于写入 12:21:13） |
| 停止一切生产请求，让平台按空闲策略挂起 | 12:21:35 – 12:51:30 无任何请求（30 分钟）；未部署定时 ping、未写租约、未做任何唤醒 |
| 单次请求冷启动 | 12:51:30 `/health` → **`uptimeSeconds=0`**，`DB up / schema ok / schemaVersion=4 / environment=production`，首包总耗时 **6.37 s** |
| 冷启动确实由该请求触发 | `uptime=0` 意味着进程在响应前瞬间启动 → 请求前服务处于**已停止**状态（即空闲挂起），非"一直在跑" |
| 同进程持续 | 37 s 后再次 `/health` → `uptimeSeconds=37`（未反复重启） |

> 这一步同时完成了两个目标：让新 `.env` 生效，以及验证"休眠 → 唤醒"链路。全程**无保活程序**。

---

## 4. 生产验收结果

### 4.1 启动与健康 ✅

```json
{"ok":true,"status":"ok","uptimeSeconds":0,"db":"up","schema":"ok",
 "schemaVersion":4,"version":4,"environment":"production"}
```

响应头：`Server: Apache`、`Strict-Transport-Security: max-age=31536000`、`Cache-Control: no-store, max-age=0`、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Vary: Origin`。

### 4.2 公开接口 `GET /api/feedback/types` ✅

```
publicOrigin = https://nexora.christina.dpdns.org     （改前为 http://localhost）
types = 4（bug / feature / question / other）；limits 正常
```

→ `PUBLIC_ORIGIN` 已在生产生效。

### 4.3 CORS 矩阵（生产实测，`OPTIONS /api/feedback/types`）✅

| Origin | HTTP | `Access-Control-Allow-Origin` | `Allow-Credentials` | 判定 |
|---|---|---|---|---|
| `https://nexora.christina.dpdns.org` | **204** | 回显该域 | `true` | ✅ 允许 |
| `https://nexora-lfb.pages.dev` | **204** | 回显该域 | `true` | ✅ 允许 |
| `http://localhost:5173` | 200（无预检体） | **无** | — | ✅ 拒绝（改前为允许） |
| `https://a3dbd118.nexora-lfb.pages.dev`（PR 预览哈希域） | 200 | **无** | — | ✅ 拒绝（预期，见 §8） |
| `https://evil.example` | 200 | **无** | — | ✅ 拒绝 |

→ `ALLOWED_ORIGINS` 已在生产生效，且**净效果只有"移除 localhost"**，两个正式域仍由 builtin 兜底。

### 4.4 Cookie 两项：配置已生效，HTTP 头未直接观测 ⚠️

- 生产观测 `Set-Cookie` 的**唯一入口**是 `POST /api/admin/auth/verify-code` 成功响应（`routes/adminAuth.js:101`）。成功登录必须先向 Owner 邮箱**发送一次性登录码** → 属"真实发信"，**本轮未授权**。
- 因此无法在不发信、不登录的前提下读取生产 `Set-Cookie`。**不宣称已观测**。
- 可确证的部分（逻辑闭环）：
  1. `SameSite`/`Secure` 与 `ALLOWED_ORIGINS`/`PUBLIC_ORIGIN` 由**同一次 `config` 解析**、同一次进程启动读取；
  2. 同一次启动中，`PUBLIC_ORIGIN` 与 `ALLOWED_ORIGINS` 已被 HTTP 观测证明生效 → 该次启动读到的是**新 .env**（699 B / `d18cc9f7…`）；
  3. 本地以**完全相同的四项值**复刻运行，实测头为 `nexora_admin=…; HttpOnly; Path=/api/admin; SameSite=None; Max-Age=43200; Secure`，无 `Domain`（见 §6）。
- 残余不确定性（低）：若面板同时注入了同名 `ADMIN_COOKIE_*`，会遮蔽 `.env`。首次授权登录时用 DevTools 确认即可闭环（§12 待办 V5）。

### 4.5 生产数据库与持久化 ✅

| 指标 | 改前基线（12:22） | 唤醒后（12:52） | 判定 |
|---|---|---|---|
| DB 文件 SHA-256 | `90122929823407acac941578522283db27fa4f4aeea7a247609b50fed80e2e09` | **完全相同** | ✅ 零写入 |
| 大小 | 212,992 B | 212,992 B | ✅ |
| `PRAGMA quick_check` | ok | ok | ✅ |
| `schemaVersion` | 4（`/health`） | 4 | ✅ |
| 表数量 | 15 | 15 | ✅ |
| 业务行数 | feedback 0 / replies 0 / events 0 / contact 0 / audit 0 / sessions 0 / rate_limits 0；admins 1（种子 Owner）、email_policy 1 | **逐项相同** | ✅ |

> 结论：跨越"停止 → 冷启动"后数据完整、结构未变、无 WAL 回放异常（`-wal` 0 B）。生产库当前无业务数据，不存在数据风险。

### 4.6 生产未执行项（非失败）

| 项 | 原因 | 需要的授权 |
|---|---|---|
| 管理员登录 → 观测 `Set-Cookie` / `/api/admin/auth/me` / console 读写 | 必须发真实登录码邮件 | 邮件授权（1 封） |
| 访客反馈写入 / 回复 / 查询（生产） | 需先发验证码邮件；且属真实写操作 | 邮件 + 写操作授权 |
| 浏览器端到端（自定义域或预览域） | 前端未部署（§8） | 部署授权 |

---

## 5. 生产侧边界遵守

| 约束 | 执行情况 |
|---|---|
| 不改数据库结构 | ✅ 未执行任何迁移；`schemaVersion` 前后均为 4 |
| 不删除 DB/WAL/SHM | ✅ 三个文件均在；DB 哈希不变 |
| 不改 Apache / `trust proxy` | ✅ 未触碰；`app.js:31` 保持 `1`；XFF 仍为独立风险 R-1 |
| 不改 DNS / 不部署 CF Pages | ✅ 未执行 |
| 不合并 PR / 不推送 | ✅ 未执行 |
| 不发真实邮件 | ✅ 0 封（本地 mock 仅内存） |
| 不使用保活 | ✅ 无 cron、无定时 ping、无租约；等待期间 0 请求 |

---

## 6. 本地"同配置复刻"端到端验收（20/20 通过）

在临时目录以**与生产完全相同的四项 env**（`NODE_ENV=production`、`ALLOWED_ORIGINS`、`PUBLIC_ORIGIN`、`SameSite=None`、`Secure=true`）+ `DB_DRIVER=node:sqlite` + 假 Resend（本地 mock，无外网）启动真实后端，逐项断言：

| # | 检查 | 结果 |
|---|---|---|
| 1–2 | 两个正式域预检 | ✅ 204 + ACAO + credentials |
| 3–4 | localhost / 预览哈希域 | ✅ 无 ACAO（拒绝） |
| 5 | `/api/feedback/types` | ✅ `publicOrigin` 正确，4 类型 |
| 6–8 | 管理员 send-code（mock 捕获 6 位码）→ verify-code | ✅ 200，Cookie 头 `HttpOnly; Path=/api/admin; SameSite=None; Max-Age=43200; Secure`（无 Domain） |
| 9–11 | CSRF Token 签发 / `auth/me` / `console/me` | ✅ 200，`role=owner` |
| 12 | 写请求 + `Origin: localhost:5173` | ✅ 403 `csrf_failed` |
| 13 | 写请求 + 正式域 Origin | ✅ 通过 CSRF（404 未找到工单，非 403） |
| 14 | 写请求缺 `X-CSRF-Token` | ✅ 403 |
| 15–17 | 访客表单 token → 邮件验证码（mock）→ proof | ✅ 全部 200 |
| 18–19 | 创建工单（201，返回 reference/accessToken）→ 查询 | ✅ |
| 20 | 停止进程 → 重启 → 再查询 | ✅ 数据仍在，`schemaVersion=4` |

**启动日志**（本地，证明解析值）：
```
[nexora-api] cors allow-list: https://nexora.christina.dpdns.org, https://nexora-lfb.pages.dev
```

---

## 7. 测试与构建

| 项目 | 命令 | 结果 |
|---|---|---|
| 后端单元/集成 | `backend: npm test` | **355 tests / 355 pass / 0 fail**（13.1 s） |
| 前端单元/页面 | `npm test`（vitest） | **33 tests / 7 files / 全部通过**（48 s） |
| 类型检查 | `tsc --noEmit -p tsconfig.app.json` | **0 错误** |
| 生产构建 | `vite build` | ✅ 301.41 kB JS；产物 `index-BGQsT1gE.js` **与 PR 预览构建哈希一致**（可复现） |
| 构建变量验证 | `VITE_API_BASE_URL=https://alexmike.lxi.be vite build` | ✅ 产物内含该地址（2 处）与反馈/后台路由字符串；验证后已恢复默认构建 |

---

## 8. 阻塞项：线上前端与后端"未接线"（重要）

| 站点 | 实际产物 | 内容 | 能否调用 API |
|---|---|---|---|
| `https://nexora.christina.dpdns.org`（自定义域） | `index-DniHMy8A.js`（225 KB） | **旧版营销站**：无反馈/支持中心、无管理后台、无 `api/*` 字符串，含 `mailto:` 回退 | ❌ 不调用任何 API |
| `https://nexora-lfb.pages.dev`（生产别名） | 同上（同一构建） | 同上 | ❌ |
| `https://a3dbd118.nexora-lfb.pages.dev`（PR #1 预览） | `index-BGQsT1gE.js`（301 KB） | **新版 UI 齐全**（`api/feedback` ×5、`api/admin` ×21） | ❌ **构建时未注入 `VITE_API_BASE_URL`**（0 处 `lxi.be`）→ `getApiBaseUrl()` 返回空 → 前端显示"管理后台尚未配置 API 地址"，反馈页降级为直发邮件 |
| 预览哈希域与 CORS | — | — | ❌ 该哈希域**不在白名单**（实测拒绝），即使补上构建变量仍会被 CORS 拦 |

**结论**：本轮无法进行任何"真实浏览器 → 生产 API"的端到端验收。要打通需同时满足：
1. 以 `VITE_API_BASE_URL=https://alexmike.lxi.be` 重新构建；
2. 部署到自定义域（或 Pages 生产）；
3. 若要在 PR 预览里调试后台：把该预览域临时加入 `ALLOWED_ORIGINS`（会破坏"精确匹配"策略，建议改用"部署后验收"而非加白）。

三项均**超出本轮授权**（禁止部署 CF Pages），故列为阻塞而非缺陷。

---

## 9. 未通过 / 未执行 / 需人工

| 分类 | 项目 | 说明 |
|---|---|---|
| ❌ 未通过（受禁） | 浏览器端到端功能验收 | 前端旧构建 + 预览未注入 API 地址 + 预览域被 CORS 拒（§8） |
| ⏸ 未执行（需邮件授权） | 生产管理员登录、`Set-Cookie` 观测、会话恢复、CSRF（生产） | 需 1 封真实登录码邮件 |
| ⏸ 未执行（需写授权） | 生产访客反馈创建/回复/查询 | 需邮件 + 写操作；本地已全流程验证 |
| ⏸ 未执行（未授权） | 真实 Resend 发信 | 全程仅本地 mock |
| ⏸ 未执行（受禁） | PR 合并/推送、CF Pages 部署、DNS | 明确禁止 |
| 🖐 需人工（可选） | 登录后 DevTools 确认 Cookie 为 `SameSite=None; Secure` | 唯一能直接观测生产 Cookie 的方式（V5） |
| 🖐 需人工（可选） | 面板 `Recent output` 复核启动那行 `cors allow-list:` | 与 HTTP 观测互为印证（非必需） |

---

## 10. 风险与建议（本批未改代码）

| 编号 | 风险 | 级别 | 建议 |
|---|---|---|---|
| **F-1** | 线上前端未部署新版 → 访客与管理员**无入口** | **P1（产品阻断）** | 授权后：带 `VITE_API_BASE_URL` 重建 + 部署 + 冒烟 |
| **F-2** | PR 预览构建缺 API 地址，且预览哈希域被 CORS 拒 | P2 | 部署后用自定义域验收；不要为预览加白名单 |
| **R-2** | 模板 `deploy/env.production.example:38` 仍写 `ADMIN_COOKIE_SAMESITE=Lax`（方案 B 口径），与生产现值 `None` 不一致 | P2（配置债） | 下批在模板加注"A 临时态=None / B 终态=Lax"，或随架构 B 定稿统一 |
| **R-3** | Safari/iOS 默认拦截第三方 Cookie → 管理后台不可用（已知、已接受） | P2 | 长期走同源代理（B）；或评估 CHIPS `Partitioned`（WebKit 有已知缺陷） |
| **R-4** | 无启动期校验：`SameSite=None` 不强制 `Secure`；`SameSite` 无大小写规范化（`none` 会原样下发并回退 Lax）；`bool()` 拼错静默 false | P3 | 后续加校验 + 启动日志打印 `SameSite/Secure/publicOrigin`（便于运维核验） |
| **R-5** | `trust proxy=1` + Apache XFF 行为未定 | P1（条件性） | 维持独立项；判据仍是 access_log 中 `203.0.113.9` 形态；**本批未动** |
| INFO | 启动日志只打印 `allowedOrigins`，不打印 Cookie/`publicOrigin`，导致"生效验证"只能靠 HTTP | INFO | 与 R-4 合并处理 |

---

## 11. 回滚

```bash
ssh -i ~/.ssh/lxi_workbuddy_ed25519 -p 2222 alexmike@panel.lxi.be
cd /workspace/apps/nexora-test
cp -p /workspace/backups/nexora-test.env.20261213-121950 .env   # 600 自动保留
chmod 600 .env
sha256sum .env   # 期望 0a06cfe8034f783c8bfc0f67e598d3c3725d96e77efdfd46dac55e963fbaa30f
```

- 生效条件：一次进程冷启动（空闲挂起后首个请求 / 面板重启）。**不要**用保活触发。
- 回滚后预期：`publicOrigin` 回 `http://localhost`；`localhost:5173` 重新被 CORS 允许；后台 Cookie 回 `Lax` 无 `Secure`（即回到后台在跨站下不可用的旧状态）。
- 无数据影响：DB 未变更（哈希已证）。

---

## 12. 后续授权清单（互不隐含）

1. **前端部署**（F-1）：以 `VITE_API_BASE_URL=https://alexmike.lxi.be` 构建并部署 CF Pages → 打通端到端。
2. **邮件授权**（1 封登录码）：完成生产 V5（Cookie 头）+ 会话/CSRF 实测。
3. **写操作授权**：生产创建 1 条测试工单（用测试邮箱、验收后由管理员关闭/清理策略另定）。
4. **模板口径**（R-2）：是否在 `deploy/env.production.example` 明确"A/B 双态"。
5. **XFF 核验**（R-5）：Apache access_log 只读确认。
6. 其余（合并 PR、CF 生产切换、LXI 常驻方案）仍未授权。

---

## 附录 A — 生产请求清单（11 次，全部只读）

| 时间 (UTC) | 方法 | 路径 | 目的 | 结果 |
|---|---|---|---|---|
| 12:21:35 | GET | `/health` | 判定进程起点 | 200，uptime 106 |
| 12:21:36 | GET | `/api/feedback/types` | 改前基线 | 200，`http://localhost` |
| 12:51:30 | GET | `/health` | 唤醒 + 冷启动 | 200，**uptime 0**，6.37 s |
| 12:51:31 | GET | `/api/feedback/types` | 验证 `PUBLIC_ORIGIN` | 200，正式域 |
| 12:51:32 | OPTIONS | `/api/feedback/types` | CORS localhost | 200，无 ACAO |
| 12:51:33 | OPTIONS | `/api/feedback/types` | CORS 自定义域 | 204 + ACAO + cred |
| 12:51:50 | GET | `/health` | 同进程确认 | 200，uptime 37 |
| 12:52:10 | OPTIONS | `/api/feedback/types` | CORS pages.dev | 204 + ACAO |
| 12:52:11 | OPTIONS | `/api/feedback/types` | CORS 预览哈希域 | 200，无 ACAO |
| 12:52:12 | OPTIONS | `/api/feedback/types` | CORS 未知域 | 200，无 ACAO |
| 12:52:13 | HEAD | `/health` | 安全响应头 | 200 |

无任何写请求、无 Cookie、无 Authorization。

## 附录 B — 关键文件与位置

| 主题 | 位置 |
|---|---|
| 生产 `.env`（600） | `/workspace/apps/nexora-test/.env`（699 B，`d18cc9f7…`） |
| 备份 | `/workspace/backups/nexora-test.env.20261213-121950`（`0a06cfe8…`） |
| 生产 DB | `/workspace/apps/nexora-data/nexora.db`（212,992 B，`901229…e09`，`quick_check=ok`） |
| 配置读取 | `backend/src/config/index.js:106-119,158-163` |
| CORS 并集 | `backend/src/middleware/cors.js:18-47` |
| Cookie / CSRF | `backend/src/middleware/adminSession.js:31-53,63-67,114-134` |
| 唯一 `Set-Cookie` | `backend/src/routes/adminAuth.js:101,131` |
| 公开元数据 | `backend/src/controllers/feedback.js:146` |
| `trust proxy`（未改） | `backend/src/app.js:31` |
| 本地复刻脚本（临时） | `%TEMP%/nexora-b41b/replica-check.mjs` |
