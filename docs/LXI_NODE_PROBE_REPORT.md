# LXI Free Hosting — Node.js 环境准备报告（阶段 1–4）

> 状态：**阶段 4 完成，立即停止**。未创建 Managed Website、未点击 Save task、
> 未部署 Nexora、未修改 public_html / DNS / SSL / 邮件 / 数据库 / Cloudflare Pages。
> 测试时间：2026-12-09 (GMT+8)｜目标主机：`panel.lxi.be:2222` (user `alexmike`)

---

## 1. 已完成的文件清单

全部位于 `/workspace/apps/myapp`，Git 仓库已初始化并提交（`9b3279e`，工作区 clean）。

| 文件 | 内容 |
|---|---|
| `package.json` | `lxi-node-probe` v1.0.0，`type: module`，`engines.node >=20`，仅依赖 `express ^4.21.2`；脚本 `start=node server.js`、`dev=node --watch server.js` |
| `server.js` | 独立 Express 应用：`GET /` 返回运行信息 JSON；`GET /health` 返回健康检查 JSON；`process.env.PORT`（带校验与 3000 兜底）；`app.listen(port, "0.0.0.0")`；SIGINT/SIGTERM 优雅关闭 |
| `package-lock.json` | 本地 npm 生成，`lockfileVersion 3`，SHA-256 `c5a07104fd67b181621815467a8734b9bda5016d5bfe4819c824048dc0368255`，**已纳入 Git** |
| `.gitignore` | 忽略 `node_modules/`、`npm-debug.log*`、`.DS_Store`；lock 文件未被忽略 |
| `README.md` | 说明这是独立探针、非 Nexora、无密钥；端点与启动方式 |
| `node_modules/` | 68 个包，纯 JS，无原生二进制；已被 Git 忽略 |

未删除任何文件或目录；未触碰 `/workspace/public_html`（mtime 仍为 2026-12-07 14:18:50 UTC）。

## 2. 安装的依赖与版本

| 项 | 版本 / 值 |
|---|---|
| Node.js（LXI 实测） | **v24.22.3** |
| npm（LXI 实测） | **11.19.1** |
| git | 2.43.0 |
| Express（实际安装） | **4.22.3**（满足 `^4.21.2`） |
| 依赖包总数 | 68（全部纯 JS，无 `.node` 原生模块） |
| 磁盘 | `/workspace` 329G，已用 274G，**可用 55G** |

**重要获取方式说明**：LXI 沙箱**无出站网络**——DNS 对 `registry.npmjs.org` 返回
`getaddrinfo EAI_AGAIN`，`/etc/resolv.conf` 指向 `1.1.1.1`/`9.9.9.9` 均
`network unreachable`，直连公网 IP 443 也失败。因此 `npm install` 在 LXI 上**无法直接运行**。
处理方式：在本地联网机器用同一 `package.json` 执行 `npm install`，生成真实
`package-lock.json` 与依赖树，再把 `node_modules/` + `package-lock.json` 打包上传解压。
未修改 LXI 的 `/etc/resolv.conf`、npm registry、代理或任何系统配置。

## 3. 测试结果（LXI 上实测，自定义 PORT=38765）

| 检查 | 结果 |
|---|---|
| Express 模块加载 | ✅ `express loaded: 4.22.3` |
| `node --check server.js` | ✅ OK |
| `npm ls --depth=0` | ✅ `express@4.22.3`，无缺失 |
| 启动日志 | ✅ `[probe] listening on http://0.0.0.0:38765` |
| `GET /` | ✅ HTTP 200，JSON `{"ok":true,"service":"lxi-node-probe","message":"LXI Node.js probe is running normally.",...}` |
| `GET /health` | ✅ HTTP 200，JSON 含 `ok/status/uptimeSeconds/node/port/listenHost/time` |
| `process.env.PORT` 生效 | ✅ 设为 38765 后实际监听 38765，health 中 `port:38765` |
| 监听地址 `0.0.0.0` | ✅ `ss -ltnp` 显示 `LISTEN 0 511 0.0.0.0:38765 0.0.0.0:*` |
| health JSON 结构校验 | ✅ 6/6 项断言全部通过（ok、status、port、listenHost、node、uptime） |
| 优雅关闭 | ✅ SIGTERM 后日志显示 `shutting down`，端口释放，无残留进程 |

测试进程已停止；LXI 上无任何残留监听端口。

## 4. 官方推荐的启动命令

> 以下为 Linux/Node 通用形式，**尚未**经 LXI 面板 Managed Website 验证（见第 5 节）。

```bash
cd /workspace/apps/myapp
PORT=3000 npm start
# 等价于：PORT=3000 node server.js
```

`package.json` 已声明 `start` 脚本，符合常见 PaaS / Managed Node.js 约定。
应用本身读取 `process.env.PORT` 并绑定 `0.0.0.0`，兼容面板注入端口。

## 5. 仍未验证的问题

1. **LXI Managed Website 的实际启动机制**：面板是否读取 `package.json` 的 `start` 脚本、
   是否自动 `npm install`、是否注入 `PORT`、工作目录与入口文件如何配置——均未验证。
   本阶段**未创建任务、未点击 Save task**（按约束）。
2. **面板侧网络 vs SSH 侧网络**：SSH 沙箱无出站 DNS；Managed Website 运行时的
   出站网络策略是否相同未知（若相同，生产环境也无法 `npm install` 或调用外部 API）。
3. **运行时是否可达公网 / 分配域名**：端口代理、HTTPS 终止、绑定的 host 均未知。
4. **进程模型**：重启策略、崩溃自动拉起、日志查看入口、是否需要 systemd/PM2 均未验证。
5. **开机/任务启动后的持久化**：`/workspace` 是否跨任务重启保留需确认。
6. **Node 24 与 Free 套餐资源限制**：内存/CPU 配额、并发连接上限未知。
7. **依赖安装策略**：若面板在部署时执行 `npm install`，在无出站网络下会失败；
   需确认是否可使用已上传的 `node_modules/`。
8. **端口冲突**：未检查 LXI 是否有其它项目占用常见端口；本探针用 38765 测试通过。

## 6. LXI Managed Website 创建所需的配置（待授权，未创建）

建议创建任务时准备以下字段（具体名称以面板为准）：

| 字段 | 建议值 |
|---|---|
| Application type | Managed Node.js Website |
| Node.js version | 24.x（实测 24.22.3）；若面板只提供 LTS，选 22/24 |
| Working / app directory | `/workspace/apps/myapp` |
| Entry / start command | `npm start`（或 `node server.js`） |
| Port | 由面板注入 `PORT`，应用自动读取 |
| Bind address | `0.0.0.0`（已硬编码） |
| Install command | **需谨慎**：LXI SSH 无外网，`npm install` 可能失败；优先使用已提交 lock 与已上传 `node_modules` |
| Build command | 无（纯 JS，无需构建） |
| Health check path | `/health` |
| Public domain / SSL | 未配置、未修改 |
| Environment variables | 仅 `PORT`（由平台注入）；探针无任何密钥 |

---

## 停止说明

阶段 4 完成，**未**执行：创建 Managed Website、Save task、部署 Nexora、
修改生产环境、修改 DNS/SSL/邮件/数据库、修改 Cloudflare Pages、提交密码或密钥到 Git。
等待用户检查报告并明确授权下一阶段。
