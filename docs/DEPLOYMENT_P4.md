# Nexora P4 — 生产部署方案与检查报告

> 状态：**方案阶段，等待用户授权**。本阶段仅完成只读审计、本地基线验证与方案设计。
> 未修改真实 VPS、未修改 DNS、未覆盖或创建生产数据库、未删除任何部署、未执行任何不可逆操作；
> 未提交 / 未推送 / 未切换分支。
> 编制时间：2026-12-06（GMT+8）｜分支：`feature/feedback-support-system`｜HEAD：`66ab2bc`

---

## 0. 执行摘要

### 0.1 最重要的结论

**当前 InstaBox 沙箱（`thevpcc`）不适合作为 7×24 生产环境。** 这是实测平台元数据与项目自身文档共同得出的结论，不是推测：

| 限制 | 实测值 | 来源 |
|---|---|---|
| 空闲自动挂起 | `autoSuspendAfterSeconds = 1800`（30 分钟） | `list_machines` / `get_machine` |
| 单次最长运行 | `maxRunMinutes = 480`（8 小时） | 同上 |
| 运行起始 | `2026-12-06T10:00:47Z`（约已运行 3 小时） | 同上 |
| 挂起后进程保留 | `processesPreserved = true` | 同上 |
| 套餐 | `free = true` | 同上 |
| 唤醒延迟 / 冷却期 | 约 45 s 唤醒；暂停后有 5–20 min、60–75 min、120–135 min 冷却 | `backend/README.md`「Operating notes」 |

项目文档自己已写明：*"This makes the sandbox suitable for development and demos only."*
**平台自带的 `ka-http.service`（3000 端口 keepalive 监听器）正是按需唤醒机制的组成部分，它不构成可用性保证，也不应被当作生产守护进程。**

因此本方案给出三个选择（详见第 7 节），并**推荐把 InstaBox 降为预发布/演示环境**，生产迁到常驻主机。

### 0.2 部署前置阻塞项（未解决前不能上线）

| # | 阻塞项 | 实测事实 | 影响 |
|---|---|---|---|
| B1 | **全部 P0–P3 成果未提交、未推送** | 分支无 upstream；`staged=54 / unstaged=31 / untracked=62`，共 110 个变更路径；HEAD 仍为 `66ab2bc` | 远端 `git clone https://github.com/wu-asia/nexora.git` 拉不到 P1/P2/P3 代码 |
| B2 | **3000 端口被平台占用** | `ka-http.service` = `python3 -m http.server 3000`，`Restart=always`；`curl 127.0.0.1:3000/health` 返回 404（SimpleHTTP） | 项目默认 `PORT=3000`，直接启动会 `EADDRINUSE`；文档中的 `instabox port publish thevpcc 3000` 会指向平台心跳页而非 API |
| B3 | **`sqlite3` CLI 未安装** | VPS 上 `command -v sqlite3` → MISSING | 现有 `backend/scripts/backup.sh` 依赖 `sqlite3 "$DB" ".backup"`，会直接失败 |
| B4 | **`backend/package-lock.json` 未被跟踪** | 文件存在（46,851 B），但 `git ls-files \| grep lock` 为空 | 文档写「the lock file is committed」并不成立；生产 `npm ci` 无法复现依赖 |
| B5 | **当前 `dist/` 没有 API 地址** | 构建时 `VITE_API_BASE_URL` 未设置 | 前端表单/工单/管理后台会降级为「请直接发邮件」，无法调用后端 |
| B6 | **正式域名 / 端口发布 URL 未确认** | 平台环境变量中无发布域名信息；`README.md` 标注「Confirm the final public domain before go-live」 | `PUBLIC_ORIGIN`、`ALLOWED_ORIGINS`、CSRF Origin 白名单、CORS 均依赖此值 |
| B7 | **本地开发机设置了 `NODE_TLS_REJECT_UNAUTHORIZED=0`** | 存在于本地 shell 环境；VPS 上不存在，项目代码 / `.env` / `.npmrc` / npm scripts 中均不存在 | 若该变量被带入生产服务环境，会静默关闭全部出站 HTTPS 证书校验 |

### 0.3 本阶段已完成的验证（本地，非上线验收）

| 项目 | 本次实测结果 |
|---|---|
| 前端构建 `npm run build` | ✅ 1613 modules，6.42 s |
| TypeScript `tsc --noEmit -p tsconfig.app.json` | ✅ 通过 |
| 后端测试 `npm --prefix backend test` | ✅ **267 / 267 pass**，0 fail / 0 skipped |
| 前端测试 `npm test` | ✅ **33 / 33 pass**（7 个测试文件） |
| 数据库 `npm --prefix backend run db:check` | ✅ `status: OK`，`integrity_check` / 外键 / 表结构通过 |

> 注意：本次构建**未带** `VITE_API_BASE_URL`，产出的 `dist/` 仍是「无 API 地址」状态。
> 生产构建必须在确定发布 URL 后重做（验收项 1）。

---

## 1. 部署前审计结果

### 1.1 本地项目（实测）

| 项 | 事实 |
|---|---|
| 前端 | Vite 5 + React 18 + TS，`build = vite build`，`outDir=dist`，`sourcemap=false`；无 `engines` 声明 |
| 前端 API 地址 | `VITE_API_BASE_URL`，**构建时**注入（`src/config/site.ts` 的 `getApiBaseUrl()`）；为空则降级 |
| SPA 路由 | `public/_redirects`: `/* /index.html 200`；**无 `public/_headers`**（缺 HSTS/CSP 等 Pages 侧响应头） |
| 后端启动 | `npm start = node src/index.js`；`engines.node >= 20`；绑定写死 `0.0.0.0` |
| 启动前置 | `getDb()` 先打开数据库并应用未完成迁移，失败则 `process.exit(1)` |
| 优雅关闭 | 已实现：`SIGINT/SIGTERM` → `server.close()` → `closeDb()` → `exit(0)`，10 s 兜底强退 |
| 超时参数 | `keepAliveTimeout=65s` / `headersTimeout=70s` / `requestTimeout=120s`（为沙箱唤醒预留） |
| 数据库 | better-sqlite3；`journal_mode=WAL`、`synchronous=NORMAL`、`foreign_keys=ON`、`busy_timeout=5000` |
| 迁移 | 001→002→003→004→005（当前 schema v5），`PRAGMA user_version` 事务保护；库版本高于代码版本会**拒绝启动** |
| 限流 | SQLite 固定窗口计数，**重启不丢失**；键含 `req.ip`，依赖 `trust proxy` 正确 |
| 可信代理 | `app.set("trust proxy", 1)`（假设恰好一跳） |
| 安全头 | 应用内已有 `no-store`、`nosniff`、`no-referrer`、`X-Frame-Options: DENY`；**无 HSTS / CSP** |
| 请求体 | `express.json({ limit: "64kb" })` + `requireJsonBody`（强制 `application/json`） |
| 健康检查 | `GET/HEAD /health`：DB 探活 + schema 版本比对，200 / 503，不暴露路径与环境变量 |
| CORS | 显式白名单 + 两个硬编码 origin（`nexora.christina.dpdns.org`、`nexora-lfb.pages.dev`），`credentials: true` |
| 管理会话 | `HttpOnly` + `Path=/api/admin` + `SameSite=None; Secure`（架构 A：跨站直连；架构 B 同源代理则改 `Lax`）；CSRF 依赖 `Origin` 白名单 + `X-CSRF-Token` |
| 邮件 | 全局 `fetch` 调 Resend；`maskEmail()` 脱敏；不记录 key / body / 验证码；8 s 超时 |
| 日志 | `console.*` → stdout/stderr；`LOG_LEVEL` 配置项存在但**未被消费**；无结构化日志、无访问日志、无告警 |

### 1.2 VPS 真实环境（本轮通过 API 只读实测）

| 项 | 实测值 |
|---|---|
| 机器 | `thevpcc` / `m_agrekneu5uyjeu3yvskxb7pbvm`，`state=running`，4 vCPU / 8 GiB / 20 GiB 持久盘 |
| 操作系统 | **Debian GNU/Linux 13 (trixie)**，内核 `6.18.60-instabox` x86_64 |
| 身份 | `uid=1000(user)`，属于 `sudo`（**免密 sudo**）与 `docker` 组 |
| PID 1 | **systemd 257**，`is-system-running = running`；`user@1000.service` 已激活，`Linger=yes` |
| Node / npm | **v22.23.3 / 10.9.9**（满足 `>=20`；本地为 v22.23.4，ABI 127 linux x64） |
| 工具链 | gcc / g++ / make / python3 3.13.5 / pkg-config / git / curl **齐全**（可编译 better-sqlite3 原生模块） |
| `sqlite3` CLI | **缺失**；但 Python `sqlite3` 模块 **3.46.1 且支持 `Connection.backup()`** |
| 进程管理器 | `systemctl` ✅；PM2 ❌；supervisord ❌ → **选 systemd，且只用这一个** |
| 反向代理 | nginx 已运行（平台自有：80 默认页，8082 反代订阅面板，8083 返回 404）；**无我们的站点配置**；caddy ❌ |
| Docker | 29.10.1 可用（备选，但不与 systemd 混用） |
| cron | `crontab` 存在，`cron.service` 运行中；`systemd` timer 更合适（但挂起时不触发） |
| 磁盘 | `/data` = `/dev/vdb` **ext4 rw,relatime**，20 GiB，可用 16 GiB；`/` 16 GiB 用 5.2 GiB |
| 项目痕迹 | `/data/nexora` **不存在**，全盘无 `package.json` / `.env` / nexora 文件 → **全新环境，无旧部署** |
| 端口占用 | 3000 = `ka-http.service`（python3 SimpleHTTP，平台 keepalive）；80/8082/8083 = nginx；22 = sshd；5901 = Xvnc |
| 出站 TLS | `curl https://api.resend.com/domains` → `code=401 ssl_verify=0`（证书校验**成功**，401 是受限 key 的预期结果） |
| 平台 TLS 变量 | `NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/instabox-proxy.crt`、`SSL_CERT_FILE`/`CURL_CA_BUNDLE`/`REQUESTS_CA_BUNDLE` 指向平台 CA；**无 `NODE_TLS_REJECT_UNAUTHORIZED`** |
| 平台 NODE_OPTIONS | `--require /usr/local/lib/instabox/headed-browser.cjs`（浏览器自动化 shim，对 API 服务无用） |

### 1.3 文档与事实冲突（需在授权后修正）

1. `backend/README.md:230` 用 `setsid nohup` 启动，且 `:249` 明确写「停止/启动后进程不会自动重启」→ 不满足第五节进程管理要求。
2. `backend/README.md:236` 的 `instabox port publish thevpcc 3000` 与实测 3000 被 `ka-http.service` 占用冲突。
3. `backend/README.md:273` 声称 `backup.sh` 可用，实测 `sqlite3` CLI 缺失，脚本必然失败。
4. `README.md:250` 写「the lock file is committed」，实测 `backend/package-lock.json` 未跟踪。
5. `.env.example` 默认 `DB_PATH=./data/nexora.db`（相对 CWD），文档/备份脚本用 `/data/nexora/data.db` → 路径不一致，systemd 下极易把库建到错误位置。
6. `README.md:311-313` 的 `git branch -M main` / `git push -u origin main` 与 P0 约束（不切分支）及当前分支不符，**不得照做**。

### 1.4 敏感信息检查

- `backend/.env` 存在但被 `.gitignore` 正确忽略；本轮只读取了键名（9 个键），**未输出任何值**。
- 全仓扫描 `re_…` / `sk-…` / AWS key / 私钥 PEM：无命中。
- `.env.example` 中 `RESEND_API_KEY=` 为空，无真实密钥。
- 代码内无 `NODE_TLS_REJECT_UNAUTHORIZED`、`rejectUnauthorized: false`、`.npmrc` 的 TLS 绕过设置。
- 结论：**项目仓库本身没有密钥泄露**，风险在于部署时如何把秘密送达主机。

---

## 2. 生产环境配置方案

### 2.1 秘密管理原则

- 所有秘密只通过 **VPS 上权限 `600` 的 `backend/.env`**（owner `user:user`）或 systemd `EnvironmentFile` 提供。
- `.env` 不进 Git；`credentials`、`*.db`、私钥、Token 不进 Git；部署前复核 `git ls-files`。
- 生成方式：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`，**三个秘密必须互不相同**。
- `config.secret()` 已强制：长度 ≥16、生产环境拒绝示例占位值、缺失即拒绝启动 → 保持不变，不降低标准。

### 2.2 生产 `.env` 模板（值均为占位，待用户填写）

```ini
# --- 运行 ---
NODE_ENV=production
PORT=3001                          # 避开被 ka-http 占用的 3000，见 3.3
DB_PATH=/data/nexora/data.db       # 绝对路径，必须落在持久盘 /data

# --- 域名与 CORS（待确认后才能定稿）---
ALLOWED_ORIGINS=https://<正式前端域名>,https://nexora-lfb.pages.dev
PUBLIC_ORIGIN=https://<正式前端域名>

# --- 秘密（必填，各自独立生成）---
IP_SALT=<32-byte-hex>
FORM_SECRET=<32-byte-hex>

# --- 管理员（P3）---
ADMIN_OWNER_EMAIL=nexoranta@gmail.com
ADMIN_SESSION_TTL_SECONDS=43200
ADMIN_SESSION_MAX_TTL_SECONDS=604800
ADMIN_COOKIE_NAME=nexora_admin
ADMIN_COOKIE_SECURE=true
ADMIN_COOKIE_SAMESITE=None
ADMIN_TOKEN=                        # 建议留空，关闭应急 Bearer 通道
ADMIN_TOKEN_ENABLED=false

# --- Resend（受限发送 key，来自受保护配置）---
RESEND_API_KEY=<受保护的发送型 key>
RESEND_FROM_EMAIL=Nexora <respond@kristina.de5.net>
RESEND_API_BASE_URL=https://api.resend.com
RESEND_TIMEOUT_MS=8000

# --- 策略默认值（保留现有产品限制，不得放宽）---
EMAIL_CODE_DAILY_LIMIT=3
EMAIL_CODE_RESEND_COOLDOWN_SECONDS=300
EMAIL_SEND_RATE_LIMIT_PER_IP=10
EMAIL_SEND_RATE_LIMIT_IP_WINDOW_SECONDS=3600
BODY_LIMIT=64kb
LOG_LEVEL=info
```

**关于 `ADMIN_COOKIE_SAMESITE` 的 A/B 口径（2026-12 更新）**：模板中的
`ADMIN_COOKIE_SAMESITE=None` + `ADMIN_COOKIE_SECURE=true` 对应**架构 A**——Cloudflare Pages
前端（`nexora.christina.dpdns.org` / `nexora-lfb.pages.dev`）**跨站直连** `https://alexmike.lxi.be`，
管理 Cookie 属第三方 Cookie。此时 `None` 与 `Secure` 必须成对出现，且 `None` 必须大写、不加引号
（小写 `none` 会被原样下发并回退为 `Lax`）。已知限制：Chrome/Edge 桌面默认设置可用；
Safari/iOS 由 WebKit 默认拦截第三方 Cookie，**不可用**；无痕模式或用户关闭 3PC 会丢弃 Cookie，
表现为「登录 200、随后后台接口 401」。

若将来改为**架构 B**（Pages Functions 同源代理 `/api`），浏览器与 API 同源，应改回
`ADMIN_COOKIE_SAMESITE=Lax`，`ADMIN_COOKIE_SECURE` 仍保持 `true`（发布地址始终为 HTTPS）。
两种架构的取值不可混用：按 B 的口径给 A 配置 `Lax` 会让管理后台登录成功但后续写操作被 Cookie 丢弃。
修改后需冷启动 / 重启进程一次才生效（配置只在启动时读取）。

**关于「Session Secret」的诚实说明**：当前架构**没有**独立的 `SESSION_SECRET`。管理会话 token 由 `crypto.randomBytes` 生成，数据库只存其 SHA-256；CSRF token 同理；需要签名的 form token 与 `emailProofToken` 使用 `FORM_SECRET`。因此本次**不新增**该变量，避免引入未被代码消费的死配置；若将来改为签名 Cookie 会话，再单独引入并轮换。

**关于管理员密码登录（2026-12 新增，可选）**：除邮箱验证码外，`/admin/login` 增加了密码登录页签，后端为 `POST /api/admin/auth/password`。**没有新增环境变量**，也不存在全局默认密码：某个地址能否用密码登录，仅取决于该账号的 `administrators.password_hash` 是否为真实 scrypt 哈希。播种账号默认写入 `random$...` 占位哈希，任何密码都无法满足。

设置方式（**只在目标机器上执行，密码不要写进 shell 历史以外的任何文件**）：

```bash
cd /opt/nexora/backend          # 按实际部署路径
# 交互输入（推荐）：两次输入，均不回显
npm run admin:password -- nexoranta@gmail.com --username nexoranta
# 或非交互：密码来自环境变量
NEXORA_ADMIN_PASSWORD='<强密码>' npm run admin:password -- nexoranta@gmail.com --username nexoranta
```

命令会：校验密码字符范围（可打印 ASCII）与长度（10–200）→ 生成 scrypt 哈希（`scrypt$16384$8$1$salt$key`）→ 地址不在白名单时**同时创建** administrators 行 → 写审计 `admin_password_created` / `admin_password_reset`。明文密码不落库、不进日志、不打印。

安全口径：失败一律返回同一个 `401 invalid_credentials`（不区分未知地址 / 禁用账号 / 未设密码 / 密码错误）；密码登录与验证码登录**共用**同一组 IP 与单账号限流；审计只记录 `method=password`。密码登录属于**较弱因子**，如需关闭某账号的密码通道，把其 `password_hash` 改回 `random$<64 hex>` 即可（或删除该账号），不影响验证码登录。

### 2.3 必须保持一致的四处

`PUBLIC_ORIGIN` ↔ `SITE_CONFIG.url`（`src/config/site.ts`）↔ `index.html` og:url ↔ `robots.txt`/`sitemap.xml`；
`ALLOWED_ORIGINS` 必须同时包含**实际前端 origin**，否则 `/admin` 的 CSRF `Origin` 校验会拒绝登录后的写操作。

---

## 3. HTTPS 与网络安全

### 3.1 `NODE_TLS_REJECT_UNAUTHORIZED` 排查结论（第四节专项）

| 位置 | 结果 |
|---|---|
| 本地开发机 shell | **存在 `NODE_TLS_REJECT_UNAUTHORIZED=0`**，配合本地 MITM 代理 `http://127.0.0.1:65242`（WorkBuddy 沙箱环境） |
| 项目代码（全仓 grep） | 无 |
| `backend/.env` 键名扫描 | 无 TLS/SSL/CA/PROXY 相关键 |
| `.npmrc`（项目与用户级） | 无 TLS 绕过设置 |
| `package.json` / `backend/package.json` scripts | 无 |
| **VPS** | **不存在**；改用 `NODE_EXTRA_CA_CERTS` + `SSL_CERT_FILE` 指向平台 CA，`ssl_verify=0` 表示校验成功 |

**结论**：问题只在本地开发环境，VPS 已经采用正确做法。正式方案：
1. 生产服务环境中**绝不**设置 `NODE_TLS_REJECT_UNAUTHORIZED`；systemd unit 显式把它清空（见第 4 节）。
2. **保留** `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`（出站 Resend 走平台代理，清掉会导致证书校验失败）。
3. 本地开发机建议改为导入代理 CA（与 VPS 一致），不要继续依赖关闭校验。
4. 上线验收项 11 增加一条启动自检：`node -e "if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')process.exit(1)"`。

> 不得把「关闭 TLS 校验」作为任何正式解决方案。

### 3.2 反向代理配置要点（推荐常驻主机方案）

应用本身**不终止 TLS**，由反代负责。关键要求：

- 只监听 443/80；后端绑定 `127.0.0.1`（`index.js` 现写死 `0.0.0.0`，需授权后引入 `LISTEN_HOST` 环境变量，默认 `127.0.0.1`，InstaBox 场景才设 `0.0.0.0`）。
- **必须透传**：`Host`、`X-Real-IP`、`X-Forwarded-For`、`X-Forwarded-Proto`、`Origin`、`Cookie`、`X-CSRF-Token`。后两项是管理后台 CSRF 的硬依赖，漏掉会导致所有写操作 403。
- `trust proxy` 保持 `1`（恰好一跳）。若平台发布端口再叠一层转发，需改为 `2` 并明确可信代理，否则 `req.ip` 全部变成代理地址，限流会误伤所有用户。
- `client_max_body_size 64k` 与后端 `BODY_LIMIT=64kb` 对齐；`proxy_read_timeout 130s` 需大于后端 `requestTimeout=120s`。
- 补安全头：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`；前端 Pages 侧建议新增 `public/_headers`（CSP 需先验证不破坏 Vite 产物）。
- 不改动平台自带 nginx 的 8082/8083 配置（属于平台管理，可能被覆盖）。

### 3.3 端口方案（B2 的处理）

- **不推荐**停用或改动 `ka-http.service`：它是平台唤醒机制的一部分，且 `Restart=always`，改动可能破坏沙箱生命周期。
- 推荐：后端使用 `PORT=3001`（或其它空闲端口），由平台 `port publish` 或自建反代暴露；发布 URL 需用户在控制台确认后填入 `VITE_API_BASE_URL`。
- 若平台只允许发布 3000，则必须在「换主机」与「改平台心跳服务」之间由用户决策，本方案不擅自改动平台服务。

---

## 4. 进程管理方案

**选型：systemd user unit（`systemctl --user`），单一进程管理器。**

理由（均来自实测）：PID 1 是 systemd 257、`user@1000.service` 已运行、`Linger=yes`、免密 sudo 可用、PM2/supervisord 均未安装、Docker 虽可用但不应与 systemd 混用。相比文档里的 `setsid nohup`，systemd 能提供自动启动、崩溃重启、日志归集、状态查询与优雅关闭。

`~/.config/systemd/user/nexora-api.service`（模板，待授权后创建）：

```ini
[Unit]
Description=Nexora API (Express + SQLite)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/data/nexora/app/backend
# .env 由应用内的 dotenv 读取；此处只补运行环境差异
Environment=NODE_ENV=production
Environment=NODE_OPTIONS=
Environment=NODE_TLS_REJECT_UNAUTHORIZED=
Environment=NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/instabox-proxy.crt
Environment=SSL_CERT_FILE=/run/instabox/secrets/ca-bundle.pem
ExecStart=/usr/local/bin/node src/index.js
Restart=always
RestartSec=5
TimeoutStopSec=15
KillSignal=SIGTERM          # 触发应用内已有的优雅关闭
StandardOutput=journal
StandardError=journal
SyslogIdentifier=nexora-api

[Install]
WantedBy=default.target
```

要点：
- `Environment=NODE_OPTIONS=` 清掉平台浏览器 shim；`NODE_TLS_REJECT_UNAUTHORIZED=` 显式置空（不等于 `"0"`，Node 不会关闭校验）。
- **不要**清掉 `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`。
- 只用这一个管理器；不启用 PM2、不再用 `nohup`。
- 运维命令：`systemctl --user enable --now nexora-api`、`status`、`restart`、`stop`；日志 `journalctl --user -u nexora-api -f`。
- 注意：systemd 能处理**进程崩溃**，但**不能对抗平台挂起 / maxRun 到点 / cooldown**（见第 7 节）。

---

## 5. 数据库备份与恢复

### 5.1 事实与风险

- WAL 模式 + `/data` 为本地 ext4 → 在线备份 API 可用；**严禁在服务写入时直接 `cp data.db`**（WAL 中可能有未 checkpoint 的已提交事务，单文件复制会得到不一致副本）。
- `synchronous=NORMAL` 在 WAL 下保证不损坏，但异常断电/强制暂停可能丢失最后几个已提交事务。若要求零丢失，需评估改为 `FULL`（有性能代价），列为待确认。
- 现有 `backup.sh` 使用 `sqlite3 .backup`，思路正确，但 **VPS 无 sqlite3 CLI**，且缺少完整性校验、恢复测试、调度、异地副本，路径也与 `.env.example` 不一致。

### 5.2 替代备份方案（无需额外安装）

VPS 自带 Python 3.13 / SQLite 3.46.1 且支持 `Connection.backup()`，可在线生成一致快照：

```python
# 设计要点（待授权后落盘为 scripts/backup.py）
src = os.environ["DB_PATH"]                       # /data/nexora/data.db
dst_dir = pathlib.Path("/data/nexora/backups")
tmp = dst_dir / f".data-{utc_stamp}.db.tmp"
con = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
out = sqlite3.connect(tmp)
con.backup(out)                                   # 在线一致性快照，正确处理 WAL
out.close(); con.close()
# 校验后再原子改名，校验失败即删除临时文件
assert sqlite3.connect(tmp).execute("PRAGMA integrity_check").fetchone()[0] == "ok"
# 版本是区间而非等值：4 = 最旧可还原 schema，5 = 本构建 schema（迁移 005）。
# 新快照还必须与源库版本严格一致，故期望值来自源库而非常量。
version = sqlite3.connect(tmp).execute("PRAGMA user_version").fetchone()[0]
assert 4 <= version <= 5
tmp.replace(dst_dir / f"data-{utc_stamp}.db")
```

- **保留策略**：最近 7 份日备 + 最近 4 份周备；删除前再次校验；总量受 16 GiB 可用空间约束。
- **调度**：`systemd --user timer`，`OnCalendar=daily`、`Persistent=true`（挂起后的补跑）。需明确：cooldown 期间 timer 仍不触发，属监控盲区。
- **异地副本**：备份目录必须再同步到另一台主机或对象存储（目标待用户确认），否则整机/沙箱丢失即数据全失。
- **日志**：备份脚本只输出文件名、大小、`integrity_check` 结果与 `user_version`，不输出任何行数据。

### 5.3 恢复流程（强制顺序）

1. `systemctl --user stop nexora-api`（停止写入）。
2. **先备份当前数据库**（即使它就是要被替换的库），命名 `data.pre-restore-<stamp>.db`。
3. 对选定备份做 `PRAGMA integrity_check` + **版本区间**校验（`4 ≤ user_version ≤ 5`：旧库由启动时迁移补齐，高于 5 属未来构建，直接拒绝）。
4. 恢复到**临时路径** `/data/nexora/restore/data.db`，用 `DB_PATH` 指向它跑 `db:check`。
5. 校验通过后原子替换正式库，保留旧库副本；**不覆盖未备份的现有库**。
6. 启动服务，`GET /health` 期望 200 且 `schemaVersion ≥ 5`；抽查工单与邮件发送记录条数。
7. 记录恢复时间、备份文件、校验结果。
8. 每季度做一次恢复演练（验收项 12）。

> 迁移注意：新版代码回退到旧代码时，若库的 `user_version` 高于代码版本，应用会**拒绝启动**。回滚必须同时回滚数据库或保留同版本代码，见第 8 节回滚计划。

---

## 6. 监控与日志

### 6.1 已有能力

- `GET/HEAD /health`：进程存活 + DB 探活 + schema 版本，200/503，响应头 `no-store`（避免缓存掩盖故障）。
- 错误日志：统一 `errorHandler`，5xx 记录 method / URL / 状态码 / 错误码 / stack；**不记录请求体**。
- 邮件异常日志：`[mail] send failed to=z***@gmail.com status=… reason=…`，收件人脱敏，不记 key / 正文 / 验证码。
- 数据库异常日志：SQLITE_* 错误记录 `req.method` + `originalUrl` + `err.code`，不回显 SQL 到客户端。
- 审计日志（P3）：登录、登出、工单状态、回复、策略变更、管理员变更；不含验证码 / Token / key。

### 6.2 缺口与建议

| 缺口 | 建议 |
|---|---|
| 无外部可用性探测 | 每 5 分钟探测 `https://<api>/health`；超时阈值 ≥ 90 s（容纳沙箱 ~45 s 唤醒），连续 3 次失败告警 |
| 无结构化日志 / `LOG_LEVEL` 未消费 | 后续统一 JSON 日志字段（time/level/route/status/code），当前先靠 journald 收集 |
| 无访问日志 | 反代层记录（**禁止**记录 body、Cookie、Authorization、X-CSRF-Token） |
| 无告警通道 | 需用户指定（邮件 / Webhook / 平台通知）；本方案不擅自配置外部通知 |
| 无磁盘 / 备份巡检 | 每日检查 `/data` 剩余空间、最新备份时间与 `integrity_check` 结果 |

**日志红线**（现有代码已基本遵守，部署时复核）：密码、验证码原文、完整 Token、`RESEND_API_KEY`、`ADMIN_TOKEN`、Cookie 头、请求体一律不得进入日志或审计表。

---

## 7. 运行环境特殊限制与替代部署方案（第八节）

### 7.1 影响矩阵

| 场景 | 影响 |
|---|---|
| **自动挂起**（30 min 无请求） | 进程冻结；进行中的 HTTP 请求与 Resend 出站调用被中断，客户端收到超时/网络错误；可能出现「验证码已发出但用户没拿到 proof token」，用户需重新验证并消耗配额 |
| **服务恢复** | 首次请求唤醒约 45 s；`processesPreserved=true` 使进程内存保留，但冷启动期间请求排队/超时；应用已把 `keepAliveTimeout` 调到 65 s 缓解 |
| **数据库安全** | WAL 文件在 ext4 持久盘，通常安全；但 `synchronous=NORMAL` + 强制暂停可能丢失最后几个事务；挂起期间不会执行备份 timer |
| **请求中断** | 前端 fetch 无统一超时/重试策略，用户可能看到失败但服务端已写入（工单/联系记录重复提交风险由前端 in-flight 保护部分缓解） |
| **后台任务中断** | 当前无长任务（限流惰性清理、邮件同步发送）；一旦挂起，这些同步操作随请求一起中断 |
| **监控盲区** | 挂起 / cooldown 期间外部探测只能看到超时，**无法区分服务故障与平台休眠**；监控本身若也部署在该沙箱同样会停摆 |
| **maxRun 到点**（480 min） | 强制暂停 + 冷却期（文档记载 5–20 → 60–75 → 120–135 min），期间请求全部失败；systemd 无法阻止 |

**明确判断**：`ka-http.service` 或任何 keepalive 脚本都只是唤醒触发器，**不能把 keepalive 当作生产可用性保证**。该环境无法承诺 SLA。

### 7.2 三个方案

**方案 A（推荐）— 常驻主机 + Cloudflare Pages**
- 后端迁至常驻云主机（Debian 12/13 + Node 22 LTS + nginx + systemd user unit + 持久盘），自定义域名 + 受信任证书（Let's Encrypt / CDN）。
- 前端继续 Cloudflare Pages，构建时设 `VITE_API_BASE_URL=https://<api 域名>`。
- 备份落盘后同步到外部存储；外部监控独立于被监控主机。
- InstaBox 保留为**预发布 / 演示 / 集成测试**环境，用于验证部署脚本。
- 优点：真正 7×24，符合第五、七、八节全部要求。

**方案 B — PaaS（Node 服务 + 托管数据）**
- 把 Node 服务部署到支持常驻进程与持久卷的平台；若平台不提供可靠本地盘，需把 better-sqlite3 迁移到托管 Postgres/Turso（属额外改造，本方案不擅自实施）。
- 优点：免运维；代价：数据库层改造与供应商绑定。

**方案 C（仅限演示）— 继续用 InstaBox**
- 明确不承诺 SLA；接受 45 s 冷启动、30 min 挂起、8 h 上限与冷却期。
- 必须做到：每日人工/外部探测唤醒、备份实时同步到外部、外部监控与告警、文档显著标注「演示环境」。
- 即便如此，**仍不满足本阶段「持续运行」目标**，需用户书面确认接受该降级。

> 方案选择是本次最需要用户决策的一项，见第 10 节。

---

## 8. 上线验收清单（授权后执行，共 12 项）

> 本阶段**一项都未执行**。以下为执行时的命令与判据。

| # | 项目 | 判据 / 命令要点 |
|---|---|---|
| 1 | 前端构建 | `VITE_API_BASE_URL=https://<api>` + `NODE_ENV=production npm run build`；检查产物中已注入 API 地址；`tsc --noEmit` 通过 |
| 2 | 后端启动 | `systemctl --user enable --now nexora-api`；`status=active`；日志含 `env=production schema=v5` |
| 3 | 数据库迁移 | `npm run db:init` → `npm run db:check`；`user_version=5`、`integrity_check=ok`、11 张表齐全、外键 0 违规 |
| 4 | 健康检查 | `curl -i https://<api>/health` → 200，`db=up`、`schema=ok`、`schemaVersion=5`、`environment=production`；`HEAD` 同样 200 |
| 5 | 联系表单提交 | 走完整「取 formToken → 发验证码 → 验证拿 `emailProofToken` → POST /api/contact 携带 token」链路 → 200；缺 token 应 400 `email_verification_required` |
| 6 | 邮箱验证码发送 | `POST /api/auth/email/send-code` 对白名单邮箱 → 200；`email_send_log` 新增 `sent` 记录；确认真实收信 |
| 7 | 邮箱验证 | `POST /api/auth/email/verify-code` → 200 且返回 `emailProofToken`；错误码重试与一次性作废行为符合 267 项测试覆盖 |
| 8 | 工单创建 | `/support` 提交 → 返回 `reference` + `accessToken`；`POST /api/feedback` 落库 |
| 9 | 工单查询 | `POST /api/feedback/lookup` 用编号+凭证 → 200；错误凭证 → 404 `invalid_credentials`；内部备注不可见 |
| 10 | 管理后台登录 | Owner 邮箱收一次性登录码 → 登录成功；Cookie 为 `HttpOnly; Secure; SameSite=None; Path=/api/admin`；缺 `X-CSRF-Token` 的写操作 → 403；未登录访问 console API → 401 |
| 11 | HTTPS 检查 | 证书链有效、`ssl_verify_result=0`、HSTS 存在、无明文 3001 对外暴露；服务进程中 `NODE_TLS_REJECT_UNAUTHORIZED` 不为 `0`；`NODE_EXTRA_CA_CERTS` 保留 |
| 12 | 备份与恢复测试 | 运行 Python 在线备份 → `integrity_check=ok`；按 5.3 流程在**临时路径**恢复 → `db:check` OK → 服务 `/health` 200；先备份现有库再切换 |

**回滚计划**：① 保留上一版代码目录与上一份数据库备份；② 回滚代码时确保 `user_version` 不高于代码版本，否则应用会拒绝启动（必要时同时恢复对应版本数据库）；③ 前端回滚到上一个 Pages 部署；④ 回滚后重跑第 4、5、8 项。

---

## 9. 风险登记与待确认事项

| 风险 / 待确认 | 影响 | 需谁确认 |
|---|---|---|
| **部署目标选择（A / B / C）** | 决定能否满足持续运行目标 | **用户（必选）** |
| 正式前端域名与 API 发布 URL | 影响 `PUBLIC_ORIGIN`、`ALLOWED_ORIGINS`、CSRF、`VITE_API_BASE_URL`、Cookie | 用户 |
| 代码提交与推送授权（B1） | 远端拉不到 P1–P3 代码 | 用户（P0 约束：不得擅自提交） |
| `backend/package-lock.json` 是否纳入提交 | `npm ci` 可复现性 | 用户 |
| Resend 发信域名 `kristina.de5.net` 是否已验证；key 为 send-only | 邮件能否送达、能否查状态 | 用户 |
| Owner 邮箱 `nexoranta@gmail.com` 与「无每日配额」例外 | 滥用面与 IP 限流权衡 | 用户 |
| 备份异地目标、监控告警渠道 | 灾备与告警闭环 | 用户 |
| 是否将 `synchronous` 从 NORMAL 调为 FULL | 零丢失 vs 性能 | 用户 |
| 是否允许引入 `LISTEN_HOST` 小改动以绑定 127.0.0.1 | 避免暴露内部端口 | 用户 |
| 是否修正 1.3 列出的 6 处文档冲突 | 文档可信度 | 用户 |
| 平台只允许发布 3000 端口时如何处理 | 与 `ka-http.service` 冲突 | 用户 / 平台支持 |

---

## 10. 等待用户授权的事项

本阶段**到此停止**。以下动作均需用户明确授权后才会执行，且不会合并执行、不会先行试探：

1. **代码固化**：按 P0 三组提交计划提交并推送当前分支（含 `backend/package-lock.json`），不切换 / 不合并分支。
2. **选择部署目标**：确认采用方案 A / B / C；若选 A，需提供常驻主机访问方式。
3. **VPS/主机侧写操作**：创建 `/data/nexora/app`、安装依赖（`npm ci --omit=dev`）、写入受保护的 `.env`（权限 600）、创建 systemd user unit 与 timer、配置反代与端口发布。
4. **DNS / Cloudflare Pages**：绑定正式域名、配置 `VITE_API_BASE_URL` 并重新构建、新增 `public/_headers`。
5. **首次数据库创建与迁移**、**备份恢复演练**、**真实验证码邮件与真实工单提交**等上线验收 12 项。
6. **文档修正**：1.3 中的 6 处冲突与 `backup.sh` 改造。

> 授权前不会：修改真实 VPS、修改 DNS、覆盖生产数据库、删除旧部署、停用平台 `ka-http.service`、进行任何不可逆操作。

---

## 附录 A：VPS 实测要点速查

```
Debian 13 trixie / kernel 6.18.60-instabox / systemd 257 / user(uid1000, sudo NOPASSWD, docker)
Node v22.23.3, npm 10.9.9, gcc/g++/make/python3.13.5 齐全, sqlite3 CLI 缺失
Python sqlite3 3.46.1 支持 Connection.backup()
/data = /dev/vdb ext4 rw,relatime, 20G (可用 16G)
3000 = ka-http.service (python3 -m http.server), 80/8082/8083 = 平台 nginx
NODE_EXTRA_CA_CERTS / SSL_CERT_FILE / CURL_CA_BUNDLE 指向平台 CA
NODE_TLS_REJECT_UNAUTHORIZED 不存在; curl api.resend.com -> 401, ssl_verify=0
autoSuspendAfterSeconds=1800, maxRunMinutes=480, processesPreserved=true, free=true
/data/nexora 不存在，无任何 Nexora 部署痕迹
```

## 附录 B：本地基线（本轮实测）

```
npm run build        -> OK, 1613 modules (未带 VITE_API_BASE_URL)
tsc --noEmit         -> OK
backend tests        -> 267 pass / 0 fail
frontend tests       -> 33 pass / 0 fail (7 files)
db:check             -> OK (user_version=4, integrity_check=ok)
git                  -> feature/feedback-support-system @ 66ab2bc, 无 upstream, 110 个变更路径未提交
```
