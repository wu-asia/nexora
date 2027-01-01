# Nexora — 管理员白名单与密码登录报告（2026-12-13）

> 范围：本地开发环境。未 push、未合并、未部署、未对生产库写入、未发送任何真实邮件。

## 1. 请求与结果

| 请求 | 结果 |
|---|---|
| 将 `nexoranta@gmail.com` 加入管理员白名单 | 已写入 `backend/data/dev.db` 的 `administrators`（id=1、`role=owner`、`username=nexoranta`） |
| 创建「密码登录」方式 | 新增 `POST /api/admin/auth/password` + 登录页 `Password` 页签；与验证码登录并存 |
| 密码使用 `@Wyz619619` | 已在本地库以 scrypt 哈希写入；**明文未进入任何仓库文件**（`grep` 全仓 0 命中） |

## 2. 改动清单

### 后端

| 文件 | 说明 |
|---|---|
| `backend/src/utils/password.js`（新） | scrypt 哈希/校验：`scrypt$16384$8$1$<salt b64>$<key b64>`，参数随串保存，便于后续提升成本；读入时校验参数上下界，避免脏记录触发任意开销；`timingSafeEqual` 比较；`random$...` 占位哈希与任何畸形值一律 `false` |
| `backend/src/services/adminAuth.js` | 新增 `loginWithPassword()`：邮箱不存在时对**一次性随机诱饵哈希**做等成本计算（抗时序枚举）；未知地址 / 禁用 / 未设密码 / 密码错误统一 `401 invalid_credentials`；成功走原有 `createSession()`（HttpOnly Cookie + CSRF），并写审计 `admin_password_login`（仅 `role` 与 `method`） |
| `backend/src/routes/adminAuth.js` | 新增 `POST /password`：复用验证码路由的 `loginIpLimit` + `loginUserLimit`（同一地址切换登录方式不会重复占用尝试预算）；仅校验「非空且 ≤200 字符」，**不套用密码字符规则**，避免登录接口反向泄漏密码策略 |
| `backend/scripts/set-admin-password.js`（新） | `npm run admin:password -- <email> [--username]`：密码只从 `NEXORA_ADMIN_PASSWORD` 或隐藏输入读取（**不接受 argv**）；校验字符/长度 → 哈希 → 必要时创建 administrators 行 → 写审计；输出不含密码 |
| `backend/package.json` | 新增 `admin:password` 脚本 |

### 前端

| 文件 | 说明 |
|---|---|
| `src/api/admin.ts` | 新增 `adminPasswordLogin()` 与错误码 `invalid_credentials`；密码只走同源 POST body，不进 URL、不进 storage |
| `src/pages/admin/AdminLogin.tsx` | 顶部 `Email code / Password` 页签；密码默认 `type=password`，可显隐；失败后清空密码框；切换页签清空已输入的密码；文案全英文 |

### 文档

- `README.md`：`/admin/login` 说明、密码登录配置段、测试计数更新（398 / 57）。
- `docs/DEPLOYMENT_P4.md` §2.2：新增「管理员密码登录」段——无新增环境变量、设置命令、安全口径、关闭方式。

## 3. 安全设计要点

1. **无全局默认密码**：能否用密码登录完全取决于该账号 `password_hash` 是否为真实 scrypt 哈希；播种账号是 `random$...` 占位值。
2. **不可枚举**：四种失败（未知地址、禁用、未设密码、密码错误）返回**同一**状态码与文案；未知地址也会付出一次 scrypt 计算。
3. **限流共享**：密码与验证码共用 `admin-login-ip:*` / `admin-login-user:*` 计数。
4. **无明文落地**：脚本不打印密码、不写文件；审计 detail 仅 `{role, method}`（测试断言 detail 不含密码、长度、`password` 键）。
5. **不 trim、不改大小写**：`"  padded secret  "` 与其 trim 后的值互不通过（有测试）。
6. **弱因子定位**：密码登录是比邮箱验证码更弱的通道；若某账号不需要，将其 `password_hash` 重置为 `random$...` 即可关闭，不影响验证码登录。

## 4. 本地实测证据（2026-12-13 22:5x）

**数据库**（`backend/data/dev.db`，迁移 5 已应用）：

```
administrators: (1, 'nexoranta', 'nexoranta@gmail.com', 'owner', disabled=0, password_hash 前缀 'scrypt$163')
audit: admin_password_created {"email":"nexoranta@gmail.com","created":true,"method":"cli"}
       admin_password_login   {"role":"owner","method":"password"}
```

**HTTP（后端 `localhost:3000`）**

| 请求 | 结果 |
|---|---|
| 正确邮箱 + 正确密码 | `200`，`Set-Cookie: nexora_admin=…; HttpOnly; Path=/api/admin; SameSite=Lax; Max-Age=43200`，返回 `csrfToken`，`admin.role=owner` |
| 携带 Cookie 访问 `/api/admin/auth/me` | `200`，`auth: "session"` |
| 正确邮箱 + 错误密码 | `401 invalid_credentials`，无 `Set-Cookie` |
| 未知邮箱 + 正确密码 | `401` **同一** error 与文案，无 `Set-Cookie` |

**浏览器端到端**（无头 Chrome，`localhost:5173`）：`/admin/login` → 点 `Password` 页签 → 输入邮箱与密码 → `Sign in` → 跳转 `/admin`，页面显示 `nexoranta@gmail.com · owner`，最近活动出现 `admin_password_login`。截图：`docs/reports/admin-password-login.png`。

**邮件**：整个流程未触发任何发信；`email_send_log` 最新记录仍为 2026-12-06 的历史行。

## 5. 自动化校验

| 项目 | 结果 |
|---|---|
| 后端测试 `npm --prefix backend test` | **398 / 398 通过**（新增 `password-hash` 12 项、`admin-password-login` 14 项、`admin-password-throttle` 2 项） |
| 前端测试 `npx vitest run` | **57 / 57 通过**（新增登录页密码方式 4 项） |
| `npx tsc -b --noEmit` | 0 错误 |
| `npm run build`（默认） | 成功 |
| `VITE_API_BASE_URL=https://alexmike.lxi.be npm run build` | 成功，产物含该地址；随后已复原默认构建 |
| `dist/` 中文残留 | 0 文件 |
| 仓库内明文密码 `Wyz619619` | 0 命中 |

## 6. 边界与后续

- **未执行**：Git 提交/推送/合并、生产部署、生产库写入、生产 env 修改、DNS、Apache、真实邮件。
- **生产启用密码登录需要单独授权**：在 VPS 上执行同一脚本（数据库为 `backend/data` 下的生产库）才会在生产生效；本报告只对本地库生效。
- 可选加固（尚未实施，需要时再授权）：为密码登录增加独立开关变量（如 `ADMIN_PASSWORD_LOGIN=false`）、失败审计计数、或强制密码轮换策略。
- 本地运行方式：`backend` 目录 `npm start`（:3000）+ 根目录 `npm run dev`（:5173，已写入 `.env.local` 的 `VITE_API_BASE_URL=http://localhost:3000`）。
