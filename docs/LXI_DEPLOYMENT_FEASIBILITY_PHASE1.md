# Nexora 后端在 LXI Free Hosting 的部署可行性审计（Phase L1）

> 报告草案 · 未部署 · 未提交 Git · 未创建 Managed Website · 未点击 Save task
>
> 结论先行：**当前 LXI SSH 沙箱不具备实际部署 Nexora 后端的技术条件。**
> 唯一硬阻塞是出站网络层完全封闭（非单纯 DNS 故障），叠加 `better-sqlite3`
> 原生模块在"无网络 + 无编译器 + 本地二进制不兼容"三重限制下无法在 LXI 安装。
> 本结论有真实命令输出支持；Managed App 运行时的网络策略仍属未验证项。

---

## 0. 执行元信息

- **执行日期**：2026-12-09（GMT+8）
- **审计对象**：Nexora 后端（Express + SQLite/`better-sqlite3`）→ LXI Free Hosting
- **本地分支**：`feature/feedback-support-system`，HEAD `66ab2bc`（未改动、未提交、未推送）
- **本地工作区**：48 未跟踪 + 64 修改（均为 P0–P4 阶段遗留，本次只读，未修改任何代码）
- **认证方式**：Windows OpenSSH 私钥 `lxi_workbuddy_ed25519`，`BatchMode=yes` 强制密钥登录，全程未使用/未接触密码
- **约束遵守**：未执行 `npm install/ci`、未改 npm registry、未用第三方镜像、未向 Resend 发信、未写真实数据库、未改系统配置、未用 sudo、未删除任何文件

---

## 1. 本地代码审计结果（L1-A）

### 1.1 结构与依赖

| 项 | 实测值 |
|---|---|
| 后端入口 | `backend/src/index.js`，`node src/index.js` |
| 引擎要求 | `engines.node = ">=20"` |
| 生产依赖 | `better-sqlite3 ^11.10.0`、`cors ^2.8.5`、`dotenv ^16.4.7`、`express ^4.21.2` |
| lockfile | `backend/package-lock.json`，lockfileVersion 3，108 个包条目 |
| 测试 | 22 个测试文件；本次重跑 **267/267 通过**（8.2s） |
| 前端 | `npm run build` 成功（32.5s，产物正常） |

### 1.2 九个重点问题逐条回答

1. **能否 `npm ci` 安装全部生产依赖？**
   **不能（在 LXI 上）**。`better-sqlite3@11.10.0` 带 `hasInstallScript=true`，安装需运行 `prebuild-install`（下载预编译二进制）或 `node-gyp`（本地编译）。LXI 两条路都不可行（见 §4）。

2. **是否存在需编译的原生 Node.js 模块？**
   **有且只有一个**：`better-sqlite3`（依赖 `bindings` + `prebuild-install`）。本地实测加载正常（SQLite 3.49.2），但依赖 Windows 原生二进制。

3. **SQLite 驱动是否依赖特定 OS/架构？**
   **是**。本地二进制 `build/Release/better_sqlite3.node` 文件头 `4d 5a 90 00` = **Windows PE 格式**；本地环境 `win32 / x64 / ABI 127 (Node 22.23.4)`。LXI 是 `linux / x64 / ABI 137 (Node 24.22.3)`。**OS 格式与 ABI 双重不兼容，本地二进制上传后必然 `MODULE_VERSION`/`invalid ELF header` 失败。**

4. **是否存在硬编码端口？**
   **无业务硬编码**。`config/index.js:87` = `int("PORT", 3000, {min:1,max:65535})`，3000 仅为默认值，可被环境变量覆盖。唯一其他 "3000" 是字段校验上限（`validation.js:15`），非端口。

5. **是否正确使用 `process.env.PORT`？**
   **是**。经 `config.port = int("PORT", ...)` 读取，`index.js:18` 使用 `app.listen(config.port, ...)`。

6. **是否正确监听 `0.0.0.0`？**
   **是**。`index.js:18` 明确 `app.listen(config.port, "0.0.0.0", ...)`，符合 LXI Managed Website 要求。

7. **是否存在将数据库放入临时目录的风险？**
   **有风险，需部署时显式设置**。`config/index.js:89` 默认 `DB_PATH = ./data/nexora.db`（相对路径，取决于 cwd）。若应用以临时工作目录启动且未注入 `DB_PATH`，数据库会落到非持久路径。LXI 部署必须显式设 `DB_PATH=/workspace/apps/myapp/data/nexora.db` 或同等持久路径（持久化本身仍待实测，见 §5）。

8. **`.env.example` 的 `DB_PATH` 是否与备份脚本一致？**
   **不一致（已确认的问题）**：
   - `backend/.env.example:14` → `DB_PATH=./data/nexora.db`
   - `backend/scripts/backup.sh:6` → 默认 `/data/nexora/data.db`
   - `deploy/env.production.example:15` → `DB_PATH=/data/nexora/data.db`（InstaBox 路径）
   三处默认值互不统一，LXI 迁移前必须统一为一个显式的绝对路径，否则备份会读错库。

9. **P4 部署草案是否符合 LXI 的实际目录和运行机制？**
   **不符合，需重做**。P4 草案（`deploy/` 8 个文件）全部针对 **InstaBox Sandbox**：`DB_PATH=/data/nexora/data.db`、systemd `--user` 单元、`/data` 持久盘、备份用 Python `sqlite3.Connection.backup()`。LXI 是共享主机面板模式（应用放 `/workspace/apps/myapp`、面板托管 Managed Website、无 systemd 用户单元控制权），草案的服务管理、路径、备份位置均不适用。可作为"备份一致性思路"参考，不可直接照搬。

### 1.3 额外发现（非阻塞但需修复）

- **lockfile 镜像来源**：`package-lock.json` 中 `better-sqlite3` 的 `resolved` 指向 `https://registry.npmmirror.com/...`（第三方镜像）。本任务禁用"来源不明镜像"；`npm ci` 会按此 URL 拉取。正式部署前应重新以官方 registry 生成 lockfile（需在联网机器执行，本次未做）。
- 密码学秘密 `IP_SALT` / `FORM_SECRET` 为启动必需项（`secret()` 校验 ≥16 字符，生产拒绝占位符），LXI 部署需通过面板环境变量注入，**不得写入仓库**。

---

## 2. LXI 远程环境审计结果（L1-B）

| 检查项 | 实测结果 |
|---|---|
| 身份 | `alexmike`，`uid=7826 gid=7470`，host `lxi-workspace`，cwd `/workspace` |
| 运行时 | Node `v24.22.3`，npm `11.19.1`，git `2.43.0`，Python `3.12.3` |
| 项目目录 | `/workspace/apps/myapp` 存在，含此前探针 5 个文件 + node_modules，Git 提交 `9b3279e` 完好 |
| `public_html` | `/workspace/public_html`，mtime `2026-12-07 14:18:50 UTC`，与本次无关的目录，未触碰 |
| 应用位置 | 位于 `public_html` 之外（`/workspace/apps/`），符合客服说明 |
| 磁盘容量 | `/dev/vda1` 329G，已用 274G，可用 55G（84%）——**这是底层文件系统容量，不是用户配额** |
| 用户配额 | `quota` 无法读取（`/dev/vda1` 无 quota 接口）；实际占用 `du -sh /workspace` = 5.0M。用户真实配额**未知**，不得把 55G 当成可用配额 |
| npm 缓存 | `/workspace/.npm` 仅 52K，无缓存的 express/依赖，无法离线 `npm ci` |
| 现存应用 | 仅 `/workspace/apps/myapp`（探针），无其他占用 |
| 监听进程 | `ss -ltnp` 无监听项；无 crontab |
| 内存（宿主） | 13Gi total / 5.4Gi available（注意：这是宿主可见内存，非 Managed App 的 256 MiB 限制） |
| 编译工具 | `python3`/`make`/`cc` 存在，`g++` **缺失**（即使有网络，`node-gyp` 编译 better-sqlite3 也会缺少 C++ 编译器） |

---

## 3. DNS 与出站网络测试结果（L1-C，本阶段重点）

**所有检查均为本次重新实测，未沿用旧的探针报告结论。**

| # | 命令 | 结果 | 错误类型/原因 |
|---|---|---|---|
| 1 | `getent hosts registry.npmjs.org / github.com / api.resend.com` | 全部失败 | 无输出（解析失败） |
| 2 | `npm ping --registry=https://registry.npmjs.org/` | 失败（exit=124 超时） | 网络不可达 |
| 3 | `npm view express version --registry=...` | 失败（exit=124 超时） | 网络不可达 |
| 4 | `git ls-remote https://github.com/wu-asia/nexora.git HEAD` | 失败（exit=128） | `Could not resolve host: github.com` |
| 5 | `curl https://registry.npmjs.org/express` | 失败 | `curl (6) Could not resolve host` |
| 6 | `curl https://github.com` | 失败 | `curl (6) Could not resolve host` |
| 7 | `curl https://api.resend.com` | 失败 | `curl (6) Could not resolve host` |
| 8 | Node `fetch('https://registry.npmjs.org/express')` | 失败 | `cause=EAI_AGAIN`（临时 DNS 失败） |
| 9 | `dig registry.npmjs.org A` | 失败（exit=9） | `UDP setup ... failed: network unreachable` × 2；`no servers could be reached` |
| 10 | DNS 服务器 UDP 53（`1.1.1.1` / `9.9.9.9`） | 失败 | `Network is unreachable` |

**关键判别测试（证明不是单纯 DNS 故障，而是整体出站封锁）：**

| 命令 | 结果 | 意义 |
|---|---|---|
| `ping -c1 1.1.1.1 / 8.8.8.8 / 104.16.0.1` | 无回包 | ICMP 出站被封 |
| `curl https://1.1.1.1:443` | `curl (7) connect ... after 0 ms: Couldn't connect` | 直连 IP 的 TCP 443 立即失败（0ms，路由层拒绝） |
| `curl https://104.16.0.1:443` | `curl (7) ... after 0 ms` | 同上 |
| `curl --resolve registry.npmjs.org:443:104.16.0.1 ...` | `http=000 time=0.000122` | 绕过 DNS 指定真实 IP + SNI 仍失败（`http=000`） |

**结论**：`/etc/resolv.conf` 配置的是 `1.1.1.1`/`9.9.9.9`，但 UDP 53 到这些服务器返回 `Network is unreachable`；绕过 DNS 直连公网 IP 的 TCP 443 也在 0ms 失败。**这是 SSH 沙箱网络层完全没有出站路由，DNS 失败只是其表征。** 重复测试（DNS 两次）结果一致，非偶发。

- **npm registry**：不可达（§3 #2/#3/#5）
- **GitHub**：不可达（§3 #4/#6）
- **Resend 网络入口**：DNS 层即失败（§3 #7），**未发送任何真实邮件、未使用任何 API Key**
- **HTTPS/TLS**：因 TCP 连接无法建立，未进入 TLS 握手阶段；TLS 本身无法在 SSH 沙箱内验证

> 重要限定：以上结论适用于 **SSH 沙箱进程**。Managed Website 由面板在另一运行时启动，其出站策略可能不同（需真实创建应用才能验证）。不得将"SSH 无出站"外推为"Managed App 无出站"，反之亦然。

---

## 4. Node.js 24 兼容性与依赖分析（L1-D）

| 问题 | 判定 | 依据 |
|---|---|---|
| Nexora 后端兼容 Node 24？ | **理论上可行** | `engines >=20`；Express 4 / cors / dotenv 为纯 JS。但唯一实证（267 测试）在 Node 22 本地完成，Node 24 上**无实际运行证据** |
| SQLite 驱动能否在 LXI 运行？ | **尚未验证且存在阻塞** | better-sqlite3 需原生二进制；LXI 无法下载预编译包、无法本地编译 |
| 是否需原生模块编译？ | **是** | `better-sqlite3 hasInstallScript=true`，依赖 prebuild-install / node-gyp |
| 本地上传的 ABI/OS/libc 风险？ | **确定不兼容** | 本地 `4d5a` Windows PE + ABI 127 vs LXI Linux ELF + ABI 137；二进制格式与 ABI 双重冲突，必然加载失败 |
| 前后端依赖是否需分开安装？ | **是（若未来可行）** | 前端为静态构建（Cloudflare Pages），后端依赖才需进 LXI；不应把前端 node_modules 上传 |
| 256 MiB 内存限制影响？ | **尚未验证** | Express+better-sqlite3 常驻内存通常远低于 256 MiB，但无 LXI Managed App 实测数据；休眠/冷启动叠加效应未知 |

**`better-sqlite3` 在 LXI 安装的三条路全部被堵：**
1. `npm ci`（prebuild-install 下载预编译二进制）→ 无出站网络，失败；
2. `node-gyp` 本地编译 → 无出站下载 node headers + `g++` 缺失，失败；
3. 本地上传已编译二进制 → Windows PE / ABI 127 vs Linux ELF / ABI 137，失败。

---

## 5. 数据库与运行机制风险（L1-E）

| 风险项 | 判定 | 说明 |
|---|---|---|
| SQLite 放 `/workspace/apps/myapp` 下 | **理论上可行** | 该目录为应用自身目录，可写；但需显式设置 `DB_PATH` 绝对路径 |
| 休眠后数据库文件是否保留 | **尚未验证** | LXI 客服仅说明"空闲 10 分钟休眠、下次请求唤醒"，未明确休眠是否影响文件持久性。不得推断 |
| 应用重启后数据库是否保留 | **尚未验证** | 同上；若 Managed App 使用临时文件系统，重启可能丢失。需官方说明或实测 |
| 备份文件能否创建/恢复 | **理论上可行但未在 LXI 验证** | P4 的 Python `backup.py`（WAL 在线备份 + `backup()` + 校验）思路正确，但路径为 InstaBox 的 `/data/nexora`，LXI 需改路径并用 `python3`（LXI 实测有） |
| 休眠对验证码时效的影响 | **存在风险** | 邮箱验证码 TTL 600s、proof token 900s、登录码 600s。若休眠导致请求排队/冷启动慢于 TTL，用户可能拿到已过期结果。需实测冷启动延迟 |
| 冷启动对 API 请求的影响 | **存在风险** | 休眠唤醒后首个请求可能承载初始化（DB 打开 + 4 个迁移检查）延迟；`index.js` 已设 keepAliveTimeout 65s，但那是为 InstaBox 唤醒设计，与 LXI 机制未必匹配 |
| SQLite 并发写入瓶颈 | **理论上可控** | 已启用 `journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5000`。单 Managed App 低并发场景下通常够用，无实测 |
| WAL/连接池/超时是否需调整 | **尚未验证** | 现有配置合理，但需结合 LXI 休眠与 50% 单核 CPU 限制实测；不得预先断言 |

---

## 6. 结论分类汇总

### 已验证可行（有真实测试结果支持）
- LXI 私钥 SSH 登录可用；Node 24 / npm 11 / git 2.43 / Python 3.12 环境就绪。
- 应用可放在 `/workspace/apps/myapp`（`public_html` 之外），符合客服说明。
- Nexora 后端代码本身健康：267/267 测试通过、前端构建成功、端口与 `0.0.0.0` 监听合规。
- LXI 出站网络**确认为完全封锁**（DNS + 直连 IP 双重实测，可重复）——这是一个**已验证的阻塞事实**。

### 理论上可行（从配置/文档判断，无运行证据）
- Express 4 / cors / dotenv 在 Node 24 上运行（纯 JS，engines >=20）。
- SQLite 数据结构与 WAL 配置在低并发下可用。
- 备份思路（Python `Connection.backup()` 在线一致性快照）正确。
- 服务在 `public_html` 外目录运行、通过面板 HTTPS 发布的概念模型。

### 尚未验证或存在阻塞
- **硬阻塞**：LXI SSH 沙箱无出站网络 → `npm ci` 无法下载依赖。
- **硬阻塞**：`better-sqlite3` 三条安装路径（下载预编译 / 本地编译 / 本地上传二进制）全部失败。
- **硬阻塞**：`g++` 缺失，无本地编译原生模块能力。
- 未验证：Managed App 运行时的出站策略（可能与 SSH 沙箱不同）。
- 未验证：数据库文件在休眠/重启后的持久性（无官方说明，不得推断）。
- 未验证：256 MiB 内存与 50% 单核在真实负载下的表现。
- 未验证：冷启动延迟对验证码时效与用户体验的影响。
- 待修复：三处 `DB_PATH` 默认值不一致；lockfile 指向第三方镜像；P4 草案路径不适用于 LXI。

---

## 7. 是否建议进入 Phase L2

**不建议现在进入"实际部署"阶段。** 理由：

1. 当前 LXI SSH 沙箱无出站网络，`better-sqlite3` 无法安装，后端**无法启动**——这是可验证的硬阻塞，不是"试试看"能绕过的。
2. 即使改用面板 Managed Website，也必须先确认其运行时是否满足两个前提：**(a) 出站网络是否开放**（决定能否 `npm ci`）；**(b) 是否提供预编译原生模块或允许上传匹配 ABI 的二进制**（决定 better-sqlite3 能否加载）。这两项不确认，部署必然失败。
3. 用户明确要求"先证明 LXI 能否承载 Nexora 后端，不要强行得出可以部署的结论"。本次证据指向"当前条件下不能"。

**若仍要继续，建议的下一个最小验证阶段（Phase L2 候选，需单独授权）**：
- 由用户向 LXI 官方确认（或授权创建一个**测试用** Managed Website，非 Nexora 正式环境）：
  - Managed App 运行时是否有出站网络；
  - 是否有预装 `better-sqlite3` 或允许上传自定义原生模块；
  - 应用目录在休眠/重启后是否持久。
- 只有在 (a) 出站开放 且 (b) better-sqlite3 可加载 两项都成立时，才值得进入 Nexora 后端迁移。

---

## 8. 下一阶段所需明确授权事项

1. **是否授权**向 LXI 客服书面确认上述三项运行时能力（不创建应用、不改环境）。
2. **是否授权**创建一个**测试用途**的 Managed Website（非 Nexora 正式后端），用于实测出站网络与二进制兼容性——如需点击 Save task 或创建面板任务，必须逐项单独授权。
3. **是否授权**在联网的本地机器上重新生成使用官方 registry 的 `backend/package-lock.json`（当前 lockfile 指向第三方镜像）。
4. **是否授权**统一 `DB_PATH` 默认值并制作 LXI 专用部署草案（当前 P4 草案为 InstaBox 设计）。
5. Git 提交/推送：本阶段**未执行**；如需固化本报告，需单独授权（遵循分支隔离：仅 `feature/feedback-support-system`）。

---

## 9. 完成标准自检

- [x] 本地项目审计完成（§1）
- [x] LXI 远程环境审计完成（§2）
- [x] DNS 和 HTTPS 测试完成（§3，HTTPS 在 TCP 层被阻断，已如实记录）
- [x] npm registry 测试完成（§3，不可达）
- [x] GitHub 连通性测试完成（§3，不可达）
- [x] Resend 网络入口检查完成（§3，DNS 层失败，未发信未用 Key）
- [x] SQLite 和原生依赖兼容性分析完成（§4）
- [x] 资源限制和休眠风险分析完成（§5）
- [x] 生成部署可行性报告草案（本文档）
- [x] 列出所有未解决问题（§6）

**本阶段到此结束。未提交 Git、未推送、未创建 Managed Website、未点击 Save task、未部署 Nexora、未修改生产环境。等待明确授权。**
