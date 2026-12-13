# NEXORA LXI 迁移 Phase 4.1 — BATCH22 报告

## C3：部署脚本只读审计

- **批次**：BATCH22
- **日期**：2026-12-13 11:30 GMT+8
- **性质**：**严格只读** — 未修改、未暂存、未提交、未执行任何脚本、未访问任何外部服务

---

## 〇、前置状态核对（要求一）

| 项 | 预期 | 实测 | 结果 |
|---|---|---|---|
| 分支 | `feature/feedback-support-system` | `feature/feedback-support-system` | ✅ |
| HEAD | `94030f9a542a79925134f8581b3639cf365a9bef` | `94030f9a542a79925134f8581b3639cf365a9bef` | ✅ |
| C1 / C2 本地提交 | 已完成 | `94030f9 → 8a61f85 → 66ab2bc` | ✅ |
| `deploy/` 未跟踪文件数 | 8 | 8 | ✅ |
| `docs/` 属 C4，不进入本批 | — | 33 个 `??`，本批未触碰 | ✅ |
| 未提交源码修改 | 无 | `git diff --name-only` 为空 | ✅ |
| 暂存区 | — | 0 | ✅ |

`deploy/` 文件磁盘 mtime 均为 **2026-12-06 21:44–21:49**，审计期间未发生变化。

---

## 一、8 个文件完整清单（要求五）

| # | 文件 | 权限 | 字节 | SHA256（前 12） | 行数 |
|---:|---|---:|---:|---|---:|
| 1 | `deploy/README.md` | 644 | 3468 | `5bb1f3e1738d` | 51 |
| 2 | `deploy/backup.py` | **755** | 3871 | `50f1cc1a193d` | 116 |
| 3 | `deploy/env.production.example` | 644 | 2452 | `bd98fd33d842` | 54 |
| 4 | `deploy/nexora-api.service` | 644 | 2495 | `aa641b2c66e7` | 58 |
| 5 | `deploy/nexora-backup.service` | 644 | 841 | `718b2e127783` | 20 |
| 6 | `deploy/nexora-backup.timer` | 644 | 743 | `27ff9b723d8d` | 20 |
| 7 | `deploy/restore.sh` | **755** | 2827 | `38488c89e107` | 73 |
| 8 | `deploy/smoke-test.sh` | **755** | 5367 | `7039b93cd575` | 98 |

合计 490 行。Git 索引中 `deploy/` 路径数 **0**（8 个文件全部未跟踪，属 C3，尚未入库）。

---

## 二、各脚本用途与调用关系（要求五）

```
                     ┌─ 人工授权后 ─→ instabox port publish（用户在已登录机执行）
nexora-api.service ──┤
  (ExecStart node     ├─ 提供 /health、/api/* 供 smoke-test.sh 远程探测
   src/index.js)      └─ 提供本地 DB 供 backup.py 在线快照

nexora-backup.timer ──→ nexora-backup.service ──→ python3 backup.py
  (每日 03:17Z)          (oneshot)                 ├─ sqlite3.Connection.backup()
                                                   ├─ validate(integrity + user_version=4)
                                                   ├─ 原子 replace → backups/data-<stamp>.db
                                                   └─ prune（保 7 日 + 4 周，删前再校验）

restore.sh（人工单次，带备份文件参数）
  → stop api → 保全当前库含 WAL/SHM → 校验备份 → 临时副本 db:check
  → 原子替换 → start api → /health 探活

smoke-test.sh（人工单次，运维机本地）
  → /health → 只读 GET → 负向用例（无写入）→ [需 TEST_EMAIL] 真实发信 + 写入 → 人工核对 DB
```

- `env.production.example` → 授权后由用户填写真实值，落 `/data/nexora/secrets/api.env`（600），被 api.service 与 backup.service 通过 `EnvironmentFile` 注入。
- `README.md` 是阶段一草案说明，明确声明"未部署/未启用/未提交"，列出合规红线与应用顺序。

---

## 三、十项审计目标逐项结论

### 1. 项目根目录识别
- `nexora-api.service`：`WorkingDirectory=/data/nexora/app/backend` + `ExecStart=/usr/local/bin/node src/index.js`（相对路径）—— **正确**，前提是代码按 README 布局放置。
- `backup.py`：默认 `DB_PATH=/data/nexora/data.db`、`BACKUP_DIR=/data/nexora/backups`，均可由环境变量覆盖；systemd `EnvironmentFile` 注入同名变量，一致。
- `restore.sh`：`APP_DIR=/data/nexora/app/backend`，`npm --prefix "$APP_DIR" run db:check` —— **正确**。
- **风险**：`config/index.js:89` 的代码默认值是 `path.resolve(optional("DB_PATH","./data/nexora.db"))`，即相对 backend 工作目录的 `./data/nexora.db`，与部署文档的 `/data/nexora/data.db` **不同**。生产靠 `EnvironmentFile` 显式覆盖才一致；若该文件缺失或漏配 `DB_PATH`，API 会写 `./data/nexora.db` 而备份/恢复脚本仍指向 `/data/nexora/data.db`，形成**静默的双库**。

### 2. Node 版本与依赖安装
- README 步骤 3 写 `npm ci --omit=dev`（或 `npm install --omit=dev`）。但根 `.gitignore` 忽略 `package-lock.json`（BATCH16/17 已确认云端无根 lock），**未跟踪的 lock 不在仓库**——若代码送达方式不含 lock，`npm ci` 必然失败，只能 `npm install`。此项 README 已标注"见报告 B4"，但脚本层面无自动兜底。
- service 未指定 Node 版本管理（无 nvm 路径），直接 `/usr/local/bin/node`（LXI 实测 v22.23.3 在此）。普通 VPS 若用 nvm/apt 安装，路径不同需改 → 见第 8 项。
- **未发现** `NODE_TLS_REJECT_UNAUTHORIZED=0`；反而显式 `Environment=NODE_TLS_REJECT_UNAUTHORIZED=`（清空），符合硬约束。

### 3. 生产环境变量与密钥泄露
- `env.production.example` **全部值为占位符或空**：`IP_SALT=<32-byte-hex-1>`、`FORM_SECRET=<32-byte-hex-2>`、`ADMIN_TOKEN=`、`RESEND_API_KEY=` —— **无真实密钥**（已逐行确认）。
- 但含**真实业务标识**：`ADMIN_OWNER_EMAIL=nexoranta@gmail.com`、`RESEND_FROM_EMAIL=Nexora <respond@kristina.de5.net>`，及内置域名 `nexora.christina.dpdns.org`、`nexora-lfb.pages.dev`。这些进 Git 后是公开信息，非密钥，但属 P2 隐私暴露。
- `backup.py` 日志只输出文件名/大小/integrity/user_version，**不输出任何行数据**；`restore.sh` 也不打印 DB 内容（只读查询命令仅在 smoke-test 中提示人工执行）。✅
- **smoke-test.sh 会 echo 服务端响应**（`$SEND`、`$POST`、`$TOKEN_JSON` 等），其中可能含 `emailProofToken`、`formToken`。这是**一次性人工工具、非服务日志**，但仍会在终端历史留下短期凭证 → P2。

### 4. SQLite 路径与误删/覆盖风险
- `backup.py`：源连接 `mode=ro`（只读），`Connection.backup()` 在线一致性快照（正确处理 WAL），**不 `cp` 生产库**；先写 `.tmp` → `validate` → `tmp.replace(target)` 原子改名；失败删 tmp。**不会触碰生产库**。✅
- `backup.py:prune()`：仅删 `BACKUP_DIR` 下匹配 `data-*.db` 的**旧备份**，且删前再次 `validate`。若某个旧副本损坏则 `sys.exit(1)` 终止（fail-closed，安全但会中断该次备份任务）——P2。
- `restore.sh`：**有意覆盖生产库**，但顺序严格：停服 → 保全当前库及 `-wal`/`-shm` 到 `pre-restore-<stamp>` → 校验备份 → 临时副本 `db:check` → 原子替换 → 启服 → `/health`。**绝不覆盖未备份的现有库**。✅
  - 残留风险：`cp -a "$TEST_DB" "${DB_PATH}.new"` + `mv` 只替换主库文件；若停服后仍残留 `data.db-wal`/`data.db-shm`（异常退出场景），新主库可能被旧 WAL 污染。步骤 2 已把它们备走，但**未从原位置清除**。→ P1（恢复正确性）。
- `backend/scripts/backup.sh`（**已入库的旧脚本**）仍用 `sqlite3 CLI .backup` + `rm -f`，而 VPS 实测无 `sqlite3` CLI → 该脚本在目标环境**必然失败**。`deploy/backup.py` 正是其替代品，但两者目标同名目录共存，运维若误用旧脚本会踩坑 → INFO/P2。

### 5. 备份与恢复逻辑
- 备份：在线快照 + integrity_check + user_version 校验 + 原子改名，设计正确。✅
- 保留策略：7 日 + 4 周（按 ISO 周去重），逻辑清晰；但 `daily` 与 `weekly` 可能有重叠，`keep` 用 set 去重正确。✅
- 恢复：`db:check` 存在（`backend/package.json: db:check → node scripts/db-init.js --check`），校验版本断言 `== 4`，与 `/health` 的 `LATEST_VERSION`（ migrations 001–004，最新 4）一致。✅
- **共同硬编码** `EXPECTED_USER_VERSION=4` / `assert version==4`：未来 schema 升到 5 时备份与恢复都会失败（fail-closed，但需同步改三处）→ P2 可维护性。
- 备份目录与生产库同在 `/data` 一块盘（timer 注释亦承认），整机丢失即全失，无异地副本 → INFO（已知限制）。

### 6. 危险命令
- **无 `rm -rf`**。`backup.py` 用 `path.unlink()`（仅删备份目录内旧副本，删前校验）；`restore.sh` 用 `cp -a` + `mv`（覆盖前强制备份+校验）；`smoke-test.sh` 只发 HTTP 请求。✅
- `restore.sh:25` `systemctl --user stop nexora-api.service || fail` —— 停服是恢复的必要前置，且紧随其后先备份当前状态，符合"绝不覆盖未备份库"红线。✅
- 唯一"写生产库"的动作（restore 步骤 5 的 `mv`）被四道校验前置，设计审慎。
- 未发现未经确认的清理、重置、格式化、覆盖系统文件或 `curl | sh` 类命令。✅

### 7. 硬编码路径 / 用户名 / 系统环境
| 位置 | 硬编码 | 影响 |
|---|---|---|
| backup.py / restore.sh / env example | `/data/nexora/{data.db,backups,backend,restore}` | 与已知 VPS 布局一致；`backup.py`/`restore.sh` 可用环境变量覆盖，**env example 的 DB_PATH 为固定值** |
| nexora-api.service | `/usr/local/bin/node` | LXI 实测 Node v22.23.3 在此路径；普通 VPS 可能不同 → P2 |
| nexora-backup.service | `/usr/bin/python3` | 常见路径，普通 VPS 通常可用 |
| nexora-api.service | `NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/instabox-proxy.crt`、`SSL_CERT_FILE`/`CURL_CA_BUNDLE=/run/instabox/secrets/ca-bundle.pem` | **InstaBox 专属**，普通 VPS 无这些文件 → P1（迁移前必须处理） |
| README.md | `thevpcc`、端口 `3001`、`ka-http.service` | 均为 LXI 沙箱专属，文档层已说明 |
| smoke-test.sh | `API_BASE` 由运行时注入，无写死域名 | ✅ |

用户名 `user` 仅在 README 描述 `chown user:user` 出现，脚本内无硬编码用户。

### 8. LXI 与普通 VPS 兼容性
- **LXI（当前目标）**：设计完全贴合。端口 3001 空闲、`ka-http.service`（3000）不触碰、CA 证书路径实测存在、Python 3.13 自带 sqlite3 支持 `Connection.backup()`、`Persistent=true` 仅补跑不保活 —— 与记忆中的合规红线一致。✅
- **普通 VPS 迁移**：
  - 需删除/替换三行 InstaBox CA 环境变量（否则 Node/openssl 找不到文件，可能启动失败或证书校验异常）→ P1；
  - `ExecStart=/usr/local/bin/node` 需按目标机 node 路径调整 → P2；
  - 缺少异地备份（timer 注释已承认）→ 迁移时应补 → P2；
  - systemd user unit + Linger=yes 模式在普通 VPS 同样可行，需确保 `loginctl enable-linger` → INFO；
  - 整体结构（unit + backup + restore + smoke）可复用，改造量小。✅

### 9. 执行权限（磁盘现状）
- 磁盘上 3 个脚本为 **755**：`backup.py`、`restore.sh`、`smoke-test.sh`；其余 5 个为 644（文档/template/unit/timer，无需可执行）。✅ 磁盘权限正确。
- **但 Git 索引当前 `100755` 文件数为 0，且 `core.filemode=false`** —— 这意味着一旦把这 8 个文件 `git add`，三个脚本会以 **100644** 入库；克隆/拉取后丢失可执行位，而 `ExecStart`/`./restore.sh`/`./smoke-test.sh` 的执行会失败。详见第十项。

### 10. `core.filemode=false` 下记录可执行位
- 根因：本机为 Windows/Git-Bash，`core.filemode=false` 使 Git 忽略工作区执行位变化，`git add` 只会写入 100644。
- **推荐做法（C3 提交时）**：对每个需可执行的脚本，在 add 前用 Git 显式标记索引模式：
  ```
  git update-index --chmod=+x deploy/backup.py
  git update-index --chmod=+x deploy/restore.sh
  git update-index --chmod=+x deploy/smoke-test.sh
  ```
  然后 `git add` 这三个路径（**注意**：`git add` 在 `core.filemode=false` 下不会撤销已设的 +x 位，但为稳妥，"先 `--chmod=+x` 再 add" 与 "add 后再 `--chmod=+x`" 都应校验最终 `git ls-files -s` 显示 100755）。
- **验证口径**：提交前后执行 `git ls-files -s deploy/backup.py deploy/restore.sh deploy/smoke-test.sh`，三行必须以 `100755` 开头；其余 5 个为 `100644`。
- 备选：临时 `git -c core.filemode=true add ...`（Windows 上不可靠，因文件系统不真实记录 mode），**不推荐**；`--chmod=+x` 是跨平台唯一可靠方式。
- **本批仅审计，未执行 `chmod` / `git update-index`（严格禁止项），此项留待 C3 提交批次经授权后实施。**

---

## 四、交叉核对（验证脚本假设，全部只读）

| 核对项 | 结果 |
|---|---|
| `/health` 返回 `db` / `schema` / `schemaVersion` | ✅ `controllers/health.js:42-44` 与 smoke-test 断言一致 |
| `LATEST_VERSION` = 4 | ✅ migrations 001–004；与 backup.py / restore.sh / smoke-test 的 `==4` 一致 |
| `db:check` 脚本存在 | ✅ `backend/package.json` → `node scripts/db-init.js --check` |
| `backend/src/index.js` 启动入口 | ✅ 存在，与 `ExecStart` 相对路径一致 |
| smoke-test API 路径 | ✅ `/health`、`/api/contact/token`、`/api/contact`、`/api/auth/email/send-code`、`/api/auth/email/verify-code`、`/api/feedback/types` 与 `app.js` 挂载点及路由定义逐条匹配 |
| DB_PATH 默认值 | ⚠️ `config/index.js:89` 默认 `./data/nexora.db`（相对 backend），部署脚本/env 用绝对路径 `/data/nexora/data.db` —— **依赖 env 注入一致**，见 P2-6 |
| contact 校验顺序 | ✅ honeypot → formToken → 字段校验 → proof；smoke-test 负向用例（缺 proof→`email_verification_required`）成立 |

---

## 五、问题清单与分级（要求五）

### P0 — 必须阻止后续授权：**0 项**

### P1 — 部署/提交前建议解决

1. **systemd 限流指令段位错误**：`StartLimitIntervalSec=120`、`StartLimitBurst=5` 位于 `[Service]`（第 40–41 行），systemd 要求其在 `[Unit]` 段。当前写法会被忽略（并可能产生 "Unknown key name" 警告），导致 `Restart=always` 无重启次数上限，启动失败时无限重启。→ 移至 `[Unit]`。
2. **Cookie 模板与既定架构冲突**：`env.production.example` 第 37 行 `ADMIN_COOKIE_SAMESITE=None`、第 36 行 `SECURE=true`，是**跨站方案 A**；但 BATCH9 已认定方案 A 在 Safari/Firefox 必挂，确定采用 **Cloudflare 同源代理方案 B**（同源后可回 `Lax`）。当前模板会固化一个已知不可用的配置。→ 待方案 B 落地后改为 `Lax`（`Secure` 可保留）。
3. **InstaBox 专属 CA 环境变量**：`nexora-api.service` 第 30–32 行硬编码三个仅 LXI 存在的证书路径；迁移普通 VPS 前必须删除/替换，否则 Node 启动或出站 TLS 可能异常。
4. **可执行位未入索引**：`core.filemode=false` + 索引 100755 数 0 → 三个脚本提交后会丢失执行位（详见 §三.9/§三.10）。C3 提交批次必须用 `git update-index --chmod=+x` 处理并校验。

### P2 — 可后续处理

1. `smoke-test.sh` 步骤 3 负向用例使用 `"email":"$TEST_EMAIL"`；若未设置 `TEST_EMAIL` 则为空，字段校验先于 proof 校验触发 `validation_failed`，导致 `email_verification_required` 断言失败 —— "可选 TEST_EMAIL 只跑无副作用步骤"的 SKIP 路径不可达。→ 用固定合法占位邮箱跑负向用例。
2. `smoke-test.sh` 多次 `echo` 完整响应体，可能把 `formToken` / `emailProofToken` 打到终端日志；验证码经 `read` 输入不落盘，但 token 会显示 → 建议仅打印状态码与脱敏字段。
3. `nexora-api.service` 注释仍提及 `better-sqlite3` 原生模块，但 C1 已迁移到 `node:sqlite` 适配层 → 注释过时，不影响运行。
4. `nexora-api.service` `ExecStart=/usr/local/bin/node` 硬编码，普通 VPS 需调整。
5. `env.production.example` 第 20 行 `ALLOWED_ORIGINS` 含 `nexora-lfb.pages.dev` 与 `nexora.christina.dpdns.org`，第 22 行 `PUBLIC_ORIGIN` 用 dpdns 域名。Production 分支/环境变量仍待面板核实（U1/U7），上线前须确认与实际 origin 一致，否则 CSRF 拒绝写操作。
6. **DB_PATH 口径不一致**：后端默认 `./data/nexora.db`（相对 backend），部署脚本默认 `/data/nexora/data.db`。生产靠 `EnvironmentFile` 注入绝对路径达成一致；但手工执行 `restore.sh` 时若不 source env 会操作错误路径。→ 统一默认值或在脚本内强制 source env。
7. `backup.py` 的 `EXPECTED_USER_VERSION=4`、`restore.sh` 与 smoke-test 的版本断言散落三处，schema 升级需同步修改 → 建议集中到单一常量来源。
8. `backup.py` 的 `prune()` 中若任一旧备份 integrity_check 失败会 `sys.exit(1)`，使整次备份任务标记为失败（尽管新备份已成功落盘）→ 建议降为告警并继续。
9. `nexora-backup.service` 声明 `Wants=nexora-api.service`，备份 oneshot 会先拉起 API 服务；在按量唤醒的沙箱中这可能产生非预期的服务启动 → 确认是否符合"备份不唤醒沙箱"的设计意图。
10. 已入库的 `backend/scripts/backup.sh` 依赖 VPS 缺失的 `sqlite3` CLI，与新增 `backup.py` 共存于目标目录 → 明确废弃或改名，避免误用。

### INFO — 已知设计限制 / 待部署验证

1. 备份与生产库同盘（`/data`），无异地副本；timer 注释已承认。
2. 免费 LXI 沙箱 `autoSuspendAfterSeconds=1800` / `maxRunMinutes=480`，`nexora-backup.timer` 的 `Persistent=true` 仅挂起后补跑一次，**不构成保活**（符合红线）。
3. `smoke-test.sh` 会发送真实邮件、消耗 Resend 配额并写库，必须用户授权并使用测试邮箱；脚本已以 `TEST_EMAIL` 为空时 SKIP 作为保护（但见 P2-1）。
4. 端口发布需用户在已登录机器执行 `instabox port publish`（沙箱内 CLI 未登录）。
5. 所有 unit 为 systemd **user** unit，依赖 Linger=yes；普通 VPS 需 `loginctl enable-linger`。
6. 本批未执行任何脚本、未做本地模拟运行 —— "静态分析通过"不等于"运行时通过"。

---

## 六、LXI / 普通 VPS 兼容性总评

| 维度 | LXI（当前） | 普通 VPS |
|---|---|---|
| 目录布局 `/data/nexora/*` | ✅ 匹配持久盘 | ⚠️ 需按实际盘调整（脚本多数可 env 覆盖） |
| Node 路径 `/usr/local/bin/node` | ✅ | ⚠️ 需核对 |
| CA 证书三件套 | ✅ 实测存在 | ❌ 不存在，必须删除（P1-3） |
| Python 3 + sqlite3 backup API | ✅ Python 3.13 | ✅ 多数发行版可用（≥3.7） |
| 端口 3001 / 不碰 3000 | ✅ | ✅ 任意空闲端口即可 |
| systemd user unit + Linger | ✅ Linger=yes | ⚠️ 需 enable-linger |
| 备份异地性 | ❌ 同盘 | ❌ 同盘（需另配） |
| 迁移改造量 | — | 小：3 行 CA + node 路径 + DB 路径核对 |

---

## 七、推荐修复顺序（要求五）

1. **P1-1** 修正 `StartLimit*` 段位（纯文本改动，零风险）。
2. **P1-3** 为"普通 VPS 兼容性"预先准备一份去掉 CA 三件套的 unit 变体（或注释标明迁移时删除）——注意本批不改文件。
3. **P1-4** C3 提交时用 `git update-index --chmod=+x` 固定三个脚本可执行位，并以 `git ls-files -s` 校验 100755。
4. **P1-2** 待同源代理方案 B 明确后，把 Cookie 模板改为 `Lax`；在方案 B 落地前**不要**用当前模板部署管理后台。
5. **P2-1/2** 修正 smoke-test 的 SKIP 路径与 token 脱敏。
6. **P2-6** 统一 DB_PATH 默认值口径。
7. 之后才进入"授权部署"批次（且部署与 CF 生产切换需分别授权）。

---

## 八、下一批最小授权操作建议（要求五）

**建议 BATCH23 = C3 精确暂存（只读复核 + 8 文件 add），不含 commit：**
1. 前置核对 HEAD `94030f9…`、分支、暂存 0、8 文件哈希与本批记录一致；
2. 8 个明确路径 `git add`（禁止 `git add .` / `-A`）；
3. 对 3 个脚本执行 `git update-index --chmod=+x`，用 `git ls-files -s` 确认 100755、其余 100644；
4. `git diff --cached --check` / `--stat` / `--name-status`；
5. 确认 `docs/` 零命中、HEAD 未变；
6. 生成 BATCH23 报告，**停止，不 commit**。

> 上述 `chmod` / `update-index` 均**不在本批授权范围**，需在 BATCH23 明确授权后执行。若用户希望保持"每批只做一类写操作"，也可拆为 BATCH23-a（仅 add 8 文件）与 BATCH23-b（仅 `update-index --chmod=+x`）。

---

## 九、禁止项遵守情况

| 禁止项 | 是否发生 |
|---|---|
| 修改任何文件 | ❌ 未发生（仅新建本报告，属 C4，未触碰 `deploy/`） |
| 执行部署 / 备份 / 恢复 / 迁移脚本 | ❌ 未发生 |
| `chmod` / `git update-index` | ❌ 未发生 |
| `git add` / `commit` / `push` | ❌ 未发生 |
| 访问 LXI / RackNerd / Cloudflare / DNS / 生产数据库 | ❌ 未发生 |
| 读取或打印 `.env` 真实凭据 | ❌ 未发生（仅读 `env.production.example` 模板，值均为占位符） |
| 删除 / 覆盖 / 移动文件 | ❌ 未发生 |
| 操作 C4 的 `docs/` | ❌ 未发生（除本报告自身） |

---

## 十、结论

**BATCH22 只读审计完成。** 8 个部署文件全部审查，未发现 P0 级问题；设计上遵守了"不碰 ka-http.service、不保活、不改 DNS、不覆盖未备份库"等全部合规红线，备份/恢复的安全闭环（在线快照 + 双重校验 + 原子替换 + 前置备份）质量良好。

需在后续批次处理 **4 项 P1**：systemd 限流段位、Cookie 模板与方案 B 冲突、InstaBox CA 路径迁移、可执行位入库；以及 10 项 P2 与 6 项 INFO。

**本批严格只读，未做任何修改。听从审核，等待下一步授权。**
