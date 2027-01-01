# Nexora LXI Phase 4.1 — BATCH38-B1.1 人工核验指南（用户执行，本代理不操作）

> 生成时间：2026-12-13 18:42 (+0800)
> 适用基准：HEAD `46fdc5b` / `feature/feedback-support-system`；生产 = `https://alexmike.lxi.be/`
> 本文件是**给你（用户本人）**的操作清单。我在本批**不访问面板、不登录 LXI、不读生产 `.env`、不改任何配置、不重启、不发请求**。

---

## 0. 使用前必读

### 0.1 三条铁律

1. **只读**：本清单内所有"打开/查看/复制"都不点 `Save`、`Apply`、`Restart`、`Delete`、`Pause`。凡是编辑界面，**打开看完即关闭标签页**；若界面有"取消/关闭"按钮优先点取消。
2. **一次一节**：按 A → B → C → D 顺序做，每节做完先回填 §5 表，遇到 §0.4 的停止条件立即停，不要继续下一节。
3. **不做推断**：日志里"客户端 IP 看着正常"**不能**证明 XFF 已被安全处理（见 §4.4 反例框）。只按本清单规定的字段判读。

### 0.2 可提供给我 / 必须保密

| 类别 | 具体内容 | 处理方式 |
|---|---|---|
| ✅ 可原样提供 | 任务名、类型、状态、启动命令、工作目录、Node 版本、`PORT`/`NODE_ENV`/`DB_PATH`/`DB_DRIVER`/`PUBLIC_ORIGIN`/`ALLOWED_ORIGINS`/`ADMIN_COOKIE_SECURE`/`ADMIN_COOKIE_SAMESITE` 的**值**、Apache `ProxyPass` 行、`LogFormat` 行、`ls -l` 的文件大小与 mtime、`/api/feedback/types` 的 `site.publicOrigin` 字段 | 直接粘贴 |
| ⚠️ 掩码后提供 | `Set-Cookie` 响应头（只保留 `HttpOnly; Path=…; SameSite=…; Secure; Max-Age=…`，**把 token 值替换为 `<REDACTED>`**）、access_log 行（把访客真实公网 IP 后两段打码，如 `203.0.113.x`） | 打码再粘贴 |
| ⛔ 严禁提供（也不要复制到剪贴板） | `IP_SALT`、`FORM_SECRET`、`ADMIN_TOKEN`、`RESEND_API_KEY` 的任何值；任何 Cookie 值 / CSRF Token / 会话 ID；数据库文件内容或 `sqlite3` 查询结果；`.env` 全文；SSH 私钥；面板登录密码 | **只回答"已设置 / 未设置"** |

> 判断口诀：**能描述"它是什么"，就不要贴"它长什么样"**。密钥类只回"存在且长度≥16 / 不存在"。

### 0.3 建议的准备

- 记录开始时间（后面 D 节要与日志时间窗对齐）。
- 用同一个浏览器、同一个网络出口操作，避免日志里混入其他来源。
- 需要 SSH 时用你已有的账号 `alexmike@panel.lxi.be:2222`（历史记录中的只读通道）；本清单所有 SSH 命令均为**只读命令**（`ls`/`cat`/`grep`/`ss`/`node -v`/`apachectl -S`）。

### 0.4 全局停止条件（命中任一即停）

| # | 条件 | 停在哪 |
|---|---|---|
| S1 | 面板里出现第二个 Node.js website 任务，且也指向 Nexora | 停，先记录两个任务的 Name/Type/Status/启动命令，不要改 |
| S2 | 启动命令不是 `cd /workspace/apps/nexora-test && npm start` | 停，原样复制命令，不要改 |
| S3 | 面板环境变量里有 `PUBLIC_ORIGIN` / `ADMIN_COOKIE_*` 且与文件值不同 | 停，只记录两边值，**不要删任何一边** |
| S4 | Apache 判定为"透传"XFF | 停，**不要调后端 `trust proxy` 数值**，转管理员/单独批次 |
| S5 | 任何界面提示"将重启服务/将应用更改" | 取消并停 |

---

## 1. A 节：LXI Managed Runtime / 面板

> 说明：下列菜单名与 URL 来自 2026-12-12 的历史面板观察（`nexora-test` 任务），**不是本次现场复核**。若与你看到的界面不一致，以你看到的为准，并在回填时注明"菜单名与文档不同"。

### A1 找到当前 Nexora 生产应用

| 项 | 内容 |
|---|---|
| **操作位置** | 浏览器打开 `https://panel.lxi.be/lxi-dashboard/`（历史入口带参数：`?xnavigation=0`）。左侧/顶栏找 **Scheduled tasks & workers**（历史记录中的 URL 形如 `…/lxi-dashboard/jobs.cgi?dom=17966526541590247&xnavigation=1`）。[菜单名待你确认] |
| **查看方法** | 在任务列表中找到 Name = `nexora-test` 的行，只读查看列：Name / Type / Status |
| **预期结果** | Name `nexora-test`；Type **`Node.js website`**；Status **Running**（历史值；也可能是 Ready） |
| **可提供** | Name、Type、Status 三个字段；任务列表是否只有这一条 Nexora 任务 |
| **必须保密** | 面板账号、密码、`dom=` 之类的内部 ID（可不提供，不影响判断） |
| **异常停点** | 命中 S1（存在第二个 Nexora 任务）→ 停止 |

### A2 启动命令 / 工作目录 / Node 版本

| 项 | 内容 |
|---|---|
| **操作位置** | 同一任务的详情或 **Edit task**（历史可用操作：`Recent output` / `Edit task` / `Pause` / `Delete task`）。[按钮名待你确认] |
| **查看方法** | 打开 **Edit task** 后**只读**，看 Startup command / Working directory / Runtime(Node) version 三个字段，**看完直接关闭标签页，不点 Save** |
| **预期结果** | Startup command = `cd /workspace/apps/nexora-test && npm start`；工作目录 = `/workspace/apps/nexora-test`（或等价）；Node 版本 = 平台托管版本（历史日志显示为 Node 24 系列能力，含 `node:sqlite`） |
| **可提供** | 三个字段原样文本；Node 版本号 |
| **必须保密** | 无（此三项不含密钥） |
| **异常停点** | 命中 S2（命令不同）→ 停止；命中 S5（提示将重启）→ 取消并停 |

### A3 环境变量：键名 + 非敏感值

| 项 | 内容 |
|---|---|
| **操作位置** | 任务详情里的环境变量区域，或面板的 Environment / Variables 页。[具体名称待你确认] |
| **查看方法** | 逐行记录**键名**；只有下列键可以记录**值**：`NODE_ENV`、`PORT`、`DB_PATH`、`DB_DRIVER`、`PUBLIC_ORIGIN`、`ALLOWED_ORIGINS`、`ADMIN_COOKIE_NAME`、`ADMIN_COOKIE_SECURE`、`ADMIN_COOKIE_SAMESITE`、`LOG_LEVEL`、`ADMIN_TOKEN_ENABLED` |
| **预期结果** | 历史启动日志显示平台注入 `PORT=8000`（应用默认 3000 被覆盖）。其余项按 `deploy/env.production.example` 应为：`NODE_ENV=production`、`DB_PATH=/data/nexora/data.db`（**但 LXI 实际路径见 A5，很可能不同**）、`DB_DRIVER=auto`（历史为 `node:sqlite` 显式）、`PUBLIC_ORIGIN=https://nexora.christina.dpdns.org`、`ALLOWED_ORIGINS` 含两个真实 origin、`ADMIN_COOKIE_SECURE=true`、`ADMIN_COOKIE_SAMESITE=Lax` |
| **可提供** | 上述白名单键的键+值；其余键**只报"存在/不存在"** |
| **必须保密** | `IP_SALT`、`FORM_SECRET`、`ADMIN_TOKEN`、`RESEND_API_KEY` 的值（一律只答"已设置/未设置"） |
| **异常停点** | 发现 `PUBLIC_ORIGIN` 或 `ADMIN_COOKIE_*` 出现在面板 → 命中 S3，先记录，继续做 A4 但不改任何值 |

### A4 判断"面板是否覆盖 `.env` 同名变量"

| 项 | 内容 |
|---|---|
| **操作位置** | 对比 A3 的键集合 与 C1/B1 的 `.env` 键集合 |
| **查看方法** | 同名键同时在两边出现 → 以**面板值为准**（项目使用 `dotenv`，其默认**不覆盖**已存在的 `process.env`；平台注入的变量先进入 `process.env`，故 `.env` 里的同名行不生效）。这是代码层面已验证的行为（`backend/src/config/index.js:25` 使用 `dotenv.config({path})` 默认 override=false） |
| **预期结果** | 历史上 `PORT` 就是这种关系：`.env` 写 `PORT=3000`，平台注入 `PORT=8000` → 实际监听 8000 |
| **可提供** | "哪些键在面板存在且与 `.env` 不同"的清单（只列键名与两边值） |
| **必须保密** | 无（不涉及密钥值） |
| **异常停点** | 命中 S3 → 不改任何一边，等 B2 授权后统一处置 |

> **为什么这一条重要**：如果 P1-3 的 `PUBLIC_ORIGIN=http://localhost` 同时在面板和 `.env` 存在，只改 `.env` **不会生效**——必须先确认哪一层在起作用。

### A5 生产数据库路径（不打开数据库）

| 项 | 内容 |
|---|---|
| **操作位置** | 先看 `DB_PATH` 生效值（A3/A4），再用 SSH 只读看文件元数据 |
| **查看方法** | `ls -l "<DB_PATH 的值>"`；需要时 `ls -ld "$(dirname "<DB_PATH>")"`。**只允许** `ls`/`stat` |
| **预期结果** | 文件存在、owner 为 `alexmike`、权限 600 或 644、大小 > 0；同目录应有 `-wal` / `-shm`（WAL 模式） |
| **可提供** | 路径字符串、文件大小、mtime、权限位 |
| **必须保密** | **数据库内容**：禁止 `sqlite3`、禁止 `cp`/`scp`/打包、禁止 `cat`、禁止 `strings`、禁止任何查询 |
| **异常停点** | 路径指向 `/tmp`、`/workspace` 之外的易失目录，或文件不存在 → 停止，只记录路径，不要创建/移动文件 |

### A6 运行状态与版本标识（只读日志）

| 项 | 内容 |
|---|---|
| **操作位置** | 面板 **Recent output**（历史可用） |
| **查看方法** | 只摘录最近一次启动的以下 4 类行（原文，必要时把邮箱打码）：① `listening on http://…`；② `[db] driver=…`；③ `schema=v…`；④ `cors allow-list: …`。同时记录**该段日志的时间戳**（若界面不显示时间戳，明确写"界面无时间戳"） |
| **预期结果** | `listening on http://0.0.0.0:8000`；`driver=node:sqlite`（或 auto 解析结果）；`schema=v4`；`cors allow-list:` 后面是 env 的 `ALLOWED_ORIGINS` 值（**注意**：真实放行还包含代码内置的 `BUILTIN_ORIGINS`，日志只打印 env 列表，不能据此判断"只允许 localhost"） |
| **可提供** | 上述 4 行原文 + 时间戳；进程启动距今时长（若可见） |
| **必须保密** | 日志中若出现邮箱地址、密钥片段、Cookie——打码或跳过该行 |
| **异常停点** | 日志里 `publicOrigin`/CORS 显示的值与 A3 明显矛盾，且你无法解释 → 记录后停，交我分析 |

### A7 运行时 Node 版本（可选交叉验证）

| 项 | 内容 |
|---|---|
| **操作位置** | SSH（`alexmike@panel.lxi.be:2222`） |
| **查看方法** | `node -v`；如需看应用实际解释器：`ls -l /workspace/apps/nexora-test/node_modules/.bin`（可选） |
| **预期结果** | 与你面板设置的版本一致（历史能力要求：支持 `node:sqlite`，即 Node ≥ 22.5，实际为 24 系列） |
| **可提供** | 版本号 |
| **必须保密** | 无 |
| **异常停点** | `node -v` 与面板设置差一个大版本 → 记录，不改 |

### A8 应用目录与入口（只读）

| 项 | 内容 |
|---|---|
| **操作位置** | SSH |
| **查看方法** | `ls -l /workspace/apps/nexora-test`；`grep -nE '"(start|main)"' /workspace/apps/nexora-test/package.json` |
| **预期结果** | 目录含 `package.json`、`src/`（或 `backend/` 结构）、`node_modules/`；`start` = `node src/index.js`；`main` 可为空 |
| **可提供** | `start`/`main` 两行原文、目录顶层条目名 |
| **必须保密** | 不要 `cat .env`、不要列 `.env` 内容；不要打包上传目录 |
| **异常停点** | 目录里出现 `server/` 与 `backend/` 并存且 `start` 指向 `server/` → 记录两者 mtime，停止（历史 P1-0 已撤销，但部署来源仍需确认） |

---

## 2. B 节：Cookie

### B1 配置文件中的值（你读，只回两行）

| 项 | 内容 |
|---|---|
| **操作位置** | SSH：`/workspace/apps/nexora-test/.env`（历史基线 639B，owner `alexmike`） |
| **查看方法** | `grep -nE '^ADMIN_COOKIE_(SECURE|SAMESITE|NAME)=' /workspace/apps/nexora-test/.env`（**只 grep 这三行**，不要 `cat` 全文） |
| **预期结果** | 历史记录为 `ADMIN_COOKIE_SECURE=false`、`ADMIN_COOKIE_SAMESITE=Lax`（若已按 BATCH8 方案改过则为 `true` / `None`） |
| **可提供** | 这两行**原文**（它们不是秘密） |
| **必须保密** | 同文件里的 `IP_SALT`/`FORM_SECRET`/`ADMIN_TOKEN`/`RESEND_API_KEY`（不 grep 它们即可） |
| **异常停点** | 出现多行同名键（如两行 `ADMIN_COOKIE_SAMESITE`）→ 记录行号与值，停止（后者覆盖前者，需按 C2 的方法处理） |

### B2 面板中的同名值

| 项 | 内容 |
|---|---|
| **操作位置** | 同 A3 |
| **查看方法** | 找 `ADMIN_COOKIE_SECURE` / `ADMIN_COOKIE_SAMESITE` 是否在面板出现 |
| **预期结果** | 若出现，其值**优先于** `.env`（见 A4 原理） |
| **可提供** | 键值（这两个不是秘密） |
| **必须保密** | 无 |
| **异常停点** | 两边不一致 → 记录，不改（命中 S3） |

### B3 最终 HTTP 响应头（唯一权威）

| 项 | 内容 |
|---|---|
| **操作位置** | 你自己浏览器的 DevTools（F12） |
| **查看方法 A（推荐，不发信、不登录）** | DevTools → **Application**（应用）→ **Cookies** → 选 `https://alexmike.lxi.be` → 找 `nexora_admin` 行，读取 `SameSite`、`Secure`、`Path`、`HttpOnly`、`Expires/Max-Age` 列。若你已有未过期会话，这里就直接显示**浏览器实际持有的属性** |
| **查看方法 B（需要一次真实登录，会发验证码邮件，需你自己判断是否要做）** | DevTools → **Network** → 完成登录 → 点 `/api/admin/auth/…` 请求 → Response Headers 的 `set-cookie` |
| **预期结果** | 目标态（架构 B/或已修 A）：`HttpOnly; Path=/api/admin; SameSite=None; Secure; Max-Age=43200`（**A 架构**）或 `SameSite=Lax; Secure`（**B 架构**）。历史实测为 `SameSite=Lax` 且**无 `Secure`** |
| **可提供** | **只提供属性串**，token 值替换为 `<REDACTED>`，例如：`nexora_admin=<REDACTED>; HttpOnly; Path=/api/admin; SameSite=Lax; Max-Age=43200` |
| **必须保密** | Cookie 值本身、`X-CSRF-Token`、任何会话标识；**不要把 `set-cookie` 整行连同值粘贴出去** |
| **异常停点** | 看到 `SameSite=None` 但**没有** `Secure` → 记录并停止（浏览器会静默丢弃，属高危组合）；看到 `Domain=` 也记录（当前设计应为 host-only） |

### B4 区分配置值 / 环境变量值 / 最终生效值

| 层 | 来源 | 怎么取 | 权威性 |
|---|---|---|---|
| L1 配置文件 | `.env` | B1 | 仅当同名变量未在 `process.env` 存在时生效 |
| L2 平台注入 | 面板环境变量 | B2 | **优先于 L1**（dotenv 不覆盖） |
| L3 代码默认 | `backend/src/config/index.js:158-163` | 已知：生产 `SECURE=true`、`SAMESITE=None` | 最低（两边都没设时才用） |
| L4 **最终生效** | 浏览器响应头 | B3 | **唯一判据** |

判读规则：**只信 L4**。L1–L3 只用于解释"为什么 L4 是这个值"。

### B5 值 → 后果对照（用来判断当前是否可用）

| L4 实测组合 | 架构 A（跨站，现状） | 架构 B（同源代理） |
|---|---|---|
| `SameSite=Lax` + 无 `Secure` | ❌ **管理端必 401**（Cookie 不随跨站请求发送）+ 缺 Secure | ⚠️ 可用但应补 `Secure` |
| `SameSite=Lax` + `Secure` | ❌ 仍 401（SameSite 是主因） | ✅ 正常 |
| `SameSite=None` + 无 `Secure` | ❌ 浏览器**静默丢弃** Cookie | ❌ 同左 |
| `SameSite=None` + `Secure` | ✅ Chrome/Edge 可用；Safari/Firefox 因第三方 Cookie 阻断**仍不可用** | ✅ 正常（此时 Lax 更优） |

> 若 B3 显示的是第一行（`Lax` 无 `Secure`），说明 **P1-2 在生产仍是未修复状态**，管理后台当前不可用；这属于 B2 批次的修复目标，本批不改。

### B6 保密边界小结

- 可以给：`SameSite` / `Secure` / `Path` / `HttpOnly` / `Max-Age` 这些**属性名与值**。
- 不可以给：`nexora_admin=` 后面的字符串、`X-CSRF-Token`、`Authorization: Bearer …`、面板会话 Cookie（那是面板自己的登录态）。

---

## 3. C 节：PUBLIC_ORIGIN

### C1 文件中的值

| 项 | 内容 |
|---|---|
| **操作位置** | SSH：`/workspace/apps/nexora-test/.env` |
| **查看方法** | `grep -nE '^PUBLIC_ORIGIN=' /workspace/apps/nexora-test/.env` |
| **预期结果** | 历史为 `PUBLIC_ORIGIN=http://localhost`；目标值 `https://nexora.christina.dpdns.org` |
| **可提供** | 该行原文 |
| **必须保密** | 同文件其他密钥行（不 grep） |
| **异常停点** | 见 C2 |

### C2 重复键 / 覆盖检查（P1-3 的关键分支）

| 项 | 内容 |
|---|---|
| **操作位置** | 同上 |
| **查看方法** | `grep -c '^PUBLIC_ORIGIN=' /workspace/apps/nexora-test/.env` |
| **预期结果** | 输出 **`1`** |
| **可提供** | 计数结果；若 >1，给出行号与各行值 |
| **必须保密** | 无 |
| **异常停点** | 计数 >1 → 停止。**后者覆盖前者**，且 `dotenv` 的解析顺序决定最终值；不要手动删行，交 B2 统一处理 |

### C3 面板中的同名值

| 项 | 内容 |
|---|---|
| **操作位置** | 同 A3 |
| **查看方法** | 看面板是否存在 `PUBLIC_ORIGIN` |
| **预期结果** | 若存在则**优先**于 `.env`（A4 原理） |
| **可提供** | 键值 |
| **必须保密** | 无 |
| **异常停点** | 面板与文件不同 → 记录两者，继续 C4（**以 C4 为最终判据**） |

### C4 最终生效值（对外可观测，只读）

| 项 | 内容 |
|---|---|
| **操作位置** | 浏览器直接打开：`https://alexmike.lxi.be/api/feedback/types`（GET，只读） |
| **查看方法** | 在返回的 JSON 中找 `"site":{"publicOrigin":"…"}` |
| **预期结果** | 目标：`"publicOrigin":"https://nexora.christina.dpdns.org"`；当前历史实测：`"publicOrigin":"http://localhost"` |
| **可提供** | 只提供 `site.publicOrigin` 这一个字段值 + 请求时间 |
| **必须保密** | 无（此接口本就对外公开，无密钥） |
| **异常停点** | C1、C3 都显示已正确、但 C4 仍是 `http://localhost` → **停止**，记录 `GET /health` 的 `uptimeSeconds`（用于判断进程是否在改配置前启动、尚未重启） |

> 说明：`PUBLIC_ORIGIN` 只影响两处——① 本接口返回给前端的站点地址；② 管理端 CSRF 的 Origin 白名单（`backend/src/middleware/adminSession.js:63-67`）。**它不参与 Cookie 生成，也不参与 CORS 放行**（CORS 靠 `ALLOWED_ORIGINS` + 代码内置两个 origin）。因此不要用它来解释 Cookie 问题。

### C5 推荐值与改动边界

- 推荐值：`https://nexora.christina.dpdns.org`（无尾斜杠）。
- **本批不改**。改动属 B2 批次（需备份 `.env` + 记录 sha256 + 一次重启）。
- 若你倾向保留 `http://localhost` 做本地联调：不行——生产值会被下发给访客，且会把 `http://localhost` 留在 CSRF 白名单里。

---

## 4. D 节：Apache / X-Forwarded-For

> D 节全部为只读命令，**不改 vhost、不 reload、不改日志格式**。若你的账号无权读 Apache 配置，请只做 D1/D5，其余标"无权限"后交给 LXI 管理员。

### D1 找到对应域名的 VirtualHost

| 项 | 内容 |
|---|---|
| **操作位置** | SSH（`alexmike@panel.lxi.be:2222`）；该主机响应头为 `Server: Apache` + `X-Powered-By: PleskLin`，疑为 Plesk 托管 [I] |
| **查看方法** | ① `apachectl -S 2>&1 \| head -40`（看 vhost 列表与配置文件路径）；② 若受限：`ls -l /var/www/vhosts/system/alexmike.lxi.be/conf/ 2>&1`；③ 兜底：`grep -rls "alexmike.lxi.be" /etc/apache2 /etc/httpd /var/www/vhosts 2>/dev/null \| head`。**路径为推断，若不存在请以 `apachectl -S` 输出为准** [待确认] |
| **预期结果** | 找到 `ServerName alexmike.lxi.be` 的 vhost 块及其 `DocumentRoot` / `ProxyPass` |
| **可提供** | vhost 配置文件**路径**；`ServerName` 行；`ProxyPass` / `ProxyPassMatch` 行原文 |
| **必须保密** | 配置文件里若含认证、证书私钥路径内容——只给路径不给内容；`SSLCertificateKeyFile` 一律不提供 |
| **异常停点** | 找不到 vhost（或 `apachectl -S` 无权限）→ 停，转 LXI 管理员（W1） |

### D2 确认反向代理目标与 Node 监听端口

| 项 | 内容 |
|---|---|
| **操作位置** | 同上 vhost 文件 + 本机监听表 |
| **查看方法** | `grep -nE "ProxyPass\|ProxyPassMatch\|ProxyPreserveHost" <vhost 文件>`；再看监听：`ss -lntp 2>/dev/null \| grep -E ':(8000\|3001\|80\|443)'` |
| **预期结果** | `ProxyPass / http://127.0.0.1:8000/`（或 `/api` 前缀转发到 8000）。**历史日志明确 `listening on http://0.0.0.0:8000`**，因此 8000 才是 Nexora 端口 |
| **可提供** | `ProxyPass` 行、监听地址列（`127.0.0.1:8000` 或 `0.0.0.0:8000`）、以及 8000 是否只监听回环 |
| **必须保密** | 无 |
| **异常停点** | **若看到 3001**：注意历史 BATCH38-A 曾把 `0.0.0.0:3001` 误判为 Nexora 端口，实际那是 InstaBox 沙箱上的 Uptime Kuma 容器（BATCH38-B0 已撤销该结论）。记录但不要据此下结论 |

### D3 判定 Apache 对 XFF 是「覆盖 / 追加 / 透传」

**方法 1（首选，零新增请求，直接复用历史探针）**

2026-12-13 约 17:5x（BATCH38-A 期间），曾向 `https://alexmike.lxi.be/api/feedback/types` 发过一次**带伪造头** `X-Forwarded-For: 203.0.113.9` 的 GET 请求。请在日志里检索这个标记：

```bash
grep -n "203.0.113.9" <你的 access_log 路径> | tail -5
```

| 日志中看到 | 判定 | 含义 |
|---|---|---|
| `203.0.113.9, <真实IP>`（真实 IP 在后） | **追加** | ✅ 安全：Express `trust proxy=1` 取最右段 = 真实 IP |
| 只有 `<真实IP>` | **覆盖** | ✅ 安全：伪造值被丢弃 |
| 只有 `203.0.113.9` | **透传** | ❌ **高危**：`req.ip` 完全由客户端决定 → 全部 IP 限流可被绕过 |
| 完全没记录该字段 | 无法判定 | 转 D4（日志格式问题） |

**方法 2（静态，看显式指令）**

```bash
grep -nE "RequestHeader .*X-Forwarded-For|RemoteIPHeader|RemoteIPInternalProxy|ProxyAddHeaders|SetEnvIf .*X-Forwarded" <vhost 文件>
```

- 有 `RequestHeader set X-Forwarded-For …` 或 `RemoteIPHeader X-Forwarded-For` + `RemoteIPInternalProxy` → **覆盖/受控**（✅）
- 什么都没有 → 依赖 Apache 默认行为（`mod_proxy_http` 通常**追加**），但仍需方法 1 的日志证据，**不要凭默认值下结论**

**方法 3（可选，需另行授权，本批不执行）**：自己发一次同款只读 GET 带伪造 XFF，再查日志。属于"新增生产请求"，需你明确同意后由我在后续批次执行或你手动执行。

> ⚠️ **不能**用"普通客户端 IP 字段"来证明 XFF 安全 —— 见 D4 反例框。

### D4 确认日志格式是否真的记录 XFF

| 项 | 内容 |
|---|---|
| **操作位置** | Apache 主配置（如 `/etc/apache2/apache2.conf`、`/etc/httpd/conf/httpd.conf`）与 vhost |
| **查看方法** | `grep -nE "LogFormat\|CustomLog" <配置文件>` |
| **预期结果** | 目标格式里必须含 `%{X-Forwarded-For}i`；若只有 `%a` / `%h` / `%{X-Real-IP}i`，则**无法**判定 XFF |
| **可提供** | `LogFormat` 与 `CustomLog` 两行原文 |
| **必须保密** | 无 |
| **异常停点** | 格式不含 `%{X-Forwarded-For}i` → 标记"需改日志格式才能验证"，**不要自己改**（属配置改动，需授权；也不要用 `%a` 代替） |

> **反例框（务必记住）**
> `%a`（客户端地址）显示的是"**与 Apache 建连的地址**"。在单层反代下它**恰好**是真实客户端，看起来"一切正常"——但它**不携带任何关于 XFF 被如何处理的信息**。
> 结论：**`%a` 正常 ≠ XFF 已安全处理**。只有当 ①日志里出现了 XFF 字段本身，或 ②配置中有显式覆盖指令，才能判定。

### D5 端口暴露面（防绕过代理）

| 项 | 内容 |
|---|---|
| **操作位置** | SSH |
| **查看方法** | `ss -lntp 2>/dev/null \| grep -E ':8000\|:3001'`；防火墙：`sudo ufw status 2>/dev/null` 或 `iptables -S 2>/dev/null \| head -20`（无权限则跳过） |
| **预期结果** | 8000 只监听 `127.0.0.1` 或仅内网；**不应**出现 `0.0.0.0:8000` 且公网可达 |
| **可提供** | `ss` 输出中 8000/3001 的本地地址列（如 `127.0.0.1:8000`）；防火墙是否启用（是/否） |
| **必须保密** | 无 |
| **异常停点** | 显示 `0.0.0.0:8000` 且你能从外网直连 → 记录，**不要自行改 bind 或加防火墙**（可能是 Apache 跨机反代，改了会断链），交管理员 |

### D6 D 节小结回填

| 结论项 | 你的回填 |
|---|---|
| XFF 行为 | 覆盖 / 追加 / 透传 / 无法判定 |
| 依据 | 日志行（打码）或配置指令 |
| 反代目标 | `http://<host>:<port>` |
| 8000 是否仅回环 | 是 / 否 / 未知 |
| 日志是否记录 XFF | 是（含 `%{X-Forwarded-For}i`）/ 否 |

---

## 5. 回填汇总表（做完直接复制这张表给我）

> 只填值，不要贴 `.env` 全文。

| # | 项 | 值 |
|---|---|---|
| A1 | 任务 Name / Type / Status | `nexora-test` / `Node.js website` / （ ） |
| A2 | Startup command | （原文） |
| A2 | 工作目录 / Node 版本 | （ ）/（ ） |
| A3 | 面板 env 键清单（只列键名） | （ ） |
| A3 | `PORT` / `NODE_ENV` | （ ）/（ ） |
| A3 | `DB_PATH` / `DB_DRIVER` | （ ）/（ ） |
| A4 | 面板是否覆盖 `.env` 同名键 | 是（哪些键）/ 否 |
| A5 | 库文件路径 / 大小 / mtime / 权限 | （ ） |
| A6 | `listening on …` 行 | （原文） |
| A6 | `schema=v…` / `driver=…` | （ ） |
| A6 | 日志时间戳 | （或"界面无时间戳"） |
| A8 | `package.json` 的 `start` | （原文） |
| B1 | `.env` 的 `ADMIN_COOKIE_SECURE` / `SAMESITE` | （ ）/（ ） |
| B2 | 面板是否有同名键 | 有（值）/ 无 |
| B3 | 浏览器 Cookie 属性串（token 打码） | `nexora_admin=<REDACTED>; …` |
| B3 | 观察方式 | DevTools→Application / Network（若用了登录，注明） |
| C1 | `.env` 的 `PUBLIC_ORIGIN` | （ ） |
| C2 | `grep -c '^PUBLIC_ORIGIN='` | （1 / 其他） |
| C3 | 面板是否有 `PUBLIC_ORIGIN` | 有（值）/ 无 |
| C4 | `/api/feedback/types` 的 `site.publicOrigin` | （ ） |
| C4 | 同时刻 `/health` 的 `uptimeSeconds` | （ ） |
| D1 | vhost 路径 / `ServerName` | （ ） |
| D2 | `ProxyPass` 行 / 8000 监听地址 | （ ）/（ ） |
| D3 | XFF 行为 + 依据 | 覆盖/追加/透传/无法判定；（日志行或指令） |
| D4 | LogFormat 是否含 `%{X-Forwarded-For}i` | 是 / 否 |
| D5 | 8000 是否公网可达 / 防火墙状态 | （ ）/（ ） |

---

## 6. 我收到回填后的判定树

| 你的回填 | 我的结论 | 下一步（需你授权） |
|---|---|---|
| B3 = `Lax` 无 `Secure` | P1-2 未修复，管理端不可用 | B2：env 改 `SECURE=true` + `SAMESITE=None` → 重启 → 只读验收 |
| B3 = `None` 无 `Secure` | 高危组合，Cookie 被丢弃 | 同上，且优先修复 |
| B3 = `None` + `Secure` | 架构 A 已正确 | 仅需记录 Safari/Firefox 限制 |
| C4 = `http://localhost` | P1-3 未修复 | B2：改 `PUBLIC_ORIGIN`（若面板也设了，两处一起）→ 重启 → 复验 C4 |
| C4 已正确但 A6 显示旧进程 | 进程未重启或跑了旧构建 | 先确认重启，再复验 |
| D3 = 透传 | **P1-1 确认成立** | 停代码改动；由管理员在 Apache 覆盖 XFF；之后才评估 `trust proxy` |
| D3 = 覆盖/追加 | P1-1 当前安全 | 仅建议加测试与注释，不改值 |
| D3 = 无法判定（无 XFF 字段） | 证据不足 | 需授权改日志格式或做一次带标记的 GET |

---

## 7. 本批未做的事（对照你的安全要求）

| 要求 | 状态 |
|---|---|
| 不访问面板 / 不登录 LXI | ✅ 未访问 |
| 不读生产 `.env` | ✅ 未读取（本文件中的历史值均来自既有报告记录） |
| 不读/输出密码、API Key、Cookie、Session、DB 内容 | ✅ 未读取任何值 |
| 不修改任何配置 | ✅ 无写操作 |
| 不重启服务 | ✅ 未重启 |
| 不运行测试写请求 | ✅ 0 次请求（本批连只读公网请求也未新增） |
| 不做生产管理员登录或邮件测试 | ✅ 未做 |
| 不改 Git 分支/索引/提交/PR | ✅ 未改 |
| 不部署、不操作 Cloudflare / DNS | ✅ 未操作 |

**说明**：文中所有菜单名、按钮名、Apache 路径均标注了来源（历史观察）或"待确认"，未编造。若你的界面与描述不同，请以实际为准并告知差异。

**已停止，等待你回填 §5 或授权进入 BATCH38-B2。**
