# deploy/ — InstaBox Sandbox 部署配置草案（第一阶段产物）

> **状态：草案 / 未部署 / 未启用 / 未提交。**
> 本目录所有文件仅用于「配置准备」，**尚未**写入 VPS、**尚未**注册 systemd、
> **尚未**发布端口、**尚未**修改 Cloudflare Pages、**尚未**执行任何数据库操作。
> 任何应用动作都必须等待用户对本阶段报告的明确授权。

## 与 P4 报告的关系

`docs/DEPLOYMENT_P4.md` 是通用生产部署方案（推荐常驻主机）；
本目录是**针对现有 InstaBox Sandbox（`thevpcc`）的具体落地草案**。
两者对「免费计划生命周期」的结论一致：**该沙箱不能合规地 7×24 持续运行**。

## 文件清单

| 文件 | 用途 | 目标位置（授权后） |
|---|---|---|
| `env.production.example` | 后端环境变量模板，全部值为占位符、无真实密钥 | `/data/nexora/secrets/api.env`（权限 `600`，owner `user:user`） |
| `nexora-api.service` | systemd **user** unit，`PORT=3001`、`Restart=always` | `~/.config/systemd/user/nexora-api.service` |
| `nexora-backup.service` | 备份 oneshot unit | `~/.config/systemd/user/nexora-backup.service` |
| `nexora-backup.timer` | 每日备份调度（**仅数据保护，非保活**） | `~/.config/systemd/user/nexora-backup.timer` |
| `backup.py` | Python 在线一致性备份（替代缺失的 `sqlite3` CLI） | `/data/nexora/app/backend/scripts/backup.py` |
| `restore.sh` | 强制顺序的恢复流程 | `/data/nexora/app/backend/scripts/restore.sh` |
| `smoke-test.sh` | 联系表单 / 邮件 / 数据库读写功能检查 | 运维机本地执行，不落 VPS |

## 合规红线（本目录已遵守）

- **不修改 / 不覆盖 / 不停止 `ka-http.service`**；后端独占 `3001`，实测该端口空闲。
- **不含任何保活机制**：无 self-ping、无 keepalive cron、无外部活动租约、
  无周期性唤醒探测、无 `auto-suspend` / `max-run` 调参尝试。
  `nexora-backup.timer` 仅用于数据保护，`Persistent=true` 是挂起后补跑一次备份，
  不构成活动租约，**不会**阻止 30 分钟空闲挂起。
- **不购买付费计划**；免费计划的 `autoSuspendAfterSeconds=1800` 与
  `maxRunMinutes=480` 保持原样。
- **不修改 DNS**；API 地址使用平台 `port publish` 分配的 HTTPS URL。
- **不执行生产切换**；Cloudflare Pages 的 `VITE_API_BASE_URL` 仅在授权后重构建。
- **不提交 / 不推送 / 不合并分支**（本阶段任务约束）。

## 授权后的应用顺序（本阶段不执行）

1. 用户确认代码送达方式（推送当前功能分支，或直接从本地工作区打包上传）。
2. 在 VPS 创建目录布局 `/data/nexora/{app,secrets,backups,restore}`，权限收敛。
3. 放置代码，`npm ci --omit=dev`（或 `npm install --omit=dev`，见报告 B4）。
4. 由**用户本人**填写 `api.env` 真实值；`chmod 600`，确认不进 Git。
5. `systemctl --user daemon-reload && systemctl --user enable --now nexora-api.service`。
6. 由**用户在已登录的机器 / 控制台**执行 `instabox port publish thevpcc 3001`。
7. 按 `smoke-test.sh` 执行功能检查；再执行备份与恢复演练。
8. 最后才考虑 Cloudflare Pages 重新构建（属生产切换，需单独授权）。

> 步骤 6 需要 InstaBox 登录凭证：实测沙箱内 `instabox port list` 返回
> `not_logged_in`，该命令无法在沙箱内代为执行。
