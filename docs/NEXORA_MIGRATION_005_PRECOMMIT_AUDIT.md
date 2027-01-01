# NEXORA — Migration 005 提交前审计（含 BLOCKED 修复）

- 审计时间：2026-12-14 10:56–11:05（UTC+8）
- 修复时间：2026-12-14 11:06–11:20（UTC+8），见 §11
- 审计对象：`backend/src/database/migrations/005_username_unique.sql` 及其代码/测试依赖链
- 仓库：`D:\develop\Sources\nexora`，分支 `feature/ux-completion`，HEAD `4cbfea1`
- 审计方式：**严格只读**。未执行 `fetch`/`push`/`commit`/`add`/`stash`/`checkout`，未运行迁移，未连接生产环境，未发邮件。
- 修复范围：仅 `deploy/backup.py`、`deploy/restore.sh`、`deploy/smoke-test.sh` 与 `docs/DEPLOYMENT_P4.md` 的版本口径。未改 005 SQL、未改后端核心实现、未改前端暂缓文件、未建 006、未动任何数据库。

## 0. 结论

**READY。**

初审判定 **BLOCKED**（理由见下方「初审记录」）；P0 阻塞已在本轮修复并逐项验证（§11），转 **READY**，可以进入提交审批。

关键结论：三个脚本的版本判断不是「把 4 换成 5」，而是各自回答不同问题——

| 工具 | 该回答的问题 | 采用的判断 |
|---|---|---|
| `deploy/backup.py` | 这份文件是不是一个**可还原**的 Nexora 库；旧备份还能不能删 | 区间 `4 ≤ user_version ≤ 5`；**新快照额外要求与源库版本等值** |
| `deploy/restore.sh` | 这份备份**当前代码能不能拉起来** | 区间 `4 ≤ user_version ≤ 5`（4 靠启动迁移补齐，6+ 必须拒绝） |
| `deploy/smoke-test.sh` | 这次部署**是否真的带上了 005** | 下限 `schemaVersion ≥ 5` |

### 初审记录（已被本轮修复覆盖，保留以备追溯）

初审判 BLOCKED：005 的 SQL、约束、映射、测试都完整，但 3 个已跟踪脚本把 schema 版本钉死在 4，落地后备份必然失败、恢复演练中断、冒烟测试直接红。

| 阻塞项（初审） | 位置 | 当时后果 |
|---|---|---|
| `EXPECTED_USER_VERSION = 4` | `deploy/backup.py:26` | 备份任务 `unexpected user_version=5, expected 4` → 迁移后第一次备份即失败 |
| `assert version == 4` | `deploy/restore.sh:48` | 恢复演练在校验阶段中断（`fail "backup validation failed"`） |
| `grep '"schemaVersion":4'` | `deploy/smoke-test.sh:59` | 部署后冒烟测试判定 `schemaVersion != 4` → 整轮检查失败 |

另有文档口径仍是「001→004 / user_version=4」，已一并更新（§11.4）。

除上述之外没有发现代码缺陷。详见 §6。

## 1. Git 状态

### 1.1 分支与引用

| 项目 | 值 |
|---|---|
| 当前分支 | `feature/ux-completion` |
| HEAD | `4cbfea1 docs: align production deployment configuration` |
| 本地 `master` | `37661e5`（陈旧，`behind 7`） |
| 本地 `origin/master` | `bf2a2a3 Merge pull request #1 …` |
| HEAD vs `origin/master` | 落后 1、领先 0 |
| 树对比 | `origin/master^{tree}` = `HEAD^{tree}` = `5f7bddc7…` → **内容完全一致** |

含义：当前分支相对远端 master 没有任何内容差异，PR #1 已把 `4cbfea1` 那棵树带进 master。因此本批次讨论的提交是**在工作区之上新增**的增量，不存在「推空」问题，也不存在合并冲突。

### 1.2 工作区

| 状态 | 数量 |
|---|---|
| 已修改（未暂存） | 38 |
| 已暂存 | 0 |
| 未跟踪 | 34 |
| 合计 | 72 |

审计前后 `git status --short` 行数均为 72，`git diff --cached` 为空，`git stash list` 为空 —— **本次审计没有改动工作区或索引**（报告文件本身除外）。

未跟踪文件中，19 份是历史 batch 报告（`docs/NEXORA_*_REPORT.md`），其余为 005 与密码登录相关的新源文件/测试。

### 1.3 关于远端

已按「不做同步」的要求跳过 `git fetch`。上方 `origin/master = bf2a2a3` 来自本机已有的远端跟踪引用（上一批次 fetch 的结果），本次未刷新，**不排除远端又前进**。这不影响 005 的提交审计。

## 2. Migration 005 本体

### 2.1 SQL 全文（19 行，其中 12 行注释）

```sql
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_username_nocase
  ON administrators(username COLLATE NOCASE);
```

- **幂等性**：`IF NOT EXISTS` + 迁移器按 `PRAGMA user_version` 只跑一次。两种情况都安全：
  - 正常情况下只执行一次；
  - 若索引已存在而 `user_version` 被回退到 4（人工误操作/恢复到旧快照），重跑是 no-op，然后版本推进到 5。
- **单语句、无 DML**：不 UPDATE、不 DELETE、不重建表、不回填 `username`，因此不存在「迁移改写用户数据」这一类不可逆风险。
- **与既有约束并存**：`002_feedback.sql` 里 `username TEXT NOT NULL UNIQUE` 是 BINARY 比较；005 再加一个 NOCASE 唯一索引。两个索引语义重叠但不冲突，恰好覆盖「完全相同」和「仅大小写不同」两种重复。
- **与既有范式一致**：`004_admin_console.sql:25` 已经有 `ON administrators(email COLLATE NOCASE)`，`email_policy_overrides.email` 也是 `TEXT PRIMARY KEY COLLATE NOCASE`。005 沿用同一写法，不是新发明。

### 2.2 执行顺序与失败语义

迁移器 `backend/src/database/index.js` 是**显式有序数组**（不是 `readdir`），005 排在最后，`LATEST_VERSION` 由数组末尾推导，所以 `004 → 005` 顺序天然固定，不存在「文件名排序意外」的空间。

```
getDb()
 └─ applyMigrations()
     ├─ current = PRAGMA user_version           // 现网应为 4
     ├─ if current > LATEST_VERSION → 拒绝启动   // 代码回退保护
     └─ for migration where version > current:
          ├─ migration.precheck(db)             // 只读，命中冲突即 throw
          ├─ read .sql
          └─ transaction( exec(sql) ; user_version = N )
```

- **precheck 先于任何写操作**：`GROUP BY lower(username) HAVING count(*) > 1`，命中时抛出带账号列表与 id 的错误，`user_version` 保持 4，**不做任何改名/合并/删除**。
- **DDL 在事务内**：SQLite 的 `CREATE INDEX` 是事务性的，索引创建失败会随事务回滚，`user_version` 不被推进，下次启动重试 —— 不会留下「版本是 5 但索引没建成」的中间态。
- **失败即拒绝启动**：`getDb()` 在 `listen()` 之前调用，所以数据不满足约束时是**进程起不来**，而不是运行时随机 500。这是有意的可用性取舍。

### 2.3 旧数据兼容性

| 场景 | 行为 |
|---|---|
| 现有用户名大小写五花八门（`Alex_123`） | 原样保留，不折叠、不改写（测试 2 断言 `["Alex","alex_2"]` 逐字不变） |
| 邮箱派生用户名（`foo@gmail.com`） | 已是小写，且含 `@` `.`，与新规则下的用户名不可能碰撞 |
| 存在 `Dup` / `dup` 两个账号 | 迁移**不执行**，启动失败并列出 `usernames [Dup \| dup] (ids 1, 2)`，`user_version` 仍为 4，索引不存在（测试 1 三项断言） |
| 数据库版本高于 5 | 启动失败（既有逻辑，未改动） |

### 2.4 折叠口径的一个细节

`COLLATE NOCASE` 与 SQLite 内置 `lower()` **都只折叠 ASCII**，两者口径一致，所以 precheck 不会漏报、也不会误报。副作用是：`Ä` 与 `ä` 在 005 下仍被视为不同用户名。由于新的字符规则只允许 `[A-Za-z0-9_]`，这条缝隙对**新账号**不可达；只对「005 之前插入的非 ASCII 用户名」存在，属可接受残留（见 §6 P4）。

### 2.5 未覆盖的测试场景

`CREATE UNIQUE INDEX IF NOT EXISTS` 在「索引已存在 + `user_version=4`」下的重跑分支没有专门测试。`driver-contract.test.js` 覆盖的是「正常打开两次 → 版本 5、第二次跳过」，路径不同。这是覆盖缺口，不是缺陷（语义由 SQLite 保证）。

## 3. 关联代码链路

### 3.1 依赖关系

```
005_username_unique.sql
        │ 注册 + precheck
        ▼
backend/src/database/index.js ──────────────► LATEST_VERSION = 5
        │                                      （/health、db:check、启动日志都读它）
        │ getDb()
        ▼
backend/src/repositories/admins.js
   ├─ findAdminByUsername()   WHERE username = ? COLLATE NOCASE   （新增）
   └─ insertAdminByEmail({ username })                             （新增可选参数）
        ▲
        │
backend/src/services/adminManagement.js
   ├─ addAdmin(): validateUsername() → 友好 400
   ├─ findAdminByUsername() 预检   → 友好 409 username_taken
   └─ catch SQLITE_CONSTRAINT → 409（username_taken / admin_exists）
        ▲
        │
backend/src/routes/adminConsole.js:218  addAdmin(req.body)   ← 未修改，参数透传
        │
        ▼
backend/src/utils/credentials.js   （新，用户名 + 密码字符规则）
```

关键点：`routes/adminConsole.js` 一行都没改，`addAdmin(req.body || {})` 把 `username` 原样透传，所以后端改动面被压在 4 个文件内。`publicAdmin()` 增加 `username` 字段后，`GET /api/admin/console/admins` 自动带出该字段（前端类型侧是可选字段，不取也不报错）。

### 3.2 数据库层是否真的挡住「大小写不同但实际相同」

是，而且是**双重**的：

- 应用层：`findAdminByUsername` 用 `COLLATE NOCASE` 预检 → 友好 409。
- 数据库层：`idx_admin_username_nocase` 唯一索引 → 绕过预检直接写也失败。

测试 12「the database rejects a case-variant duplicate that bypassed the service」直接调 `adminRepo.insertAdmin()`（不经过服务层校验），断言抛 `SQLITE_CONSTRAINT*`。这条是把「数据库是权威」这句话钉死的用例。

### 3.3 并发是否返回 409

测试 13 用 `Promise.all` 同时发两个 201/409 竞争请求（`Race_Name` vs `race_name`），断言：

```js
assert.deepEqual(statuses.sort(), [201, 409]);
assert.equal(rows.filter(r => r.username.toLowerCase() === "race_name").length, 1);
```

即「恰好一个成功、恰好一行落库」。需要说明的是：Node 单线程 + 同步驱动让这两个请求实际是串行的，409 更可能来自预检而不是索引冲突；索引只是「最后一个不可绕过的裁判」。真正的多进程并发在本机无法构造，所以这条测试证明的是**结果不变量**，不是锁竞争。

### 3.4 前后端规则一致性

| 维度 | 后端 `backend/src/utils/credentials.js` | 前端 `src/lib/credentials.ts` | 一致 |
|---|---|---|---|
| 用户名字符 | `/^[A-Za-z0-9_]+$/` | 同 | ✅ |
| 用户名长度 | `LIMITS.username` = 3–40 | `USERNAME_LIMITS` = 3–40 | ✅ |
| 密码字符 | `/^[\x20-\x7E]+$/` | 同 | ✅ |
| 密码长度 | `LIMITS.password` = 10–200 | `PASSWORD_LIMITS` = 10–200 | ✅ |
| 校验顺序 | 先字符、后长度 | 同 | ✅ |
| 空值文案 | `Username is required.` | 同 | ✅ |
| 冲突文案 | `USERNAME_TAKEN_MESSAGE` | 同 | ✅ |
| 是否 trim / 改大小写 | 否 | 否 | ✅ |
| 折叠键 | `usernameKey()` = `toLowerCase()` | 同 | ✅ |

结构性风险：两边是**两份手写副本**（没有共享包、没有代码生成），一致性靠各自的单元测试分别钉住，而不是靠「同一份源」。将来改规则要记得改两处 —— 这是已知的、可接受的重复（前端不能 import 后端 ESM 模块），但要写进 review 清单。

### 3.5 已发现的不一致（非阻塞）

- `src/api/admin.ts` 声明了错误码 `username_invalid`，后端从不返回该码（非法用户名走 `validation_failed` + `fields.username`）。属死分支，建议删除或后端补齐。
- `USERNAME_RULE_MESSAGE` 等文案在三处重复（后端常量、前端常量、`admin.ts` 的 `MESSAGES` 表），措辞目前一致，但没有机器校验。

## 4. 测试执行

本批次只跑「只读/临时库」测试，全部隔离在 `os.tmpdir()` 下，未触碰 `backend/data/dev.db`。

| 命令 | 结果 |
|---|---|
| `node --test test/credentials.test.js test/schema-username-unique.test.js` | **15 / 15 pass**（13 项用户名/密码/HTTP/并发 + 2 项迁移） |
| `npm test`（backend 全量） | **398 / 398 pass**，6 suites，0 fail |
| `npx vitest run src/lib/credentials.test.ts src/pages/admin/AdminAdmins.test.tsx src/api/admin.test.ts` | **16 / 16 pass**（3 files） |
| `npx vitest run`（前端全量） | **57 / 57 pass**（11 files） |
| `npx tsc -b --noEmit` | **exit 0**（无输出） |

### 4.1 数据库隔离证明

| 时点 | 大小 | sha256 前 16 位 | mtime |
|---|---|---|---|
| 测试前 | 212992 | `c718871d2305cc9a` | 09:23:22 |
| 测试后 | 212992 | `c718871d2305cc9a` | 09:23:22 |

逐字节未变。测试文件全部通过 `process.env.DB_PATH = <tmpdir>/…` 或子进程 `DB_PATH` 指向临时目录（`backend/test/*.test.js` 中 20 个文件显式设置），`t.after()` 负责 `rmSync` 清理。

### 4.2 刻意未执行的两项

| 未执行 | 原因 |
|---|---|
| `npm run build` | 会写 `dist/`（虽被 gitignore，仍属修改工作区）。本批次要求「不改变工作区状态」，且 005 不含前端构建配置改动，构建无新信息。 |
| `npm run db:check` | 会以**读写**方式打开 `backend/data/dev.db`（`getDb()` 内 `PRAGMA journal_mode=WAL` 等）。改用只读连接直接读取，已确认 `user_version=5`、`idx_admin_username_nocase` 存在。 |

### 4.3 本地库现状（只读读取）

```
user_version: 5
administrators: [(1, 'nexoranta', 'nexoranta@gmail.com')]
case-variant groups: []
indexes: sqlite_autoindex_administrators_1, idx_admin_email,
         idx_admin_role, idx_admin_username_nocase
```

即本地库已应用 005（上一批次实测密码登录时应用），且无大小写冲突。**生产库状态本批次未检查**（禁止访问生产），见 §6 P2。

## 5. 变更边界

工作区 72 项（修复后 73，新增本报告）按归属分为三组。

### A. 005 核心（后端 8 + 运维/文档 4，共 12 个文件，建议本次提交）

| 文件 | 状态 | 行数/改动 | 作用 |
|---|---|---|---|
| `backend/src/database/migrations/005_username_unique.sql` | 新 | 19 | 迁移本体 |
| `backend/src/database/index.js` | M | +40 | 注册 005 + 只读 precheck |
| `backend/src/repositories/admins.js` | M | +15/−2 | `findAdminByUsername`、`username` 参数 |
| `backend/src/services/adminManagement.js` | M | +83/−12 | 校验、预检、409 映射 |
| `backend/src/utils/credentials.js` | 新 | 108 | 用户名字符/长度规则（**同时含密码规则**，见 P3） |
| `backend/test/schema-username-unique.test.js` | 新 | 134 | 迁移冲突/成功两路径 |
| `backend/test/credentials.test.js` | 新 | 220 | 校验器 + HTTP + 数据库权威 + 并发 |
| `backend/test/driver-contract.test.js` | M | +3/−3 | 断言 `version: 5` |
| `deploy/backup.py` | M | +59/−11 | 版本区间 + 快照与源库等值（§11.1） |
| `deploy/restore.sh` | M | +28/−9 | 版本区间 + 可读拒绝信息 |
| `deploy/smoke-test.sh` | M | +20/−3 | 版本下限 + 数字解析 |
| `docs/DEPLOYMENT_P4.md` | M | +7 处版本口径 | 001→005 / 区间 / v5 |

规模：4 个已有文件 `+132 / −12`，4 个新文件共 481 行。

### B. 005 相邻（前端，6 个文件，本次建议**不**提交）

| 文件 | 状态 | 混合了什么 |
|---|---|---|
| `src/lib/credentials.ts` | 新 | 用户名 + 密码规则 |
| `src/lib/credentials.test.ts` | 新 | 同上 |
| `src/pages/admin/AdminAdmins.tsx` | M | **username 输入框 + 全页英文化**（同一文件内交织） |
| `src/pages/admin/AdminAdmins.test.tsx` | 新 | username 交互 |
| `src/api/admin.ts` | M | **username 类型 + 全量 i18n + 404 守卫 + 密码登录函数**（四种关注点同一文件） |
| `src/api/admin.test.ts` | M | 404 守卫用例 + 文案断言 |

为什么建议整体后置：`AdminAdmins.tsx` 调用 `adminAddAdmin({ username })`，而该参数类型只在 `src/api/admin.ts` 里新增；`admin.ts` 又同时装着 i18n、404 守卫和 `adminPasswordLogin`。**拆开任何一个都会让 `tsc` 或测试红**，而按 hunk 拆（`git add -p`）会改变索引状态，本批次禁止。

### C. 与 005 无关（其余 58 项）

- 密码登录后端：`backend/src/utils/password.js`、`services/adminAuth.js`、`routes/adminAuth.js`、`scripts/set-admin-password.js`、`backend/package.json`、`test/password-hash.test.js`、`test/admin-password-login.test.js`、`test/admin-password-throttle.test.js`
- 密码登录前端：`pages/admin/AdminLogin.tsx`、`AdminLogin.test.tsx`
- 全站英文化：`src/api/{auth,feedback}.ts` 及其测试、`src/lib/ticketFormat.ts`、`src/pages/{Home,Contact,Support,Ticket}.tsx` 及测试、`src/pages/admin/{Dashboard,Tickets,Users,Mail,Audit}.tsx`、`src/components/**`、`src/hooks/useEmailVerification.ts`、`backend/src/utils/validation.js`、`backend/test/email-verification.test.js`、`README.md`（`docs/DEPLOYMENT_P4.md` 原属此类，因含版本口径，已移入 A 组）
- 历史报告 19 份（`docs/NEXORA_*`）

**没有发现 Phase 1（注册用户账号体系）的实验性代码。** 检索 `users` / `user_sessions` / `user_email_codes` / `006_` 均无新增实现；`docs/NEXORA_REGISTERED_USER_PHASE0_AUDIT.md` 是纯文档，不含可执行代码。迁移编号到 005 为止，006 未占用。

## 6. 问题与风险

### P0 — 阻塞（本轮已修复 ✅）

**部署/运维修剪脚本曾把 schema 版本钉死在 4。** 修复前后的对照与实测证据见 §11，此处保留初审描述以备追溯：

| 文件 | 初审位置 | 初审内容 | 005 之后的表现 |
|---|---|---|---|
| `deploy/backup.py` | 26 / 44-47 | `EXPECTED_USER_VERSION = 4`；不等即 `RuntimeError` | 每日备份首次运行即失败，**数据保护静默中断**（timer 只记日志） |
| `deploy/restore.sh` | 48 | `assert version == 4` | 恢复演练 / 真实恢复在校验阶段 `fail`，无法继续 |
| `deploy/smoke-test.sh` | 59 | `grep -q '"schemaVersion":4'` | 部署后冒烟测试失败，`schemaVersion != 4` |

**为什么最终没有采用「三处都改成 `>= 5`」**：初审曾推荐这个最小改法，动手时逐脚本核对语义发现它在两处是错的——

- `backup.py` 的 `validate()` 同时服务于「刚拍的新快照」和「待删除的旧备份」。后者完全可能是 v4 文件（005 之前拍的），一旦改成 `>= 5` 就会校验失败，而 `prune()` 把校验失败当作致命错误 `sys.exit(1)` → **每日备份从此每天都失败**，直到有人手工删掉 v4 文件。等于用一个新故障换掉旧故障。
- `restore.sh` 的下限设成 5 会**拒绝恢复 v4 备份**，而 v4 备份恰恰是「005 出事要回滚」时唯一可用的东西；且第 4 步 `db:check` 本来就会把 v4 副本迁移到 v5，脚本内部逻辑会自相矛盾。

因此改为按语义分档（区间 / 下限），详见 §11.1。

### P1 — 文档口径不一致（本轮已修复 ✅）

| 位置 | 初审记录 | 实际处理 |
|---|---|---|
| `docs/DEPLOYMENT_P4.md:71` | 「迁移 001→002→003→004」 | → `001→…→005（当前 schema v5）` |
| `docs/DEPLOYMENT_P4.md:318-320` | `assert … user_version == 4` | → 区间断言 + 说明期望值来自源库 |
| `docs/DEPLOYMENT_P4.md:332` | 「`user_version=4` 校验」 | → `4 ≤ user_version ≤ 5` |
| `docs/DEPLOYMENT_P4.md:335` | `schemaVersion=4` | → `schemaVersion ≥ 5` |
| `docs/DEPLOYMENT_P4.md:412,413,414` | `schema=v4` / `user_version=4` / `schemaVersion=4` | → 均改为 v5（初审漏记，一致性检查时发现） |
| `docs/DEPLOYMENT_INSTABOX_PHASE1.md:162,179,202,303,314` | 「迁移 001→004」 | **有意不改**：该文档是 Phase 1 的历史交付记录（描述当时的库版本），改写会篡改历史；当前状态以 `DEPLOYMENT_P4.md` 为准 |

即实际改动 7 处（审计时误记为 4 处），全部位于 `DEPLOYMENT_P4.md`。

### P2 — 生产数据未预检（未确认事项）

005 在生产库执行的前提是「不存在仅大小写不同的用户名」。生产 `administrators` 里的记录数本批次**没有读取**（禁止访问生产）。如果存在冲突，后果是**服务拒绝启动**，而不是数据损坏 —— 但生产会直接不可用，靠 `restart` 解决不了。

结论：**上线前必须做一次生产库只读预检**（`SELECT lower(username), count(*) … HAVING count(*) > 1`）。这一项需要单独授权，不能靠本批次替代。

### P3 — `credentials.js` 里混着密码规则

`backend/src/utils/credentials.js` 的 `validatePassword` / `isValidPassword` 在 `backend/src/` 中**没有任何调用点**（只有测试引用）。它是「用户名/密码字符规范」这条产品决策的产物，被 005 顺带带进来。

- 影响：reviewer 会问「005 为什么要密码校验」；且它让这次提交的语义不再是纯粹的「用户名唯一」。
- 建议：接受现状（一个模块一个关注点=「凭证字符规则」，拆开反而制造两个半模块），但在 commit message 里明说包含字符规则；或者把密码部分挪到密码登录那个提交。

### P4 — NOCASE 只折叠 ASCII

见 §2.4。对 005 之后新建的账号不可达（规则限制 ASCII），仅对历史非 ASCII 用户名存在理论缝隙。记录在案，不建议为此改迁移（SQLite 无 ICU 时的既定行为）。

### P5 — 应用层校验不是唯一防线

`repositories/admins.js` 的 `insertAdmin()`（legacy，无 email）不做字符校验，仅受数据库唯一索引约束。任何未来脚本直接调用它仍可写入超长或带 `@` 的用户名。005 的目标是「唯一」而不是「格式」，格式约束只承诺在服务层 —— 这是设计边界，不是缺陷，但要在文档里写明。

## 7. 建议提交集合

### 纳入（12 个文件，一条 commit）

```
backend/src/database/migrations/005_username_unique.sql   (新)
backend/src/database/index.js
backend/src/repositories/admins.js
backend/src/services/adminManagement.js
backend/src/utils/credentials.js                          (新)
backend/test/schema-username-unique.test.js               (新)
backend/test/credentials.test.js                          (新)
backend/test/driver-contract.test.js
deploy/backup.py                                          (版本区间 + 快照/源库等值)
deploy/restore.sh                                         (版本区间 + 可读错误)
deploy/smoke-test.sh                                      (版本下限 + 数字解析)
docs/DEPLOYMENT_P4.md                                     (版本口径)
```

**为什么运维脚本必须并进同一条 commit**：005 把 `user_version` 从 4 推到 5，而这三个脚本读的正是这个值。拆成两条 commit 会留下一个「代码已是 v5、脚本仍只认 v4」的中间态——那个中间态一旦被部署或被打包，就是初审 BLOCKED 的场景。放进同一条 commit，任何单个提交点都是自洽的。

**顺序**：先 `git add` 全部 12 个文件，再一次性 commit；不要先提交后端再补脚本。

建议 commit message：

```
feat(db): enforce case-insensitive unique usernames (migration 005)

- add idx_admin_username_nocase on administrators(username COLLATE NOCASE)
- refuse to boot on pre-existing case-only duplicates (read-only precheck,
  no rows renamed or merged)
- validate username characters (A-Za-z0-9_, 3-40) in the admin service and
  map SQLITE_CONSTRAINT to 409 username_taken
- bump schema version to 5 in the driver contract test
- make backup/restore/smoke accept schema 4-5 (range) and require >= 5 at
  deploy time, so migration 005 does not break data protection or drills
```

### 不纳入

| 文件/组 | 原因 |
|---|---|
| `src/lib/credentials.ts`、`src/lib/credentials.test.ts`、`src/pages/admin/AdminAdmins.tsx`、`AdminAdmins.test.tsx`、`src/api/admin.ts`、`src/api/admin.test.ts` | 与 i18n / 404 守卫 / 密码登录交织，无法干净拆分（§5.B） |
| `backend/src/utils/password.js`、`services/adminAuth.js`、`routes/adminAuth.js`、`scripts/set-admin-password.js`、`backend/package.json`、3 个密码测试 | 密码登录，独立变更集 |
| `src/pages/admin/AdminLogin.tsx`、`AdminLogin.test.tsx` | 密码登录前端 |
| 其余英文化文件 + `validation.js` + `email-verification.test.js` | 全站英文化 |
| `README.md` | 文档提交（`DEPLOYMENT_P4.md` 已移入 A 组，因其含版本口径） |
| 19 份历史 batch 报告、`docs/NEXORA_*_AUDIT.md` | 文档/历史归档，单独决定是否进 master |
| `backend/data/**`、`.env.local`、`dist/` | 已被 `.gitignore` 覆盖，不得提交 |

**不擅自丢弃任何改动**：以上「不纳入」仅指不放进这条 commit，全部保留在工作区。

## 8. 是否满足独立提交条件

**是 —— READY。**

判据逐条对照（P0 修复后）：

| 条件 | 结论 |
|---|---|
| 迁移 SQL 完整、幂等、可回滚 | ✅ |
| 数据库层真正阻止大小写重复 | ✅（索引 + 测试 12） |
| 并发冲突返回 409 | ✅（测试 13，结果为不变量） |
| 前后端规则一致 | ✅（§3.4 九项对照；前端部分暂不提交） |
| 测试、类型检查通过 | ✅（398/398、57/57、tsc 0；修复后 005 两文件仍 15/15） |
| 不破坏既有取件/访客流程 | ✅（无表结构删除、无字段重命名、`access_token_hash` 未动） |
| 不含 Phase 1 代码 | ✅ |
| 不破坏仓库内既有运维脚本 | ✅（本轮修复，§11 实测 v3/v4/v5/v6） |

生产数据预检（P2）仍是**上线前置**，不影响提交审批；它需要单独授权读取生产库。

## 9. 解除阻塞的动作清单（已执行）

| # | 动作 | 状态 |
|---|---|---|
| 1 | `deploy/backup.py`：`EXPECTED_USER_VERSION` → `MIN_RESTORABLE_USER_VERSION=4` + `SUPPORTED_USER_VERSION=5`，`validate()` 改区间，新快照额外与源库等值 | ✅ |
| 2 | `deploy/restore.sh`：`assert version == 4` → 区间判断 + 可读退出信息 + 读库异常捕获 | ✅ |
| 3 | `deploy/smoke-test.sh`：`grep '"schemaVersion":4'` → `json_number()` 解析 + `-ge 5` 数字比较 | ✅ |
| 4 | `docs/DEPLOYMENT_P4.md`：7 处版本口径（001→005、区间、v5） | ✅ |
| 5 | 生产库只读预检 | ⏳ 待单独授权（不得在本批次执行） |

## 10. 未验证事项（本批次受限）

| 事项 | 原因 |
|---|---|
| 生产库 `user_version` 与用户名冲突情况 | 禁止访问生产 |
| `deploy/backup.py` / timer 是否已在 VPS 启用 | 同上；仓库内注释写「草案，未启用」 |
| 远端 `origin/master` 是否仍为 `bf2a2a3` | 按要求未 `fetch` |
| 多进程/多机并发写入下的 409 行为 | 本机无法构造；仅验证了结果不变量 |
| 前端构建产物 | 未跑 build（会写 `dist/`），005 不涉及前端构建配置 |
| 索引已存在但 `user_version=4` 的重跑分支 | 无测试覆盖，语义由 `IF NOT EXISTS` 保证 |
| `restore.sh` / `smoke-test.sh` 全链路端到端 | 需要 `systemctl`、部署中的 API 与真实备份机；本轮只测其版本判定片段与第 1 步（§11.2/§11.3） |

## 11. 修复记录与验证（2026-12-14 11:06–11:20）

### 11.1 改动内容

**`deploy/backup.py`**（+59/−11）

```python
MIN_RESTORABLE_USER_VERSION = 4   # 最旧可还原 schema（005 之前）
SUPPORTED_USER_VERSION = 5        # 本构建 ship 的 schema（迁移 005）
```

- `validate(path, *, expected_version=None) -> int` 改为区间判断：`integrity=ok` 且 `4 ≤ version ≤ 5`；传入 `expected_version` 时再要求等值。返回实际版本，日志打印实测值而非假设值。
- `main()` 先读**源库**版本，再用 `expected_version=源库版本` 校验快照 → 「快照必须与源一致」不再依赖常量，006 之后也不会漂移。
- `prune()` 不变，但 `validate()` 的区间语义让它**仍能删除 v4 旧备份**（这正是「统一改 `>= 5`」会踩坏的路径）。

**`deploy/restore.sh`**（+28/−9）

- 顶部新增两个可被环境覆盖的常量：`MIN_RESTORABLE_USER_VERSION=4`、`SUPPORTED_USER_VERSION=5`。
- 第 3 步 heredoc 改为接收区间参数，逐项给出可读退出信息：

```
user_version=3 is older than the oldest restorable schema (4); refusing to restore
user_version=6 is newer than this build supports (5); refusing to restore
cannot read backup (file is not a database); refusing to restore
```

- 顺带把 `assert` 换成 `raise SystemExit`：原写法在损坏文件上抛裸 traceback，运维看不出是「文件坏了」还是「脚本坏了」。失败仍以非零退出，`fail "backup validation failed"` 的语义不变。

**`deploy/smoke-test.sh`**（+20/−3）

- 新增 `MIN_SCHEMA_VERSION=5`（下限，可环境覆盖）。
- 新增 `json_number()`：`json_field()` 只返回字符串，而 `schemaVersion` 是数字，直接复用会永远拿到空串。
- 第 1 步由 `grep '"schemaVersion":4'`（字符串匹配）改为解析后 `-ge` 数字比较，并区分三种失败：缺失/非数字、低于下限、其它。

**`docs/DEPLOYMENT_P4.md`**（7 处版本口径）：迁移链 `001→…→005`、备份片段区间断言、恢复第 3 步区间、恢复第 6 步 `schemaVersion ≥ 5`、验收表第 2/3/4 项 v5。

### 11.2 版本判定矩阵（实测）

测试库：临时目录内手工构造 `v3/v4/v5/v6`（各含 `administrators` 表与对应 `user_version`）与两个损坏样本（`corrupt.db` 落在空闲页、`corrupt2.db` 破坏文件头）。**未触碰 `backend/data/dev.db`**。

| 样本 | `backup.py` 快照 | `backup.py` 修剪 | `restore.sh` 校验 | `smoke-test.sh` 第 1 步 |
|---|---|---|---|---|
| v3 | ❌ `older than the oldest restorable schema (4)`，exit 1 | 拒绝删除，exit 1 | ❌ `older than … (4)`，exit 1 | —（服务端不可能返回 3） |
| v4 | ✅ exit 0，日志 `user_version=4` | ✅ 可删除，exit 0 | ✅ `4 <= 4 <= 5`，exit 0 | ❌ `schemaVersion=4 < 5 (stale build?)` |
| v5 | ✅ exit 0，日志 `user_version=5` | ✅ 可删除，exit 0 | ✅ `4 <= 5 <= 5`，exit 0 | ✅ `v5 (>= v5)` |
| v6 | ❌ `newer than this build supports (5)`，exit 1 | 拒绝删除，文件保留，exit 1 | ❌ `newer than this build supports (5)`，exit 1 | ✅ `v6 (>= v5)`（向后兼容，不误报新版本） |
| 损坏（页内） | ✅ 快照完好（损坏在空闲页，`backup()` 读出干净副本） | — | ✅ 通过（`integrity=ok`，判定正确） | — |
| 损坏（文件头） | ❌ `file is not a database`，exit 1 | 拒绝删除，exit 1 | ❌ `cannot read backup (file is not a database)`，exit 1 | — |

**关键负面用例**：`v6` 在备份、修剪、恢复三处**全部被拒绝**，没有被误判为兼容；`v4` 在备份/恢复两处**全部被接受**，没有被误判为不兼容。这正好覆盖「不能机械替换数字」的两侧。

### 11.3 具体执行记录

```
$ python deploy/backup.py            # DB_PATH=<tmp>/v4.db BACKUP_DIR=<tmp>/bk-v4
[nexora-backup] OK file=data-20261214T030942Z.db bytes=16384 integrity=ok user_version=4
exit=0

$ python deploy/backup.py            # DB_PATH=<tmp>/v6.db
[nexora-backup] ERROR: backup failed: user_version=6 is newer than this build supports (5); refusing to treat it as compatible
exit=1
```

修剪（12 份备份，每份间隔 3 天）：

| 场景 | 结果 |
|---|---|
| 全 v5 | 12 → 8（7 日备 + 1 个额外周备），exit 0 |
| 最旧 5 份为 v4 | 12 → 8，exit 0 —— **v4 旧备份正常删除**（旧 `>=5` 方案会在此 exit 1） |
| 最旧 1 份为 v6 | 12 → 9，exit 1，**v6 文件保留未删** |
| 最新 1 份为 v6 | 12 → 8，exit 0（v6 在保留窗口内，不参与删除） |

`restore.sh` 第 3 步：把 heredoc 从脚本里原样抽出（`awk` 取 `<<'PY'` 到 `PY` 之间，20 行）后执行，避免「测的是我重写的副本」：

```
$ python restore-check.py <tmp>/v4.db 4 5
[nexora-restore] backup integrity=ok user_version=4
[nexora-restore] schema version accepted (4 <= 4 <= 5)        exit=0
$ python restore-check.py <tmp>/v6.db 4 5
[nexora-restore] user_version=6 is newer than this build supports (5); refusing to restore   exit=1
```

`smoke-test.sh` 第 1 步：起一个本地桩服务返回真实格式的 `/health`（紧凑 JSON，与 `JSON.stringify` 一致），逐个切换 `schemaVersion`，跑**真实脚本**：

```
=== schemaVersion=4 ===   FAIL  health: schemaVersion=4 < 5 (stale build?)
=== schemaVersion=5 ===   PASS  GET /health -> 200, db=up, schema=ok, v5 (>= v5)
=== schemaVersion=6 ===   PASS  GET /health -> 200, db=up, schema=ok, v6 (>= v5)
```

（v5/v6 两例随后在第 2 步失败，是桩服务没有其它端点，与版本判断无关。）

`json_number()` 单独验证（同样从脚本抽取，非副本）：

| 输入 | 输出 | 判定 |
|---|---|---|
| `{"schemaVersion":5}` | `5` | 通过 |
| `{"schemaVersion":6}` | `6` | 通过 |
| `{"schemaVersion":"5"}` | 空 | 失败（字符串不当数字用） |
| `{"schema":"ok"}` | 空 | 失败（字段缺失） |
| `not json` | 空 | 失败（不抛异常、不回显响应体） |

### 11.4 回归与副作用

| 检查 | 结果 |
|---|---|
| `python -c "ast.parse(...)"` / `py_compile` | `backup.py` 通过（`__pycache__` 已删除） |
| `bash -n deploy/restore.sh` | 通过 |
| `bash -n deploy/smoke-test.sh` | 通过 |
| `node --test test/credentials.test.js test/schema-username-unique.test.js` | **15 / 15 pass**（005 无回归） |
| `backend/data/dev.db` | 212992 B / `sha256 c718871d2305cc9a…` / mtime 09:23:22 —— 修复前后**逐字节相同** |
| 工作区 | 仅 4 个文件 `M`（3 脚本 + 1 文档），无新增未跟踪文件，`staged = 0` |
| 未执行 | 无 `commit`/`push`/`merge`/部署/备份/恢复/生产访问，未运行迁移 |

### 11.5 仍需注意

- 三个脚本的**全链路**（`systemctl` 停服、`npm run db:check`、真实 HTTP 探活）没有端到端跑过，本轮只验证了版本判定这一层——这是本轮授权的边界（禁止部署/备份/恢复）。
- `MIN_RESTORABLE_USER_VERSION=4` 意味着 **v4 备份可以恢复**，恢复时由启动迁移补 005；若该 v4 库恰有大小写重复用户名，005 的 precheck 会让服务拒绝启动。这属于既有保护逻辑，不是本轮引入的行为。
- `MIN_SCHEMA_VERSION=5` 是部署下限；将来 006 上线时**无需再改 smoke-test**，但仍建议届时复核一次。

---

审计与修复结束。本轮修改 4 个文件（3 个部署脚本 + 1 个部署文档），未修改 005 SQL、未改后端核心实现与前端暂缓文件、未建 006、未动任何数据库、未提交。等待进一步授权。
