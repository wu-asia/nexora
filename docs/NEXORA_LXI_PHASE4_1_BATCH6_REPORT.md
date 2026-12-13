# Nexora — LXI Phase 4.1 Batch 6（D.9-A）执行报告

**报告时间**：2026-12-12（UTC 11:38–11:42）
**范围**：D.9-A「重新创建测试环境 Node.js Website 任务」
**结论**：**网站已在线**。`https://alexmike.lxi.be/health` 返回 200，后端运行新代码且驱动为 `node:sqlite`。
**本批实际执行**：只读 SSH 检查 3 次、面板只读导航（未提交任何表单）、1 次公网 `GET /health`。
**本批未执行**：未创建/修改/删除任务、未改源码/`.env`/依赖、未 npm install、未执行迁移、未发真实邮件、未改 DNS/Cloudflare、未 commit/push。

---

## 0. 必须先更正的前提

Phase 4.0 报告沿用了「原任务 `nexora-test` 已被误删」这一前提，并据此把 D.9-A 定义为「重新创建任务」。

**该前提与当前面板事实不符**：任务 `nexora-test` **存在**，类型 `Node.js website`，状态 `Running`，命令为
`cd /workspace/apps/nexora-test && npm start`，面板还提供 `Edit task` / `Pause` / `Delete task` 三个操作。

**我无法确定该任务是谁、在什么时间创建的**，面板没有暴露创建时间，也没有可读的审计记录；页面顶部只有一条通用的 `Changes saved.` 提示。因此本报告不声称「任务是我创建的」，也不声称「任务从未被删除」。事实口径为：**执行 D.9-A 时任务已处于 Running 状态**。

由此，D.9-A 的实质工作从「创建任务」转为「核实既有任务是否真的在跑、是否跑的是阶段 3 代码、并取得真实 HTTPS 地址」。

---

## 1. 执行前检查（7 项，全部通过）

| # | 检查项 | 结果 |
|---|---|---|
| 1 | 项目目录 / 启动脚本 / `.env` | `/workspace/apps/nexora-test`；`name=nexora-api`、`version=2.0.0`、`scripts.start=node src/index.js`；`.env` 16 键 639 B |
| 2 | `DB_DRIVER` | `DB_DRIVER=node:sqlite`（唯一 1 行） |
| 3 | `node_modules` 已安装 | 106 顶层 / 956 文件 / 17 MB，mtime `2026-12-12 10:41:22`（D.6 结果，未重装） |
| 4 | 数据库基线 | `sha256=90122929…e2e09`、212 992 B、mtime `2026-12-11 14:53:52` — 与 D.1 一致 |
| 5 | 残留进程 | 无（注：见 §5，该检查在沙箱内存在盲区） |
| 6 | 备份 | 3 份备份在位且哈希与 D.1/D.2 记录一致 |
| 7 | 密钥 | 全程未读取、未输出任何 `.env` 值 |

---

## 2. 面板任务配置（只读观察）

| 项 | 值 |
|---|---|
| 账号 / 域名 | `alexmike.lxi.be` · **Free** |
| 任务名 | `nexora-test` |
| 类型 | `Node.js website` |
| 状态（面板显示） | `Running` |
| 启动命令 | `cd /workspace/apps/nexora-test && npm start` |
| 面板入口 | `https://panel.lxi.be/lxi-dashboard/jobs.cgi?dom=17966526541590247&xnavigation=1`（Scheduled tasks & workers） |
| 可用操作 | `Recent output` / `Edit task` / `Pause` / `Delete task` |

面板在该页同时声明了两条平台约束：

- 定时任务：最多每分钟运行一次、不重叠、全部使用 UTC；单次命令须在 **50 秒 / 15 CPU 秒**内结束，worker 上限 **256 MiB**，重启自动。
- **Node.js website：`Paid apps run continuously. Free apps start on request and sleep after ten idle minutes.`**

即：免费计划下本服务**按请求唤醒、空闲 10 分后休眠**。这是平台既定策略，不构成「保活」，也未被我改动。

---

## 3. 启动日志（面板 `Recent output`，原文摘录）

```
Starting lxi-job-13c6f483e78949e0817e6e6348ac453e.service - LXI hosting nodeweb...
Started lxi-job-13c6f483e78949e0817e6e6348ac453e.service - LXI hosting nodeweb.
> nexora-api@2.0.0 start
> node src/index.js
[db] driver=node:sqlite (explicit)
[nexora-api] listening on http://0.0.0.0:8000
[nexora-api] env=production schema=v4 db=/workspace/apps/nexora-data/nexora.db
[nexora-api] cors allow-list: http://localhost:5173
[nexora-api] legacy admin token: disabled
```

三处关键事实：

1. **运行的是阶段 3 代码**：`nexora-api@2.0.0` + `driver=node:sqlite (explicit)`，说明 D.4–D.6 的源码与依赖重建已生效，且驱动是显式指定、未发生回退。
2. **端口是 8000，不是 3000**：`.env` 里 `PORT=3000`，但平台注入 `PORT=8000`；`dotenv` 不使用 `override`，因此平台值优先。这一点在 Phase 4.0/4.1 各批中从未验证过，是本批新增事实。
3. **托管方式是 systemd**：unit 名 `lxi-job-13c6f483e78949e0817e6e6348ac453e.service`，由平台托管，不是前台进程。
4. `schema=v4` 说明启动未执行任何迁移（与 D.8 的 `user_version=4=LATEST_VERSION` 判断一致）；`legacy admin token: disabled` 表明 break-glass 仍处于关闭状态（生产加固未被绕过）。

---

## 4. 公网健康检查（本批唯一一次公网请求）

**请求**：`GET https://alexmike.lxi.be/health`

**响应**（HTTP 200，`time_total=3.359886s`，126 字节）：

```json
{"ok":true,"status":"ok","uptimeSeconds":115,"db":"up","schema":"ok","schemaVersion":4,"version":4,"environment":"production"}
```

**响应头要点**：`Server: Apache`、`Strict-Transport-Security: max-age=31536000`（HSTS 已生效）、`Cache-Control: no-store`、`X-Frame-Options: DENY`、`Vary: Origin`；前端为 Apache 反向代理（`X-Powered-By: PleskLin`）。

**解读**：

- `db=up` + `schema=ok` + `schemaVersion=4` → 应用通过 `node:sqlite` 成功挂上了 `/workspace/apps/nexora-data/nexora.db`，schema 版本正确。
- `uptimeSeconds=115` → 进程已运行约 115 秒，说明本次请求到来前/到来时服务是活的（与「按请求唤醒」策略一致）。
- `TIME_TOTAL=3.36s` 明显高于 D.8 本地回环的 0.02–0.09s，包含冷启动/代理链路开销。

**实际 HTTPS 地址**：`https://alexmike.lxi.be/`（面板 `Open website ↗` 指向该地址，为平台默认分配，未改 DNS）。

---

## 5. 一个必须记录的检查盲区（更正 D.8 的结论）

本批最初用 `ps` / `ss` 判断「没有进程、3000 端口未监听」，据此一度认为服务没跑。实际原因是：

> **SSH 会话本身运行在 `bwrap --unshare-pid --unshare-ipc --unshare-uts --unshare-cgroup` 沙箱内**，`/proc` 被 `--remount-ro` 且 PID 命名空间隔离，`/home/alexmike` 被 `--bind` 到 `/workspace`。因此 `ps` 只能看到沙箱内 3 个进程，宿主上的平台服务与我完全不可见。

**这条结论必须回填到 D.8**：D.8 报告中「无残留进程 / 端口释放」的证据同样来自该沙箱，对宿主上平台托管服务的判断**不具备证明力**（D.8 当时启动的确实是沙箱内前台进程，其进程内行为有效；但「宿主无进程」这一延伸判断无效）。

同时 `ss -ltn` 显示 `0.0.0.0:8000` 处于 LISTEN，正是本任务的监听端口 —— 这也是后来能在日志中确认 `PORT=8000` 的旁证。

---

## 6. 数据库前后指纹（零变化）

| 项 | 值 |
|---|---|
| 主库 SHA-256 | `90122929823407acac941578522283db27fa4f4aeea7a247609b50fed80e2e09`（与 D.1 完全相同） |
| size / mtime / ctime | `212992` / `2026-12-11 14:53:52.090616942` / 同上 |
| `integrity_check` | `ok` |
| `foreign_key_check` | 0 行 |
| `user_version` | 4 |
| `journal_mode` | `wal` |
| 表 / 索引 | 14 / 27 |
| 非空表 | `administrators=1`、`email_policy=1`、`email_policy_overrides=1`，合计 3 行（与 D.1 基线逐表一致） |
| 目录内容 | `nexora.db` + `nexora.db-shm`(32 768 B, 11:39) + `nexora.db-wal`(**0 字节**, 11:39) |

**说明**：`-wal` / `-shm` 是应用以 WAL 模式打开数据库时由 SQLite 自行生成的附着文件，`-wal` 为 0 字节说明**没有任何事务落盘**；主库三项指纹（sha / size / mtime）连 ctime 都未变。按授权**未删除任何辅助文件**。

启动时的 `ensureOwnerSeed()` 在此条件下为 no-op（owner 与 override 均已存在），与 D.8 的只读推演一致，本批由「库指纹零变化」得到实测印证。

---

## 7. 网站当前的可用面与不可用面

**可用**：

- `GET /health` → 200（公网、HTTPS）。
- 后端全部 `/api/*` 端点已随服务在线上（但未做任何调用验证）。

**不可用 / 受限**：

1. **根路径没有前端**：`src/app.js` 只挂载 `/health` 与 `/api/*`，末尾是 `notFoundHandler`。故 `GET https://alexmike.lxi.be/` 会返回 404 JSON，而不是 Nexora 页面。前端（Vue）未部署到此域名。
2. **CORS 仍只允许 `http://localhost:5173`**（日志原文 `cors allow-list: http://localhost:5173`）。若前端从其他源调用 API，会被 CORS 拒绝。
3. **管理员登录会真实发信**：`legacy admin token: disabled`，管理员只能走邮箱验证码 → 一旦触发登录即真实调用 Resend。
4. **免费计划冷启动**：空闲 10 分钟后休眠，下次请求需等待唤醒（本次观测 3.36s）。

---

## 8. 未解决事项

| 优先级 | 事项 | 说明 |
|---|---|---|
| P0 | CORS / `PUBLIC_ORIGIN` 未对齐真实 HTTPS 源 | 需改 `.env`，属 D.9-B，须单独授权 |
| P0 | 前端未部署到该域名 | 需决定走 Cloudflare Pages 还是 `public_html`，涉及 Cloudflare 配置，本阶段禁止 |
| P1 | `backend/package-lock.json` 仍未纳入 Git | 本轮按要求未 `git add` |
| P2 | 免费计划休眠策略下的可用性边界 | 冷启动 3.36s；不得加保活；演示可用、不可承诺 7×24 |
| P3 | `src/routes/diagnostics.js` 仍在项目树内（未挂载） | 需单独授权移出 |
| P3 | `-wal`(0 B) / `-shm` 存在 | 运行期禁止删除；服务优雅停止后由 SQLite 自行清理 |
| — | 任务创建者/创建时间不可考 | 面板无审计视图，只能以现状为准 |

---

## 9. 本批结论

1. **D.9-A 的目标事实上已达成**：测试环境 Node.js Website 任务存在且在运行，跑的是阶段 3 代码（`node:sqlite` 显式驱动），公网 HTTPS 地址为 `https://alexmike.lxi.be/`，`/health` 200。
2. 该达成**不是我创建的**：本批未对任务做任何写操作，只做了只读核实。
3. 数据库零变化，无邮件发送，无配置改动。
4. 网站目前只是「后端在线」，尚不是「用户可用的网站」——缺前端部署与 CORS 对齐，属 D.9-B。
5. 新的技术事实有两条必须带入后续批次：**平台注入 `PORT=8000`**；**SSH 会话处于 `bwrap --unshare-pid` 沙箱，`ps`/`ss` 对宿主服务不具备观测能力**。

**已停止，等待审核后决定 D.9-B 范围。**
