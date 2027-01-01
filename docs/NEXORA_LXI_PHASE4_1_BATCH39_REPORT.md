# BATCH39 — LXI Node.js 运行环境只读调查报告

- 执行时间：2026-12-13 19:21–19:32（+0800）
- 目标主机：`panel.lxi.be:2222`（SSH），用户 `alexmike`
- 关联域：`alexmike.lxi.be`
- 性质：**全程只读**，未修改、未启动/停止/重启、未执行 `npm install` / `npm start` / `npm run build`、未提权、未读取任何 `.env` / 密钥 / Token / Cookie / 数据库内容
- 关联批次：BATCH38-A（架构审计）、BATCH38-B0（P1-0 撤销）、BATCH38-B1（三项修复方案）、BATCH38-B1.1（人工核验清单）

---

## 0. 执行摘要

| 结论 | 内容 |
|---|---|
| 生产应用目录 | **`/workspace/apps/nexora-test`**（唯一 Nexora 应用，`nexora-api@2.0.0`） |
| 启动方式 | `package.json` 中 `scripts.start = node src/index.js`，入口 `/workspace/apps/nexora-test/src/index.js`（存在，2001 B） |
| 代码布局 | 平铺的 `src/`（`app.js`、`config`、`controllers`、`database`、`index.js`、`middleware`、`repositories`、`routes`、`services`、`utils`），**无 `server.js`，无 `backend/` 子目录** |
| 版本归属 | 全量 53 个 `src/` 文件与仓库 `backend/src` 比对：**缺失 0、内容差异 1（仅 1 个行尾换行字节）、多出 1（`diagnostics.js`，未被引用）** → 部署副本与 C1–C4 的 `backend/` **功能等价** |
| 数据库 | 独立目录 `/workspace/apps/nexora-data`（700），内含 `nexora.db`（212,992 B）；**未打开、未查询** |
| 进程可见性 | SSH 会话被 **bubblewrap（PID 1 = `bwrap`）** 隔离，仅可见 4 个自有进程、**0 个 node 进程、0 个监听端口** → **无法据此判断服务是否在运行** |
| `public_html` | 仅 `index.html`（10,018 B），**无任何符号链接**指向应用目录 |
| 本次新增 P0/P1 | **0 项**（BATCH38-B1 的 P1-1/P1-2/P1-3 仍待处置，本批次不涉及） |

---

## 1. 连接与方法

### 1.1 连接方式（已确认）

| 项 | 值 |
|---|---|
| 客户端 | OpenSSH 10.3p1 / OpenSSL 3.5.7 |
| 主机 | `panel.lxi.be`，端口 `2222` |
| 用户 | `alexmike` |
| 认证 | `~/.ssh/lxi_workbuddy_ed25519`（`ssh-ed25519`，注释 `workbuddy-lxi`，未加密私钥） |
| 主机指纹 | `known_hosts` **已存在** `[panel.lxi.be]:2222` 记录 → 连接过程**未写入任何文件** |
| 连接参数 | `BatchMode=yes`、`IdentitiesOnly=yes`、`StrictHostKeyChecking=yes`、`ConnectTimeout=15` |
| 会话结果 | `CONNECT_OK`，`pwd=/workspace` |

> 未创建 `~/.ssh/config` 条目、未启用 ssh-agent、未修改 `known_hosts`。

### 1.2 关键方法论限制（重要）

远端 `cat /proc/1/comm` = **`bwrap`**，`ps -e` 仅 4 个进程，`ss -lnt` 仅表头。
即：**每条 SSH 命令都运行在 bubblewrap 沙箱的独立 PID/网络命名空间中**，`/workspace` 等目录为 bind mount 可见，但宿主进程与监听端口**不可见**。

因此本批次对「进程是否在运行」「监听哪个端口」只能给出 **不可判定**，不得由「看不到进程」推断「服务未运行」。这一点与 BATCH38-B0 在 InstaBox 上遇到的「guest 看不到 root 进程」属同类观测限制，但成因不同（此处是 bwrap 命名空间隔离，非权限拒绝）。

---

## 2. A. 账户与目录（已确认事实）

```
pwd   = /workspace
whoami= alexmike
id    = uid=7826(alexmike) gid=7470(alexmike) groups=7470(alexmike)
uname = Linux 6.8.0-151-generic x86_64
```

- 仅单一私有组 `alexmike(7470)`，**不含 sudo/wheel 等特权组**；未使用 `sudo`、未尝试提权。
- `/workspace` 为 Virtualmin 风格账户家目录（`public_html`、`Maildir`、`cgi-bin`、`logs`、`backups`、`etc`、`homes`、`virtualmin-backup`），权限 `drwxr-x--- alexmike:alexmike`。
- `/workspace/apps`（`755`）内容：

| 名称 | 权限 | 修改时间 | 判定 |
|---|---|---|---|
| `myapp` | `755` | 12-09 08:01 | `lxi-node-probe@1.0.0`，`start=node server.js` → **独立探针，非 Nexora** |
| `nexora-data` | **`700`** | 12-13 10:12 | Nexora 数据库目录（独立于应用，见 §8） |
| `nexora-test` | `755` | 12-12 10:41 | **Nexora 应用本体** |

---

## 3. B. 应用目录定位

### 3.1 `nexora-test` 存在性（已确认）

`/workspace/apps/nexora-test` 存在，属主 `alexmike:alexmike`，权限 `755`。顶层 11 项：

```
.env          (-rw------- 639 B, 12-12 10:35)   ← 存在但【未读取】
.env.example  (6325 B)        .gitignore (94 B)      README.md (16503 B)
data/         (空)            node_modules/ (109 项)  package-lock.json (47755 B)
package.json  (675 B)         scripts/ (2 项)         src/ (10 项)   test/
```

- **无 `.git` 目录** → 部署副本不含版本库元数据，无法从文件直接取得 commit SHA（改用哈希反查，见 §5）。
- `data/` 为**空目录**，数据库不在此处。

### 3.2 三层内 `package.json` 扫描（已确认）

`find /workspace/apps -maxdepth 3 -name package.json -not -path '*/node_modules/*'` 命中 **2 个**：

1. `/workspace/apps/myapp/package.json` → `name: lxi-node-probe`
2. `/workspace/apps/nexora-test/package.json` → `name: nexora-api`

**Nexora 相关绝对路径仅 1 个**：`/workspace/apps/nexora-test`。
`/workspace/staging/nexora-stage3` 位于 `apps/` 之外，另行判定（§6）。

---

## 4. C. 应用启动配置（已确认事实）

### 4.1 `package.json` 选定字段

`/workspace/apps/nexora-test/package.json`：

| 字段 | 值 |
|---|---|
| `name` | `nexora-api` |
| `version` | `2.0.0` |
| `main` | 未设置（`null`） |
| `engines` | `{ "node": ">=20" }` |
| `scripts.start` | **`node src/index.js`** |
| `scripts.dev` | `node --watch src/index.js` |
| `scripts.test` | `node --test test/*.test.js` |
| `scripts.test:drivers` | `node --test test/driver-*.test.js` |
| `scripts.db:init` / `db:check` | `node scripts/db-init.js [--check]` |
| 依赖 | `dependencies` 3 个，`devDependencies` 0 个 |

对照 `myapp`：`name=lxi-node-probe`、`start=node server.js` → 与 BATCH38-B0 结论一致，系独立探针。

### 4.2 入口文件与模块清单

| 检查 | 结果 |
|---|---|
| `src/index.js` | **存在**，2001 B |
| `src/app.js` | **存在**，2351 B |
| `server.js` | **不存在** |
| `backend/src/index.js` | **不存在**（无 `backend/` 子目录） |
| `src/` 子目录 | `config`、`controllers`、`database`、`middleware`、`repositories`、`routes`、`services`、`utils` |
| `src/controllers` | `auth.js`、`feedback.js`、`health.js` |
| `src/routes` | `admin.js`、`adminAuth.js`、`adminConsole.js`、`auth.js`、`contact.js`、**`diagnostics.js`**、`feedback.js`（7 个） |
| `src/middleware` | `adminRoles.js`、`adminSession.js`、`cors.js`、`errorHandler.js`、`rateLimit.js`、`requireAdmin.js`（6 个） |
| `src/database/migrations` | `001_init.sql`、`002_feedback.sql`、`003_email_verification.sql`、`004_admin_console.sql` |
| `src/database/seeds` | 空 |
| `src/config` | `constants.js`、`emailDomains.js`、`index.js` |
| `scripts/` | `backup.sh`（796 B，`755`）、`db-init.js`（1576 B） |

- 迁移 001–004 与生产 `/health` 报告的 `schemaVersion=4` / `LATEST_VERSION=4` **一致**。
- 入口监听方式（仅 grep 该行，未执行代码）：`app.listen(config.port, "0.0.0.0", ...)` → 端口**取自环境变量**，因此**有效端口无法在本批次确认**（见 §9）。
- 运行时版本：`node v24.22.3`、`npm 11.19.1`，满足 `engines: >=20`。
- **未执行任何应用代码、未运行测试、未执行 npm 脚本。**

---

## 5. 版本归属判定（本批次核心增量）

### 5.1 全量哈希比对方法

- 远端：`find src -type f | xargs sha256sum`（53 个文件）
- 本地：对 `git ls-tree -r HEAD backend/src` 的 52 个文件逐个取 blob 计算 SHA-256
- 比对两侧相对路径与摘要，**仅输出摘要与路径，不输出文件内容**

### 5.2 结果

| 指标 | 值 |
|---|---|
| 远端文件数 | 53 |
| 仓库 `backend/src` 文件数 | 52 |
| 远端缺失（仓库有、远端无） | **0** |
| 内容不一致 | **1**：`src/repositories/verificationCodes.js` |
| 远端多出 | **1**：`src/routes/diagnostics.js` |

### 5.3 唯一内容差异的性质（已确认，非功能差异）

| 项 | 部署副本 | 仓库 HEAD |
|---|---|---|
| 字节数 | 12,340 | 12,339 |
| 末尾字节（hex） | `… 3b 0a 7d 0a 0a` | `… 3b 0a 7d 0a` |
| SHA-256(16) | `d462e77127591bc2` | `7f25adf43d448dca` |

即：**仅多一个文件末尾空行（0x0A）**，这正是 C1 暂存阶段被规范化的那处尾随空行。说明部署副本取自该修正**之前**的快照，**功能上与 C1–C4 完全等价**。

### 5.4 抽样交叉验证（7 个关键文件的摘要与 4 个提交逐一对比）

| 文件 | 部署副本 | C1 `8a61f85` | C2 `94030f9` | C3 `63184f8` | C4 `46fdc5b` |
|---|---|---|---|---|---|
| `src/index.js` | `c975354143e4e142` | 同 | 同 | 同 | 同 |
| `src/app.js` | `72c68aadadbe9ebf` | 同 | 同 | 同 | 同 |
| `src/config/index.js` | `67e994340ec3b01d` | 同 | 同 | 同 | 同 |
| `package.json` | `69603c6316c2ee1b` | 同 | 同 | 同 | 同 |
| `src/database/index.js` | `988a05d883309de5` | 同 | 同 | 同 | 同 |
| `src/middleware/cors.js` | `ba48b5b4a4c77c26` | 同 | 同 | 同 | 同 |
| `src/middleware/adminSession.js` | `0bf9836d9fe94a20` | 同 | 同 | 同 | 同 |

→ 四项 P1 修复相关的核心文件（`cors.js`、`adminSession.js`、`config/index.js`）与仓库**逐字节一致**，说明「生产运行的是 C1 之后的新版 backend 代码」这一 BATCH38-B0 推断，本批次由**哈希证据升级为已确认事实**。

### 5.5 `diagnostics.js`（远端多出文件）

| 项 | 值 |
|---|---|
| 路径 | `/workspace/apps/nexora-test/src/routes/diagnostics.js` |
| 大小 / 修改时间 | 4,744 B / 2026-12-11 13:43:52 UTC |
| 仓库是否存在 | **不存在**（`git log --all` 对 `*/routes/diagnostics.js` 命中 0 次，从未被跟踪） |
| 是否被引用 | `grep -rn "diagnostics" src --include=*.js` → **0 处引用**；`src/app.js` 与仓库版本逐字节相同，其中也无 `diagnostics` |
| 判定 | **未被挂载的孤立文件**（dead code）；因 `app.js` 未 `require`，当前不产生路由，**不构成暴露面** |

---

## 6. `/workspace/staging/nexora-stage3` 性质（已确认）

| 项 | 值 |
|---|---|
| 文件总数 | 18（含 `MANIFEST.sha256`） |
| 内容 | `package.json`、`package-lock.json`、`.env.example`、`README.md`、`src/app.js`、`src/config/index.js`、`src/database/{index.js,driver/*}`、`test/driver-*.test.js` |
| `MANIFEST.sha256` | 17 条 `sha256  path` 记录（纯摘要清单） |
| 与 `nexora-test` 比对 | 共享文件**全部一致**（`diff -rq` 仅出现「仅存在于 nexora-test」的条目，**无 differ 条目**） |

→ 这是**数据库驱动（driver）阶段的哈希校验子集包**，用于校验部署件状态，**不是第二份可运行部署**，也不含完整 `controllers/routes/services`。

---

## 7. D. 当前用户可见进程（不可判定项）

```
ps -u "$USER" -o pid,ppid,stat,etime,comm
    PID    PPID STAT     ELAPSED COMMAND
      2       1 SN         00:00 bash
      3       2 RN         00:00 ps
      4       2 SN         00:00 head
```

| 项 | 结果 |
|---|---|
| Node 相关进程 | **0 个**（按 `comm` 匹配 `node`） |
| 可见进程总数 | **4**（均为本次会话自身 shell） |
| `/proc/1/comm` | **`bwrap`** → bubblewrap 沙箱 |
| 可见监听端口 | **0**（`ss -lnt` 仅表头） |
| 可读到宿主 cgroup 信息 | 否（`0::/`） |

**结论：本账户 SSH 会话无法观测 Nexora 服务的进程/端口/运行时长。** 该限制来自命名空间隔离，而非权限拒绝，**不能**解读为「服务未运行」。相应地，本批次**未输出任何进程完整命令行**（按 E 项要求，避免环境变量泄露）。

---

## 8. 数据库位置（仅元数据，未读内容）

```
/workspace/apps/nexora-data             drwx------ alexmike:alexmike
  nexora.db        212,992 B   2026-12-11 14:53
  nexora.db-shm     32,768 B   2026-12-13 11:13
  nexora.db-wal          0 B   2026-12-13 08:10
```

- 数据库**独立于应用目录**，权限 `700`，服务账户与应用目录属主同为 `alexmike`。
- `-shm` 的 12-13 11:13 时间戳表明**当日午前有过 SQLite 访问**（弱证据，非运行态证明）。
- **未打开、未查询、未复制、未输出任何表或数据内容。**

---

## 9. E. 目录关联（已确认）

```
/workspace/public_html   drwxr-x--- alexmike:alexmike
  index.html  10,018 B  2026-12-07 14:18
find /workspace/public_html -maxdepth 3 -type l  → 0 条
```

- `public_html` 内**无任何符号链接**，也未指向 `/workspace/apps/nexora-test`。
- 即：站点根目录与应用目录**物理分离**，静态站点与 Node 应用通过 Apache/反代关联，而非文件系统链接。

---

## 10. 三类信息分层

### 10.1 已确认事实（本批次实测）

1. SSH 以 `alexmike(7826)` 登录，工作目录 `/workspace`，无特权组，内核 6.8.0-151-generic。
2. Nexora 应用目录 = `/workspace/apps/nexora-test`；`apps/` 下无第二个 Nexora 应用。
3. `nexora-api@2.0.0`，`engines >=20`，`start = node src/index.js`，入口 `src/index.js` 存在；无 `server.js`、无 `backend/` 子目录。
4. 运行栈：`node v24.22.3` / `npm 11.19.1`。
5. 部署 `src/` 53 文件与仓库 `backend/src` 52 文件：缺失 0；唯一内容差异为 `verificationCodes.js` 多 1 个行尾换行；多出 `routes/diagnostics.js`（4744 B，0 引用，未被挂载）。
6. 7 个关键文件的 SHA-256 与 C1–C4 四个提交**全部相同**。
7. 迁移 001–004 齐备，`seeds` 为空，与 `schemaVersion=4` 一致。
8. `staging/nexora-stage3` 是 18 文件、含 17 条摘要的校验子集，共享文件与 `nexora-test` 一致，非可运行部署。
9. `public_html` 仅 `index.html`，无符号链接。
10. 数据库位于 `/workspace/apps/nexora-data/nexora.db`（212,992 B），未读取内容。
11. SSH 会话处于 bwrap 隔离命名空间（PID 1 = `bwrap`），可见进程 4 个、监听端口 0 个。
12. `nexora-test` 与 `nexora-stage3` 均**无 `.git`**。

### 10.2 无权限 / 无法检查的项目

| 项 | 原因 |
|---|---|
| Node 进程 PID / 父进程 / 运行时长 / 启动用户 | bwrap 命名空间隔离，宿主进程不可见 |
| 实际监听端口与绑定地址 | 同上（`ss` 仅见自身） |
| 服务是否正在运行、是否被重启过 | 同上 |
| 面板任务的状态、启动命令、工作目录、Node 版本选择 | 本批次禁止访问面板 |
| 生产 `.env` 的实际值（`PORT`、`DB_PATH`、`PUBLIC_ORIGIN`、`ADMIN_COOKIE_*`） | **按授权明确不读取**（该文件属主即当前用户，技术上可读，但遵守禁令未读） |
| 数据库表结构与数据 | 禁止读取 |
| Apache vhost / `ProxyPass` 目标 | 未在本批次范围内，需管理员 |

### 10.3 尚不能确认的推测（明确标注为推断）

| 编号 | 推断 | 依据强度 |
|---|---|---|
| S1 | `alexmike.lxi.be` 由 `/workspace/apps/nexora-test` 提供服务 | **较强**：唯一 Nexora 应用 + 历史面板任务记录 + `/health` 返回新版 backend 字段格式 |
| S2 | 有效监听端口为面板注入的 `PORT`（历史记录为 `8000`），而非代码默认值 | **中**：`index.js` 用 `config.port`，`.env` 未读 |
| S3 | 服务当前正在运行 | **中**：BATCH38-A/B0 期间 `/health` 返回 200 且 `uptimeSeconds` 递增；但本批次会话内不可验证 |
| S4 | `diagnostics.js` 系人工临时放入的诊断路由，后被 `app.js` 改动弃用 | **弱**：仅凭 mtime 与 0 引用 |
| S5 | 部署方式为「快照/手工复制」，非 `git archive` 固定产物 | **较强**：无 `.git`、行尾差异保留、存在 MANIFEST 校验子集 |

### 10.4 需 LXI 管理员或支持团队确认（MANUAL REQUIRED）

| 编号 | 待确认项 | 建议确认方式 |
|---|---|---|
| M1 | 面板中 Nexora 任务名 / 启动命令 / 工作目录 / Node 版本 | 面板任务详情（只读查看，不保存） |
| M2 | 有效 `PORT`、`DB_PATH`、`PUBLIC_ORIGIN`、`ADMIN_COOKIE_*` | 面板环境变量页 / `.env`（由用户本人查看，勿粘贴密钥） |
| M3 | 服务当前运行态、最近启动时间、重启策略 | 面板 Recent output / 任务状态 |
| M4 | Apache vhost 与该应用的 `ProxyPass` 目标端口 | 管理员侧 vhost 配置（对应 BATCH38-B1 的 P1-1 验证） |
| M5 | `diagnostics.js` 是否为有意保留 | 询问当初部署者；否则建议清理（需单独授权） |
| M6 | 部署件来源（哪个快照/哪次构建）与是否应重建为 `git archive` 产物 | 部署负责人 |

---

## 11. 风险与建议

### 11.1 新增风险（本批次）

| 级别 | 项 | 说明与建议 |
|---|---|---|
| **P2-1** | 部署目录存在**未被引用的** `src/routes/diagnostics.js`（4,744 B） | 当前未挂载、不构成暴露面；但若后续有人误在 `app.js` 中 `require`，将新增未审计端点。建议在下次授权部署时清理，或明确归档原因 |
| **P2-2** | 部署目录**无 `.git`**，无构建产物指纹 | 无法从主机侧证明代码来源，只能靠哈希反查（本批次已用此法定案）。建议后续部署改为 `git archive` 固定产物 + 保留 `MANIFEST.sha256` |
| **P2-3** | 部署件保留 `verificationCodes.js` 的行尾空行差异 | 纯格式，无功能影响；但说明产物经过人工复制而非可复现构建，建议纳入「部署产物一致性」检查 |
| **INFO-1** | `data/` 空目录与 `nexora-data/` 并存 | 易误判数据库位置（默认 `DB_PATH` 可能指向 `data/`，实际库在 `nexora-data/`）。建议在部署文档中显式写明 |
| **INFO-2** | SSH 会话处于 bwrap 隔离 | 后续任何「进程/端口」类核查**不能**依赖 `alexmike` SSH，必须走面板任务状态 |

### 11.2 对既有 P1 的影响

- **P1-1（trust proxy / XFF）**：本批次确认 `src/middleware/cors.js`、`src/index.js` 与仓库一致（`trust proxy=1` 未在主机侧被改动），但仍**无法确认 Apache 的 XFF 行为** → 处置方式不变（BATCH38-B1 §P1-1）。
- **P1-2（Cookie）**：`adminSession.js`、`config/index.js` 与仓库逐字节一致 → 生产 Cookie 行为差异**只能来自 `.env` 值**，与本批次结论自洽，进一步支持「改 env 即可修复」的判断。
- **P1-3（`PUBLIC_ORIGIN`）**：`config/index.js` 与仓库一致 → `http://localhost` 必定来自 `.env` 显式值，与 BATCH38-B1 定案一致。

### 11.3 建议的下一步（均需单独授权）

1. **BATCH40（建议）**：按 §10.4 由用户回填面板/`.env` 只读信息（沿用 BATCH38-B1.1 清单），闭合 M1–M3。
2. 授权后清理 `diagnostics.js`（仅删除该孤立文件，需一次明确授权 + 备份）。
3. 部署流程改造建议（产物可复现）作为独立议题，不在本阶段实施。

---

## 12. 严格禁止项遵守说明

| 禁令 | 执行情况 |
|---|---|
| 修改任何文件 | 未发生（仅 `ls` / `stat` / `sha256sum` / `grep` / `find` / `diff` 只读操作） |
| 启动 / 停止 / 重启进程或服务 | 未发生 |
| `npm install` / `npm start` / `npm run build` | 未执行（仅 `node -v`、`npm -v` 查询版本） |
| 读取 `.env` / 密码 / Token / Cookie / 数据库 / 密钥 | 未读取。`.env` 存在性由目录列表确认，**内容未打开**；数据库仅 `ls` 元数据 |
| 使用 root / 提权 | 未使用 `sudo`，未尝试提权 |
| 访问其他用户进程/文件 | 未发生（仅访问 `alexmike` 自有目录） |
| 输出完整命令行 | 未输出（`ps` 仅取 `pid,ppid,stat,etime,comm`） |
| 部署操作 | 未执行 |

---

## 13. 终态核对

| 项 | 值 |
|---|---|
| 分支 | `feature/feedback-support-system` |
| HEAD | `46fdc5bad7dc211d72d0396ea64bde4f52514d8d` |
| 本地 master | `37661e55091ccf7d1a1edfa0e4aae6c1808b45e5` |
| 暂存区 | 0 |
| 未暂存（tracked） | 0 |
| Index tree | `4697b891…`（与 BATCH38-B1 一致） |
| 新增未跟踪文件 | 仅本报告 `docs/NEXORA_LXI_PHASE4_1_BATCH39_REPORT.md` |

> 远端与生产环境：本批次未执行任何写操作、未部署、未重启，主机侧文件 mtime 均保持原值（`nexora-test` 12-12 10:41、`nexora-data` 12-13 10:12、`public_html` 12-07 14:18）。

---

## 14. 结论

**判定：PASS（只读调查完成，无新增 P0/P1）**

- 生产应用目录、启动方式、代码布局、版本归属**四项全部定案**，其中「生产运行新版 backend 代码」由 BATCH38-B0 的推断升级为**哈希级已确认事实**。
- 进程/端口/运行态因 bwrap 隔离**不可判定**，已明确列为 MANUAL REQUIRED，未作任何越权尝试。
- 新发现 3 项 P2 与 2 项 INFO，均与「部署产物可复现性」相关，不影响当前功能正确性。

**已停止。未进入任何后续批次，未做任何部署操作。**
