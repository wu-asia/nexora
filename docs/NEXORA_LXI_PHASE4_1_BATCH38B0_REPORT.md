# NEXORA LXI 迁移 Phase 4.1 — BATCH38-B0 报告
## 生产后端代码来源核实（只读）

- **批次**：BATCH38-B0
- **执行时间**：2026-12-13 18:23–18:34 GMT+8
- **分支 / HEAD**：`feature/feedback-support-system` / `46fdc5bad7dc211d72d0396ea64bde4f52514d8d`
- **背景**：BATCH38-A 发现生产 HTTP 健康、进程 `node server/server.js`、GitHub 分支入口 `backend/src/index.js` 不一致、`nexora-api.service` guest 视角 not-found、`publicOrigin=http://localhost`，列为 P1-0「生产版本口径不明」。本批目标是核实来源。
- **性质**：**严格只读**。读了本地报告/Git 历史/文件；用 InstaBox 只读 RPC 跑 `ps`/`ss`/`docker ps`/`curl GET`/`find`/`/proc` 只读属性；对公网做 GET/HEAD；匿名只读查 GitHub 公开 commit。**未提权、未读 root 环境变量/凭据/.env、未改/复制/删除/重启生产文件与进程、未改数据库、未装软件、未访问 CF/LXI 面板、未发邮件/API 写、未部署、未改 Git/PR/远端**。唯一写入为本报告。
- **分级标注**：**[V]=已验证事实**（本批实测）；**[I]=合理推断**；**[U]=无法确认**；**[M]=需用户/LXI 管理员手动确认（MANUAL REQUIRED）**。

---

## 0. 结论摘要（最重要）

**[V] BATCH38-A 的 P1-0 核心推断被推翻并澄清。** 本批决定性证据表明：

1. **[V] `node server/server.js`（PID 254140）不是 Nexora 进程，而是官方镜像 `louislam/uptime-kuma:2` 容器。** `docker ps --no-trunc` 实测：容器 `8523f9a64f19…` 命令 `/usr/bin/dumb-init -- node server/server.js`，容器名 `uptime-kuma`，端口映射 `0.0.0.0:3001->3001/tcp`，已运行 3 天；其子进程正是 `uptime-kuma`(254218) 与 `nscd`(254743)。父进程为 `containerd-shim-runc-v2 -namespace moby`（Docker 容器运行时）。
2. **[V] InstaBox 沙箱 `thevpcc` 是一台通用工具机，不是 Nexora 生产机。** 本机 `hostname=instabox-thevpcc`；80 端口是 nginx 默认页（`Welcome to nginx!`）；3001 是 Uptime Kuma 页面；8090 是 `IT Tools` 页面；还有 3x-ui nginx 配置；guest 可读文件系统全盘 `find … -iname '*nexora*'` **0 命中**。
3. **[V] 公网 `alexmike.lxi.be` 的 Nexora 后端与这台沙箱不是同一台机器。** 公网响应头 `Server: Apache` + `X-Powered-By: PleskLin`（Plesk 共享主机特征），而沙箱是 nginx + Docker；本机 3001 返回 Uptime Kuma HTML，公网 `GET /` 返回 JSON 404、`GET /health` 返回 Nexora 结构 —— 二者不可能同源。
4. **[I+部分V] 生产运行的是 C1 迁移后的新版 `backend/` 代码（功能等价副本），不是旧 `server/`。** 依据：生产 health 字段 = `uptimeSeconds/schemaVersion/version/environment`，与新版 `backend/src/controllers/health.js` 完全一致；旧版 `server/src/routes/health.js` 只有 `uptime`，无这些字段。生产 `/api/feedback/types` 返回新版结构（types/limits/site）。
5. **[V] `server/server.js` 从未进入本仓库 Git 历史**（`git log --all -- server/server.js` 0 命中；全历史 `--diff-filter=A` 无 `server.js` 路径）。仓库旧入口是 `server/src/index.js`，新入口是 `backend/src/index.js`。
6. **[U+M] 生产代码的精确部署目录、Git commit SHA、由谁管理**：guest 无权读 root 进程 cwd/env，guest 文件系统无 Nexora 痕迹，公网 health 不含 git SHA → **无法从本环境确认，须 MANUAL REQUIRED**。

---

## 1. 逐项回答目标问题

### Q1. `server/server.js` 实际位于哪个部署目录？
- **[V]** 本环境中唯一可确认的 `node server/server.js` 运行实例是 **InstaBox 沙箱 thevpcc 内的 Docker 容器** `louislam/uptime-kuma:2`；其工作目录在容器内部（`server/server.js` 是该镜像内的 Uptime Kuma 入口），guest 无权读 `/proc/254140/cwd`（Permission denied），容器外 guest 文件系统无对应 `server.js`。
- **[U]** 公网 `alexmike.lxi.be` 的 Nexora 后端部署目录 **本环境不可见**（另一台 Plesk 主机）。LXI 探针报告记录过 `/workspace/apps/myapp/server.js`（独立探针 `lxi-node-probe`，非 Nexora）—— **[I]** 生产可能在同一 LXI 主机另一目录，但未验证。
- **[M]** 需 LXI 面板/SSH（用户本人）确认 Nexora 应用的实际应用目录与入口配置。

### Q2. 是否存在独立于当前 Git 工作区的旧部署副本？
- **[V]** 存在多个与 Nexora 无关的独立部署：InstaBox 沙箱内的 uptime-kuma 容器、nginx 默认站、IT Tools(8090)、3x-ui 配置。
- **[V]** 当前 Git 工作区（`D:\develop\Sources\nexora`）无 `server/` 目录（C1 已迁移删除），HEAD 树无 `server/`。
- **[U+M]** 是否另有 Nexora 旧代码副本（LXI 主机 `/workspace` 等）无法通过 guest 确认，需手动。

### Q3. 是否存在 LXI Managed Runtime 的任务/应用目录/启动配置可解释该入口？
- **[V]** `docs/LXI_NODE_PROBE_REPORT.md`：2026-12-09 在 LXI 主机 `panel.lxi.be:2222`（user alexmike）的 `/workspace/apps/myapp` 建过独立探针，`package.json` 为 `lxi-node-probe` v1.0.0，`start=node server.js`，`GET /` 返回 `lxi-node-probe` JSON，`GET /health` 返回 `ok/status/uptimeSeconds/node/port/listenHost/time`；**当时未创建 Managed Website、未点击 Save task**。
- **[V]** `docs/NEXORA_LXI_MIGRATION_TEST.md`：Nexora 移植测试只在 SSH Shell 手工启动，Managed Runtime（面板 Website）始终「尚未测试、无 HTTPS 地址」。
- **[I]** LXI 主机上存在 `server.js` 入口惯例（探针），但那是通用 Node 探针；Nexora 生产是否托管在同面板 Managed Website 未验证。
- **[M]** 需 LXI 面板确认是否存在 Nexora 的 Managed Website 任务、其工作目录与启动命令。

### Q4. 生产代码是否有可识别的 Git commit SHA 或版本标识？
- **[V]** 生产 `/health` body：`{"ok":true,"status":"ok","uptimeSeconds":…,"db":"up","schema":"ok","schemaVersion":4,"version":4,"environment":"production"}` —— **无 git SHA / commit 字段**；代码 `health.js` 明确「never exposes … dependency versions」，`git grep` 无 git/commit sha 端点。**无法从 HTTP 读取精确 commit。**
- **[V]** GitHub 公开 commit（匿名只读）与本地一致：feature `46fdc5b`(docs C4)、`63184f8`(deploy C3)、`94030f9`(frontend C2)、`8a61f85`(backend C1)、`66ab2bc`(基线)；master `37661e5`。
- **[I]** `version:4/schemaVersion:4` 只表示 DB 迁移版本 LATEST_VERSION=4（C1 前后均 4），**不能区分 commit**。
- **[U+M]** 远端 master `37661e5` 不含任何 Nexora 后端代码（只有社交链接改动），生产不可能是从 master 直接构建；到底从 feature 分支、某 tag 还是手工上传，需手动确认。

### Q5. 当前 `server/` 与 feature 分支 `backend/` 的对应关系？
- **[V]** **同源代码的前后两代目录**：C1 提交 `8a61f85`「migrate server to backend」删除旧 `server/`（22 个 D）、新增 `backend/`（86 个 A），`git log` 证实。
- **[V]** 迁移对照：旧 `server/src/index.js`（入口，`node src/index.js`）→ 新 `backend/src/index.js`；旧 `server/src/routes/health.js`（字段 `uptime`）→ 新 `backend/src/controllers/health.js`（`uptimeSeconds/schemaVersion/version/environment`）；DB 迁移 001–004 沿用，LATEST_VERSION=4。
- **[V]** `server/server.js` 这一**具体路径不属于任一代**（旧入口是 `src/index.js`），它是 Uptime Kuma 镜像内的文件，与 Nexora 的 server/ 目录无关。
- **[I]** 生产 health 用新版字段 → 生产 Nexora 来自 `backend/` 一代（或等价构建），不是旧 `server/src/` 一代。

### Q6. 生产数据库路径是否与部署文档一致？
- **[V]** 三处默认值口径（历史报告已记）：`backend/.env.example` 默认 `DB_PATH=./data/nexora.db`（相对）；`deploy/env.production.example` 与备份脚本用 `/data/nexora/data.db`（InstaBox 绝对盘）；LXI 可行性报告建议 `DB_PATH=/workspace/apps/myapp/data/nexora.db`（LXI 路径）—— **三者不一致**。
- **[U+M]** 生产实际 `DB_PATH` 写在生产 `api.env`（禁止读取）→ 无法确认。health 只报 `db:"up"/schema:"ok"/schemaVersion:4`，**不暴露路径**（代码刻意如此）。
- **[I]** 生产 `db:up + schema:4` 说明数据库可迁移到 v4，与文档「迁移 001–004」一致；但物理路径无法从本环境核验，需手动。

### Q7. 生产进程由谁管理，guest 能看到哪些信息？
- **[V]** 本环境（InstaBox 沙箱 thevpcc，guest `user uid=1000`）：
  - 能读：`ps`（进程列表/PPID/user/etime/cmdline）、`ss`/`/proc/net/tcp`（端口与 socket inode）、`docker ps --no-trunc`（容器镜像/命令/端口映射）、`/proc/<pid>/stat`（非敏感字段）、guest 可读文件、`journalctl --user`（本用户 unit）。
  - **不能读**：root 进程 `/proc/<pid>/cwd`、`/proc/<pid>/exe`（Permission denied）、root 进程 fd→socket inode 映射、root 进程 environ、`api.env`、生产代码目录（guest 文件系统无 Nexora 痕迹）、系统 journal 中相关内容。
  - `nexora-api.service`：`is-active=inactive`、`is-enabled=not-found`（guest user unit 视角未注册）—— **[I]** 这不代表生产没有服务；生产在另一台主机，本沙箱的 unit 状态与 Nexora 生产无关。
- **[U+M]** 公网 Nexora 后端（Apache/Plesk）的进程管理方、日志入口、env 均由 LXI 面板/管理员掌握，需手动确认。

---

## 2. 与 BATCH38-A 结论的修正对照

| BATCH38-A 的说法 | 本批核实结果 | 处理 |
|---|---|---|
| 「生产入口 `node server/server.js`，与 HEAD 不符，来源不明（P1-0）」 | **[V] 该进程是 Uptime Kuma 容器，与 Nexora 无关**；误把监控容器当后端 | **撤销该 P1-0 推断**，改为「[U+M] 生产部署信息不可从本环境核验」 |
| 「生产 guest 视角无 backend/ 路径」 | **[V] 成立，但原因是本沙箱不是生产机**（通用工具机），而非生产代码缺失 | 保留事实，修正归因 |
| 「health schemaVersion=4 说明功能可用但来源不明」 | **[V] health 字段证明是新版 backend 功能；SHA 不可从 HTTP 读** | 保留，补充精确原因 |
| 「publicOrigin=http://localhost」 | **[V] 成立**（公网 `/api/feedback/types` 实测）； **[I]** 生产 env 显式设 localhost 或用旧默认 | 保留（环境配置问题，非版本问题），仍需手动核实 env |

---

## 3. 已验证事实 / 推断 / 无法确认 / 需手动 汇总

### 已验证事实 [V]
1. `node server/server.js` = Docker 容器 `louislam/uptime-kuma:2`（命令、容器名、端口映射、子进程、父 containerd-shim 全证据链）。
2. InstaBox 沙箱 thevpcc = 通用工具机（nginx 默认页 80、Uptime Kuma 3001、IT Tools 8090、3x-ui 配置、无 nexora 文件）。
3. 公网 Nexora = Apache/Plesk 主机（`Server: Apache`、`X-Powered-By: PleskLin`），与沙箱不同机。
4. 生产 health 字段 = 新版 backend 格式；旧 server 格式不同 → 生产为新版功能。
5. `server/server.js` 从未在本仓库 Git 历史出现；旧入口 `server/src/index.js`、新入口 `backend/src/index.js`。
6. 生产 `/api/feedback/types` 返回 `site.publicOrigin=http://localhost`。
7. GitHub 公开 commit 与本地一致；master `37661e5` 不含后端代码。
8. guest 权限边界（可读 ps/ss/docker ps/proc stat；不可读 root cwd/exe/env/fd、api.env、生产目录）。

### 合理推断 [I]
1. 生产 Nexora 来自 C1 迁移后的 `backend/` 代码（或等价构建），不是旧 `server/`。
2. LXI 主机可能有沿用 `server.js` 入口惯例的部署（探针先例），但具体配置未验证。
3. `version/schemaVersion=4` 是 DB 迁移版本，不能区分 commit。
4. `nexora-api.service` guest not-found 与生产无关（不在同一主机）。

### 无法确认 [U]
1. 生产精确部署目录与运行时 cwd。
2. 生产代码的 Git commit SHA / 构建来源（feature / tag / 手工上传）。
3. 生产实际 `DB_PATH` 物理路径。
4. 生产由谁管理、日志入口、env 内容。
5. `publicOrigin=http://localhost` 是 env 显式设置还是默认回退。

### 需手动确认 [M] — MANUAL REQUIRED
| 编号 | 事项 | 由谁 |
|---|---|---|
| M1 | Nexora 生产应用的 LXI 面板任务/Managed Website 配置：工作目录、启动命令、入口、Node 版本 | LXI 管理员/用户本人（面板，本代理禁止访问） |
| M2 | 生产 `api.env` 中 `PUBLIC_ORIGIN`、`DB_PATH`、`ADMIN_COOKIE_*` 实际值 | 用户本人（本代理禁止读 .env） |
| M3 | 生产代码是否来自 GitHub feature 分支某 commit，及部署/构建流程 | 用户本人 / 部署记录 |
| M4 | 生产数据库文件实际路径与备份策略落点 | 用户本人（LXI/主机文件系统） |
| M5 | 公网 `alexmike.lxi.be` 的 Apache 反代目标端口与 `X-Forwarded-For` 处理 | LXI 管理员（面板/Apache 配置） |
| M6 | `nexora-api.service` 是否在与公网后端不同的主机上注册、是否实际在用 | 用户本人 |

---

## 4. 对后续 BATCH38-B 的影响

- **P1-0 应撤销/改写**：不再是「生产版本来源不明的 P0 级风险」，而是 **[U+M] 部署信息不可从本环境核验**（不阻断，但部署/回滚前须 M1–M4 手动确认）。
- 连接方案 A/B 的结论（BATCH38-A §5 推荐方案 B）**不受本批影响**，仍成立；本批只是厘清了「观察错进程」的问题。
- 真正需要处理的生产环境配置项仍是：`PUBLIC_ORIGIN=http://localhost`（P1-3）、Cookie 方案统一（P1-2）、trust proxy/XFF（P1-1）—— 均在另一台 LXI 主机上，须手动授权后处置。

---

## 5. 终态与禁止项核对

- Git：HEAD `46fdc5b`、分支 `feature/feedback-support-system`、暂存 0、未暂存 0、master `37661e5`、index tree `4697b891…` —— **均未变化**（报告生成为唯一新增未跟踪文件）。
- 生产环境：未修改 `.env`/数据库/配置；未重启/部署/写 API；未发邮件；未创建保活任务；未访问 CF/LXI 面板；未提权；未读取任何真实凭据。
- 外部服务：公网仅 GET/HEAD 只读；GitHub 仅匿名公开 commit 查询；InstaBox 仅只读 RPC 与只读命令。
- 密钥：全程未读取/输出任何真实凭据。

**本批为只读来源核实，核心结论：BATCH38-A 的 P1-0 基于对 Uptime Kuma 容器的误判，已撤销；生产为新版 backend 功能的等价部署，精确来源须 MANUAL REQUIRED（M1–M6）。已停止，等待审核，不自行进入下一批次。**
