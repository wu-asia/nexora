# Nexora 后端部署到现有 InstaBox Sandbox — 第一阶段报告

> **状态：可行性分析 / 配置准备 / 测试方案已完成，等待用户授权。**
> 本阶段**未**修改任何业务代码、**未**写入 VPS、**未**注册 systemd、**未**发布端口、
> **未**修改 DNS、**未**执行生产切换、**未**提交或推送 Git、**未**合并分支、
> **未**购买付费计划、**未**改动 `ka-http.service`。
> 新增产物仅为：`deploy/` 下 8 个**未部署的配置草案** + 本报告。
> 实测时间：2026-12-06 21:23–21:50 (GMT+8)｜报告编制：2026-12-07 (GMT+8)
> 分支：`feature/feedback-support-system`｜HEAD：`66ab2bc`

---

## 0. 执行摘要

### 0.1 最重要的结论（优先回答「能否合规地持续运行」）

**不能。在当前 InstaBox 免费计划 + 用户禁止人为保活的前提下，无法合规地实现 7×24 持续运行的后端。**
这是平台硬限制，不是配置或 systemd 能解决的，实测证据如下：

| 限制 | 实测值 | 来源 |
|---|---|---|
| 账户套餐 | `tier=free` / `kind=personal` / `freeMachines=1` | `get_usage` |
| 沙箱 | `free=true` | `list_machines` / `get_machine` |
| 空闲自动挂起 | `autoSuspendAfterSeconds=1800`（30 分钟） | 同上 |
| 单次最长运行 | `maxRunMinutes=480`（8 小时） | 同上 |
| 挂起后进程 | `processesPreserved=true`（内存保留） | 同上 |
| 免费计划能否调参 | **不能**：CLI 文档「the free sandbox: 30m, another value refused」「Free tier is fixed at 480」 | `instabox --help` |
| 触发规则 | 「The first idle or runtime limit reached pauses the sandbox」 | 同上 |
| 冷却期 | 「Runtime pauses block all waking during cooldown (default 10m)」，项目文档记载 5–20 → 60–75 → 120–135 min 递增 | 同上 + `backend/README.md` |
| 发布 URL 可用性 | 「**The URL answers only while the sandbox runs**」 | `instabox port publish --help` |
| 启动次数配额 | 100 次/天、50 次/小时，`extraStarts=fail`（超出则启动失败，不收费） | `get_usage` |

**推理链**：用户明确禁止「定时 ping、外部活动租约或其他人为活动机制规避自动暂停」，
也禁止擅自升级付费计划 → 免费计划的 30 分钟空闲挂起与 480 分钟上限**必须原样接受**。
因此对外 API 必然出现「挂起期间完全不可访问 + 8 小时到点强制暂停 + 冷却期禁止唤醒」的窗口。

- `systemd` 的 `Restart=always` 只处理**进程级崩溃**（异常退出、OOM、未捕获异常）；
  平台挂起会冻结整个沙箱（systemd 一并停摆），它**无法**对抗。
- `processesPreserved=true` 是正面事实：resume 后进程内存续上、服务无需重新拉起；
  但这只解决「恢复」，不解决「挂起期间与冷却期对外不可用」。
- 结论：**技术上可以合规部署，但只能定位为「按需唤醒的演示 / 预发布 / 集成测试环境」，
  不能承诺 SLA，也不能作为生产 API 对外发布。** 这一点需要用户明确接受或改选路径（见 0.2）。

### 0.2 三个可选路径（需用户决策，本阶段不执行）

| 路径 | 做法 | 能否持续运行 | 是否需本阶段授权外动作 |
|---|---|---|---|
| **A（推荐）** | 接受 InstaBox 为**按需唤醒的演示/预发布环境**，明确标注不承诺 SLA；Cloudflare Pages **不**切换到该 URL；按本报告配置做完整功能验证与备份演练 | ❌ 否，但合规 | 仅需本阶段授权 |
| **B** | 用户**自行**升级付费计划（我不擅自购买），付费后 `auto-suspend 0` 关空闲暂停、`max-run -1` 解除 480 分钟上限，方可合规持续运行 | ✅ 是 | 用户主动购买 + 重新评估 |
| **C** | 迁至常驻主机（P4 方案 A），InstaBox 保留为集成测试环境 | ✅ 是 | 需常驻主机资源 |

> 注意：P4 报告中的「方案 C（继续用 InstaBox）」含外部探测唤醒，
> **在本次约束下已被排除**，本报告的 A 不含任何唤醒/保活机制。

### 0.3 八项目标逐条结论

| # | 目标 | 结论 | 说明 |
|---|---|---|---|
| 1 | 使用现有代码、不重写业务功能 | ✅ 达成 | 本阶段**零业务代码改动**，仅新增草案与文档；`PORT` / `DB_PATH` 已由现有 `config/index.js` 从环境变量读取，无需改代码 |
| 2 | Express 独立监听 3001、不影响 3000 | ✅ 可行 | 实测 `3001 FREE`；`PORT=3001` 即可；`ka-http.service` 完全不碰 |
| 3 | SQLite 用持久化磁盘 | ✅ 可行 | `/data` = `/dev/vdb` ext4 20 GiB（可用 16 GiB），`DB_PATH` 用绝对路径 `/data/nexora/data.db` |
| 4 | systemd + 异常退出自动重启 | ✅ 可行（有边界） | 草案已备：`Restart=always`；但仅覆盖进程崩溃，不覆盖平台挂起（见 0.1） |
| 5 | 环境变量与密钥保护 | ✅ 方案完备 | 秘密文件置于应用目录之外、权限 600；平台 `secrets` 可选增强；TLS 校验保持开启 |
| 6 | 前端继续 Cloudflare Pages | ⚠️ 待确认 | 需 `port publish` 得到 HTTPS URL → `VITE_API_BASE_URL` 重构建；**不改 DNS、不执行生产切换** |
| 7 | 检查联系表单/邮件/DB 读写 | ✅ 方案完备 | 本地 267+33 测试与 db:check 已证明代码层可用；真实链路脚本已备、待授权执行 |
| 8 | 备份与恢复方案 | ✅ 方案完备 | Python 在线备份替代缺失的 `sqlite3` CLI；恢复强制「先备份现有库」 |

---

## 1. 账户计划与生命周期合规判断（用户要求「先检查」）

### 1.1 实测原始事实

```
get_usage:
  org: tier=free, kind=personal, orgSecrets=true, liveSnapshots=true
  limits: maxMachines=1, maxSnapshots=5, maxStoredGiB=200, unlimited=[]
  cost: freeMachines=1, freeSandboxHours=29.19(本月已用),
        runtimeUSD=0, costUSD=0, allowanceUSD=0, creditRemainingUSD=0,
        creditsUSD=0, overageUSD=0
  starts: day included=100 used=0, hour included=50 used=0,
          extraStarts="fail", enforced=true

list_machines / get_machine (thevpcc, m_agrekneu5uyjeu3yvskxb7pbvm):
  state=running, free=true, spec=4vCPU/8GiB/20GiB
  storage: mountPath=/data, persistent=true, synced=true, sizeGiB=20
  autoSuspendAfterSeconds=1800, maxRunMinutes=480
  runStartedAt=2026-12-06T10:00:47Z, processesPreserved=true
  cooldownUntil=2026-12-06T09:57:31Z (已过，当前不在冷却期)
```

### 1.2 平台 CLI 文档的硬性表述（原文要点）

- `create --auto-suspend`：付费可设 `5m-30m` 或 `0`（关闭空闲暂停）；**免费固定 30m，其他值被拒绝**。
- `max-run <id> <minutes>`：`-1` 为 unlimited，但「**Free tier is fixed at 480**」。
- 「**The first idle or runtime limit reached pauses the sandbox.**」
- 「**Runtime pauses block all waking during cooldown (default 10m).**」
- `port publish`：「**The URL answers only while the sandbox runs.**」

### 1.3 对后端的具体影响

| 场景 | 影响 |
|---|---|
| 空闲 30 分钟挂起 | 对外 URL 不再响应；进行中的 HTTP 请求与 Resend 出站调用被冻结；前端 fetch 超时 |
| 首次唤醒 | 约 45 s；应用已把 `keepAliveTimeout=65s` / `headersTimeout=70s` / `requestTimeout=120s` 预留 |
| 480 分钟到点 | 强制暂停 + 冷却期（期间**禁止唤醒**），systemd 无能为力 |
| 中断的业务风险 | 验证码邮件已发出但用户未拿到 `emailProofToken`；工单/联系记录可能服务端已写入而客户端显示失败 |
| 数据一致性 | WAL 在 ext4 持久盘上通常安全；`synchronous=NORMAL` + 强制暂停可能丢失最后几个已提交事务 |
| 备份 | 挂起期间 timer 不触发，属备份盲区；`Persistent=true` 仅在恢复后补跑一次 |

### 1.4 合规判断

- **允许**：以「按需唤醒、不承诺 SLA」方式部署并做功能验证；不人为延长运行。
- **禁止（本次已遵守）**：self-ping、keepalive cron、外部活动租约、周期性探测唤醒、
  任何 `auto-suspend` / `max-run` 调参尝试、擅自升级付费计划。
- **边界说明**：`deploy/nexora-backup.timer` 是**数据保护**任务，不产生对外请求、
  不唤醒沙箱；`smoke-test.sh` 是**一次性人工执行**，不部署为服务、不设 cron。
  两者均不构成保活机制。

---

## 2. 部署前审计（本阶段只读实测）

### 2.1 沙箱环境

| 项 | 实测值 |
|---|---|
| OS / 内核 | Debian GNU/Linux 13 (trixie) / `6.18.60-instabox` |
| systemd | 257.13，`is-system-running=running`，`user@1000.service=active`，`Linger=yes`，`XDG_RUNTIME_DIR=/run/user/1000` |
| 端口 | `3000` = python3（`ka-http.service`）；`80`/`8082`/`8083` = 平台 nginx；`22` = sshd；**`3001` FREE** |
| `ka-http.service` | `/etc/systemd/system/ka-http.service`，`python3 -m http.server 3000 --bind 0.0.0.0`，`Restart=always`，`WantedBy=multi-user.target`，`active` — **只读查看，未改动** |
| Node / npm | v22.23.3 (`/usr/local/bin/node`) / 10.9.9（满足 `>=20`） |
| `sqlite3` CLI | **MISSING** → 现有 `backend/scripts/backup.sh` 会直接失败 |
| Python | 3.13.5 / sqlite3 3.46.1，`Connection.backup()` 可用 ✅ |
| 磁盘 | `/data` = `/dev/vdb` ext4 `rw,relatime`，20G，已用 4.1G，可用 16G；`HOME=/data/home` |
| 项目痕迹 | `/data/nexora` **ABSENT**，全盘无 Nexora 文件 → 全新环境、无旧部署 |
| 用户 systemd units / timers | 均为空，无冲突 |
| 平台 CA | `NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/instabox-proxy.crt`（存在）；`SSL_CERT_FILE`/`CURL_CA_BUNDLE`/`REQUESTS_CA_BUNDLE=/run/instabox/secrets/ca-bundle.pem`（存在） |
| `NODE_OPTIONS` | `--require /usr/local/lib/instabox/headed-browser.cjs`（浏览器 shim，API 服务无用，unit 中清空） |
| TLS 绕过 | `NODE_TLS_REJECT_UNAUTHORIZED` **ABSENT（GOOD）** |
| `instabox` CLI | 存在，但沙箱内 `instabox port list` 返回 `not_logged_in` → **端口发布/密钥托管必须在用户已登录的机器或控制台执行** |

### 2.2 平台密钥与端口能力（本次新查明）

- **`instabox secrets`（推荐增强）**：Org 持有真实值，沙箱只拿到 placeholder，
  **出站代理在发往指定 host 的 HTTPS 请求头中替换为真实值**，真实 key 不落盘。
  命令：`set NAME --host HOST` / `import FILE` / `select` / `push` / `ls`（`ls` 不显示值）。
  `set/import/rm` 需 signed-in owner/admin；`vault` 为 legacy 将被弃用。
  ⚠️ **待验证**：Resend 使用 `Authorization: Bearer <key>`，需确认代理替换是否覆盖
  该头；本阶段**不改代码**，因此主方案仍是权限 600 的本地秘密文件。
- **`instabox port publish`**：`publish <sandbox> <port> [--name N] [--private|--public]`，
  生成平台分配的 **HTTPS** URL（不需要改 DNS）；默认 public；
  `The URL answers only while the sandbox runs`。

### 2.3 本地项目

| 项 | 事实 |
|---|---|
| Git | 分支 `feature/feedback-support-system`，HEAD `66ab2bc`；`origin=https://github.com/wu-asia/nexora.git` **存在**，但**无 upstream**；约 110 个变更路径未提交 |
| 代码入口 | `backend/src/index.js`：`app.listen(config.port, "0.0.0.0")`；优雅关闭 `SIGINT/SIGTERM` → `server.close` → `closeDb` → `exit(0)`，10 s 兜底 |
| 配置 | `PORT` / `DB_PATH`（`path.resolve` + 自动建父目录）/ `ALLOWED_ORIGINS` / `PUBLIC_ORIGIN` 均由环境变量驱动；`secret()` 强制 ≥16 位、生产拒绝占位值、缺失即拒绝启动 |
| 数据库 | better-sqlite3，WAL + `synchronous=NORMAL` + `foreign_keys=ON` + `busy_timeout=5000`；迁移 001→004，`user_version` 事务保护，库版本高于代码版本**拒绝启动** |
| 健康检查 | `GET/HEAD /health`：DB 探活 + schema 版本，200/503，不暴露路径/env |
| CORS / CSRF | 显式白名单 + 两个内置 origin（`nexora.christina.dpdns.org`、`nexora-lfb.pages.dev`）；`credentials:true`，允许 `X-CSRF-Token`；`trust proxy=1` |
| 联系表单 | `/api/contact` **服务端强制** `emailProofToken`，不信任前端 `verified` 状态 |
| 邮件 | `mailer.js` 全局 `fetch` 调 Resend，`Authorization: Bearer`，8 s 超时，收件人脱敏，不记录 key/正文/验证码 |
| 管理会话 | `HttpOnly` + `Path=/api/admin` + `SameSite`/`Secure`；CSRF = Origin 白名单 + `X-CSRF-Token` |
| 前端 API 地址 | `VITE_API_BASE_URL` **构建时**注入（`src/config/site.ts`），为空则降级为「请直接发邮件」 |
| Pages 配置 | `public/_redirects` = `/* /index.html 200`；**`public/_headers` 缺失**（无 HSTS/CSP） |
| 当前 `dist/` | **未注入** API 地址（产物中只有静态域名字符串，无 `3001-` 发布 URL） |
| 锁文件 | `backend/package-lock.json` 存在且 `.gitignore` 已有 `!backend/package-lock.json` 反忽略规则，但**仍未被 `git add` 跟踪** |
| `.env` | `backend/.env` 存在且被正确忽略；本阶段**未读取其值** |

### 2.4 本地基线（本轮实测，作为「现有代码可部署」的证据）

```
后端测试   npm --prefix backend test   -> 267 pass / 0 fail / 0 skipped
数据库自检 npm --prefix backend run db:check (临时库)
                                    -> version 4 verified, integrity_check ok,
                                       foreign_key_check 0, 13 张表齐全, status OK
前端构建   npm run build              -> OK, 1613 modules, 6.22 s
类型检查   npx tsc --noEmit -p tsconfig.app.json -> exit 0
前端测试   npm test                   -> 33 pass / 33 (7 files, Vitest)
草案自检   python3 -m py_compile backup.py -> OK
           bash -n restore.sh / smoke-test.sh -> OK
```

> `systemd-analyze verify` 在本机（Windows/Git Bash）不可用，unit 未做该校验；
> 授权后应在 VPS 上先执行 `systemd-analyze verify ~/.config/systemd/user/nexora-api.service`。

---

## 3. 配置准备清单（`deploy/`，全部为未部署草案）

| 文件 | 内容要点 | 授权后目标位置 |
|---|---|---|
| `README.md` | 草案状态、合规红线、应用顺序 | 随仓库保留 |
| `env.production.example` | `PORT=3001`、`DB_PATH=/data/nexora/data.db`、CORS/管理员/邮件/策略；**所有秘密为占位符** | `/data/nexora/secrets/api.env`（`600`，`user:user`） |
| `nexora-api.service` | `EnvironmentFile` 加载秘密；`Restart=always` + `RestartSec=5` + `StartLimitBurst`；`KillSignal=SIGTERM` 触发应用内优雅关闭；journald；清空 `NODE_OPTIONS` 与 `NODE_TLS_REJECT_UNAUTHORIZED`，**保留**平台 CA | `~/.config/systemd/user/nexora-api.service` |
| `nexora-backup.service` | oneshot，`python3 backup.py` | 同上目录 |
| `nexora-backup.timer` | 每日 03:17 UTC，`Persistent=true`，`RandomizedDelaySec=300`；**非保活** | 同上目录 |
| `backup.py` | Python `Connection.backup()` 在线一致性快照 → `integrity_check` + `user_version=4` 校验 → 原子改名 → 7 日备 + 4 周备保留（删除前再校验）；日志不含任何行数据 | `backend/scripts/backup.py` |
| `restore.sh` | 停服 → **先备份当前库（含 -wal/-shm）** → 校验备份 → 恢复到临时路径跑 `db:check` → 原子替换 → 启动 → `/health` | `backend/scripts/restore.sh` |
| `smoke-test.sh` | 功能检查（见第 6 节），一次性人工执行 | 运维机本地，不落 VPS |

**目录布局（授权后创建，本阶段未创建）**
```
/data/nexora/
  app/            # 代码（clone 或工作区快照）
  secrets/api.env # 权限 600，应用目录之外
  data.db         # SQLite 主库（+ -wal / -shm）
  backups/        # 在线备份
  restore/        # 恢复演练与 pre-restore 保底副本
```

---

## 4. 密钥与秘密管理（目标 5）

1. **落盘主方案（确定可用）**：秘密集中在 `/data/nexora/secrets/api.env`，
   `chown user:user` + `chmod 600`，目录 `700`；该文件在应用目录之外，
   不进 Git、不进 `dist/`、不进日志。unit 用 `EnvironmentFile=` 注入；
   应用内 `dotenv` 默认不覆盖已存在变量，二者不冲突。
2. **平台可选增强（待验证）**：`instabox secrets set RESEND_API_KEY --host api.resend.com`
   + `select` / `push`，使真实 Resend key 由出站代理替换、不落盘。
   ⚠️ 需验证代理是否覆盖 `Authorization: Bearer` 头；且需用户在已登录机器执行。
   `IP_SALT` / `FORM_SECRET` 是本地 HMAC 密钥、不出现在请求头，**必须**由 `.env` 提供。
3. **三个秘密互不相同**：`IP_SALT`、`FORM_SECRET`、`ADMIN_TOKEN`（建议留空并
   `ADMIN_TOKEN_ENABLED=false`，关闭应急 Bearer 通道）。生成方式：
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`。
4. **TLS 红线**：unit 显式 `Environment=NODE_TLS_REJECT_UNAUTHORIZED=`（置空，不等于 `"0"`），
   清空 `NODE_OPTIONS`；**保留** `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`，
   否则出站 Resend 证书校验失败。实测 VPS 本就不存在该绕过变量。
5. **上线自检**：`node -e "if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')process.exit(1)"`。
6. **秘密清单**：`RESEND_API_KEY`、`IP_SALT`、`FORM_SECRET`、`ADMIN_TOKEN`、
   `ADMIN_OWNER_EMAIL`（身份）、`DB_PATH`（路径，非秘密但敏感）。
   全仓扫描 `re_…` / `sk-…` / PEM 无命中；`backend/.env` 被正确忽略。

---

## 5. 前端 API 地址方案（目标 6）

1. 由**用户在已登录机器或控制台**执行（沙箱内 CLI 未登录，无法代做）：
   ```
   instabox port publish thevpcc 3001 --name 'Nexora API' --json
   ```
   得到平台分配的 HTTPS URL（`https://<3001-...>.<instabox-domain>`）。
   **这一步不修改 DNS**，符合约束。
2. 授权后在 Cloudflare Pages 构建时设置：
   ```
   VITE_API_BASE_URL=https://<3001-...>.<instabox-domain>
   NODE_ENV=production npm run build
   ```
   并验证产物中确实注入了该地址（当前 `dist/` 未注入）。
   ⚠️ 这属于**生产切换，本阶段不执行**，需单独授权。
3. **必须同步的三处**：
   - `ALLOWED_ORIGINS` 包含实际 Pages origin（CSRF 的 Origin 白名单 =
     `allowedOrigins` + 内置 origins + `publicOrigin`，漏配会导致 `/admin` 所有写操作 403）；
   - `PUBLIC_ORIGIN` 保持为**前端站点地址**（邮件内工单链接用），不是 API URL；
   - `README.md:113` 与 `backend/README.md:236` 仍写 3000，授权后需改为 3001。
4. Cookie：跨站 SPA 需 `ADMIN_COOKIE_SAMESITE=None` + `ADMIN_COOKIE_SECURE=true`；
   平台发布 URL 为 HTTPS，满足条件。`trust proxy=1` 对应平台一跳代理，保持不变。
5. 建议（非本阶段）补 `public/_headers` 增加 HSTS / CSP，需先验证不破坏 Vite 产物。

---

## 6. 功能检查与测试方案（目标 7）

### 6.1 本地已完成的验证（代码层，非上线验收）

见 2.4。覆盖联系表单强制 proof（`contact-proof.test.js`）、邮箱验证码与 Resend
（`email-verification.test.js` / `email-resend.test.js` / `email-rate-limit.test.js`）、
工单（`feedback-api.test.js` / `feedback-domain.test.js`）、管理后台权限与审计、
CORS/TRUST proxy（`infra.test.js`）、schema（`schema.test.js`），共 267 项后端 +
33 项前端。

### 6.2 授权后执行 `deploy/smoke-test.sh`（对真实部署）

| 步骤 | 检查项 | 判据 | 副作用 |
|---|---|---|---|
| 1 | `GET /health` | 200，`db=up` / `schema=ok` / `schemaVersion=4` | 无 |
| 2 | `GET /api/feedback/types`、`GET /api/contact/token` | 200 / 返回签名 token（**数据库读取**） | 无 |
| 3 | `POST /api/contact` **不带** `emailProofToken` | 400 `email_verification_required`（验证服务端闭环） | 无 |
| 4 | `POST /api/auth/email/send-code` → 收信 → `verify-code` → 带 `emailProofToken` 提交 `/api/contact` | 200 + 201，`emailProofToken` 由服务端签发 | **消耗 1 次 Resend 配额 + 真实邮件 + 写库** |
| 5 | 只读查询 `contact_messages` / `email_send_log` / `email_verification_codes` 计数；`/admin` 登录查 dashboard 与 mail | 计数 +1、验证码为哈希值、管理后台可读 | 只读 |
| 6 | 备份 → 临时路径恢复 → `db:check` → `/health` | 见第 7 节 | 写临时目录 |

> 第 4 步必须使用**测试专用邮箱**，且需用户明确授权（会真实发信与写库）。
> 沙箱可能已挂起，脚本把首个请求超时设为 90 s 以容纳 ~45 s 唤醒。

---

## 7. 备份与恢复方案（目标 8）

### 7.1 为什么必须换实现

- 现有 `backup.sh` 使用 `sqlite3 "$DB" ".backup"`，而 VPS **无 `sqlite3` CLI** → 必然失败。
- WAL 模式下**严禁**直接 `cp data.db`（可能漏掉未 checkpoint 的已提交事务）。
- 替代：Python 3.13 自带 sqlite3 3.46.1，`Connection.backup()` 可在线生成一致性快照。

### 7.2 备份（`backup.py` + timer）

- 流程：只读打开源库 → `backup()` 到 `.tmp` → `integrity_check=ok` 且 `user_version=4`
  校验 → 原子改名 → 保留最近 7 份日备 + 4 份 ISO 周备（删除前再次校验）。
- 调度：systemd user timer 每日 03:17 UTC，`Persistent=true`。
- **限制**：挂起期间不触发；备份目录仍在同一块 `/data` 上，
  **必须再同步到外部存储**（目标待用户确认），否则整机丢失即数据全失。
- 日志只输出文件名 / 大小 / 校验结果 / 版本，不输出任何行数据。

### 7.3 恢复（`restore.sh`，强制顺序）

1. `systemctl --user stop nexora-api`（停止写入）；
2. **先备份当前库**（含 `-wal` / `-shm`）到 `restore/pre-restore-<stamp>/`；
3. 对选定备份做 `integrity_check` + `user_version=4` 校验；
4. 恢复到**临时路径**，用 `DB_PATH` 指向它跑 `db:check`（失败则原库不动）；
5. 校验通过才原子替换正式库；
6. 启动服务 → `/health` 期望 200 且 `schemaVersion=4`；
7. 人工抽查工单与邮件记录条数；记录恢复时间、备份文件、校验结果。
8. 每季度一次恢复演练。

> 回滚注意：代码回退时若库的 `user_version` 高于代码版本，应用会**拒绝启动**，
> 回滚必须同时回滚数据库或保留同版本代码。

---

## 8. 阻塞项与风险登记

| # | 阻塞项 | 实测事实 | 影响 |
|---|---|---|---|
| B1 | **P0–P3 成果全部未提交/未推送** | 无 upstream，约 110 个变更路径；远端 `git clone` 拉不到 P1–P3 代码 | 无法从仓库部署；需用户决定代码送达方式（推送分支 / 上传工作区快照） |
| B2 | 3000 被平台占用 | `ka-http.service` active | 本次以 3001 规避；但两处 README 仍写 3000，需修正 |
| B3 | `sqlite3` CLI 缺失 | `command -v sqlite3` MISSING | 现有 `backup.sh` 不可用 → 已备 `backup.py` |
| B4 | `backend/package-lock.json` 未跟踪 | `.gitignore` 已有反忽略规则，但文件未 `git add` | `npm ci` 无法复现依赖；只能 `npm install --omit=dev` |
| B5 | `dist/` 未注入 API 地址 | 产物无 `3001-` 发布 URL | 前端表单/工单/管理后台会降级为「请直接发邮件」 |
| B6 | 发布 URL / 正式域名待确认 | 平台环境变量中无发布域名信息 | `ALLOWED_ORIGINS` / `PUBLIC_ORIGIN` / CSRF / `VITE_API_BASE_URL` 均依赖此值 |
| B7 | 沙箱内 `instabox` CLI 未登录 | `port list` → `not_logged_in` | `port publish` / `secrets` 必须由用户在已登录机器执行，无法代做 |
| B8 | 平台 `secrets` 对 Bearer 头的替换未验证 | 文档称替换「HTTPS request headers」 | 采用主方案（本地 600 文件）可绕开；增强方案需实测 |
| B9 | **免费计划 30min / 480min 硬限制** | 见第 1 节 | **无法合规持续运行**，需用户选 A/B/C |
| B10 | `systemd-analyze verify` 本机不可用 | Windows/Git Bash | unit 需在 VPS 上首启前校验 |

---

## 9. 合规边界自检（本阶段逐条确认）

| 约束 | 状态 | 说明 |
|---|---|---|
| 不修改/覆盖 `ka-http.service` | ✅ | 仅 `systemctl cat` 只读查看；后端独占 3001 |
| 不使用定时 ping / 外部活动租约 / 人为保活 | ✅ | 草案中无任何唤醒机制；timer 仅数据保护；smoke-test 一次性人工执行 |
| 先检查账户计划与生命周期，判断能否持续运行 | ✅ | 第 1 节，结论「不能」，附完整证据链 |
| 不擅自购买付费计划 | ✅ | 未执行任何购买；升级仅列为用户选项 B |
| 不修改 DNS / 不执行生产切换 | ✅ | 使用平台分配 URL；Pages 重构建列为待授权 |
| 不提交/推送 Git、不合并分支 | ✅ | 未执行任何 Git 写操作 |
| 第一阶段只做分析、配置准备、测试方案，报告后等待授权 | ✅ | 仅新增 `deploy/` 草案 + `docs/` 报告，零业务代码改动 |

---

## 10. 等待用户授权的事项

本阶段**到此停止**。以下动作需用户明确授权，且不合并执行、不先行试探：

1. **确认路径 A / B / C**（最关键）。若选 A，需书面接受「不承诺 SLA 的按需唤醒环境」。
2. **确认代码送达方式**：授权推送当前分支（含 `backend/package-lock.json`），
   或直接从本地工作区上传快照（后者可不触碰 Git）。
   > 用户已授予「正常使用 Git commit / push」的权限，但须遵守**分支隔离**
   > （始终在 `feature/feedback-support-system`，不切 master、不建/删/合并分支）
   > 与**部署确认机制**（任何真实部署动作逐项确认后执行，与 push 解耦）。
   > 本阶段任务明确要求「不提交或推送 Git」，故**本阶段不执行**；该授权作为后续阶段长期约定已记录。
3. **VPS 侧写操作**：创建 `/data/nexora/...` 目录布局、放置代码、`npm ci --omit=dev`、
   由用户填写 `api.env`（600）、`systemd-analyze verify` 后注册并启用 unit 与 timer。
4. **端口发布**：用户在已登录机器执行 `instabox port publish thevpcc 3001`，回填发布 URL。
5. **前端**：确认 `VITE_API_BASE_URL` 后重新构建并部署 Cloudflare Pages（生产切换，单独授权）。
6. **功能检查**：执行 `smoke-test.sh`（含真实发信），以及备份 / 恢复演练。
7. **文档修正**：两处 README 的 3000 → 3001、`backup.sh` 说明、域名冲突等。

> 授权前不会：写入真实 VPS、注册 systemd、发布端口、修改 DNS、切换 Pages、
> 覆盖或创建生产数据库、停用平台服务、提交/推送/合并分支、购买付费计划。

---

## 附录 A：实测数据速查

```
账户: tier=free, personal, freeMachines=1, maxMachines=1, costUSD=0
沙箱: thevpcc / m_agrekneu5uyjeu3yvskxb7pbvm, free=true
      autoSuspendAfterSeconds=1800, maxRunMinutes=480, processesPreserved=true
      runStartedAt=2026-12-06T10:00:47Z
启动配额: 100/天, 50/小时, extraStarts=fail
VPS: Debian 13 trixie / 6.18.60-instabox / systemd 257 / Linger=yes
     Node v22.23.3, npm 10.9.9, sqlite3 CLI MISSING, Python sqlite3 3.46.1 backup=OK
     /data = /dev/vdb ext4 20G (avail 16G), HOME=/data/home
     3000=ka-http(python3), 80/8082/8083=nginx(平台), 3001=FREE
     NODE_TLS_REJECT_UNAUTHORIZED ABSENT
     NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/instabox-proxy.crt
     SSL_CERT_FILE=/run/instabox/secrets/ca-bundle.pem
     instabox CLI present but NOT logged in inside sandbox
     /data/nexora ABSENT, 0 user systemd units/timers
Git: feature/feedback-support-system @ 66ab2bc, origin exists, NO upstream
     ~110 changed paths uncommitted; backend/package-lock.json untracked
```

## 附录 B：本阶段新增文件

```
deploy/README.md                  草案说明与合规红线
deploy/env.production.example     环境变量模板（全占位符）
deploy/nexora-api.service         systemd user unit（PORT=3001, Restart=always）
deploy/nexora-backup.service      备份 oneshot
deploy/nexora-backup.timer        每日备份（非保活）
deploy/backup.py                  Python 在线一致性备份
deploy/restore.sh                 强制顺序恢复
deploy/smoke-test.sh              功能检查脚本
docs/DEPLOYMENT_INSTABOX_PHASE1.md  本报告
```

> 全部为**新增**文件；未修改任何既有业务代码、配置或文档。
