# NEXORA — G1 R1 时序侧信道修复报告

- 时间：2026-12-15 20:29–20:40（UTC+8）
- 基线：分支 `feature/ux-completion`，HEAD `ba1da1e28cbfa408c43afac34cb5ca19b9d9c2cf`
- 依据：`docs/NEXORA_ADMIN_PASSWORD_BACKEND_AUDIT.md` §6 R1
- 边界：仅修改管理员密码登录后端实现与对应后端测试；未暂存、未提交、未推送、未部署、未迁移、未访问生产。

## 1. 阶段 A 只读核对结果

| 项目 | 核对结果 |
|---|---|
| 分支 / HEAD / 暂存区 | `feature/ux-completion` / `ba1da1e…` / staged 为空；工作区仍为 G1–G7 混合未提交状态 |
| `backend/src/services/adminAuth.js` | 上一轮中断前两项实现改动**已落盘**：第 23 行导入 `hasUsablePasswordHash`；`loginWithPassword()` 已改为条件选择哈希，但尚未抽出可测试的哈希选择函数 |
| `backend/test/admin-password-login.test.js` | 上一轮中断前两项测试**已落盘**（302 行）：四类失败响应一致性、占位哈希 scrypt 调用计数；缺 NULL/畸形、无 Session 断言 |
| R1 结论 | 占位 `random$...` 因真值判断跳过 scrypt，未设密码账号响应约 5.5 ms，明显低于错误密码约 79 ms / 未知地址约 170 ms |
| `backend/data/dev.db` | size `212992`，mtime `2026-12-14 09:23:22 +0800`，SHA-256 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3` |

结论：阶段 B 只需补足可测试性，不需要重写核心认证逻辑。

## 2. 实际修改文件

1. `backend/src/services/adminAuth.js`
   - 新增导出 `verificationHashFor(admin)`：仅当 `admin` 存在且 `hasUsablePasswordHash(admin.password_hash)` 为真时返回真实存储哈希；否则返回进程级 `decoyHash()`。
   - `loginWithPassword()` 改为 `const stored = await verificationHashFor(admin);`，随后无条件执行一次 `verifyPassword(password, stored)`。
   - 修正注释，说明旧 `||` 短路会泄露账号状态。
2. `backend/test/admin-password-login.test.js`（新增 5 个测试，文件由 302 行增至 363 行）
   - `every credential failure category is externally identical`
   - `a placeholder hash still spends one scrypt verification`
   - `NULL and malformed stored hashes fall back to the decoy hash`
   - `a malformed stored hash still spends one scrypt verification on the route`
   - `a failed password login creates no session row and no cookie`

未修改前端、G2/G7/G3 文件、数据库迁移或部署配置。

## 3. 修复前后逻辑

**修复前**
```js
const stored = admin?.password_hash || (await decoyHash());
const verified = await verifyPassword(password, stored);
```
`random$...` 占位字符串为真值，直接传给 `verifyPassword()`；后者因 `parseStored()` 返回 null 立即失败，完全没有 `crypto.scrypt` 调用，形成可测的时序差异。

**修复后**
```js
export async function verificationHashFor(admin) {
  return admin && hasUsablePasswordHash(admin.password_hash)
    ? admin.password_hash
    : await decoyHash();
}
// loginWithPassword:
const stored = await verificationHashFor(admin);
const verified = await verifyPassword(password, stored);
```
- 有效 scrypt 哈希 → 真实 `verifyPassword()`。
- 未知邮箱 → decoy。
- 占位 `random$...`、NULL、undefined、畸形值 → decoy。
- 所有失败分支都执行一次 scrypt 派生；**没有固定 sleep**，成本来自同一套密码学计算。
- 成功登录、验证码登录、Session 创建/验证/注销、CSRF、限流、错误码与响应体均未改变。

> `password_hash` 在现有 schema 中为 `NOT NULL`，NULL 无法直接写库；NULL 分支通过 `verificationHashFor({ password_hash: null })` 直接验证，畸形值同时做路由级 spy 验证。

## 4. 回归测试覆盖

| 覆盖点 | 方式 | 结果 |
|---|---|---|
| 占位哈希执行 decoy scrypt | 动态替换 `crypto.scrypt` 计数，预热 decoy 后断言占位账号失败恰好调用 1 次 | 通过 |
| 畸形哈希执行 decoy scrypt | 插入 `not-a-scrypt-hash` 账号，预热后 spy 计数 1 次，并断言库中值未被改写 | 通过 |
| NULL / undefined / 占位 / 畸形统一回退 | 直接断言 `verificationHashFor()` 返回值与 decoy 完全一致，且 decoy 本身是可用 scrypt 哈希；真实哈希保持原值 | 通过 |
| 四类失败外部响应一致 | unknown / disabled / nopassword / wrong-password 的 status、error、message、有无 Set-Cookie 逐字段 deepEqual | 通过 |
| 失败不创建 Session | 失败前后 `admin_sessions` 行数相同，且无 cookie | 通过 |
| 有效密码仍可登录 | 既有 `a correct password starts a session and returns a CSRF token` 与 CLI 新增账号用例 | 通过 |

## 5. 测试结果

| 项目 | 命令 | 结果 |
|---|---|---|
| G1 定向测试 | `cd backend && node --test test/password-hash.test.js test/admin-password-login.test.js test/admin-password-throttle.test.js test/admin-auth.test.js` | **44 / 44 通过**（原 39 项 + 新增 5 项） |
| 完整后端测试 | `cd backend && node --test test/*.test.js` | **403 / 403 通过**（原 398 + 5），6 suites，0 fail |
| TypeScript | `npx tsc -b --noEmit` | 0 错误 |
| 邮件 | 密码路由测试断言 `sent.length === 0` | 通过 |

测试全部使用 `fs.mkdtempSync(os.tmpdir())` 创建的独立临时 SQLite 文件；迁移仅为 HEAD 已有的 001–005，未对 `dev.db` 执行任何操作。

## 6. 多轮耗时统计

- 环境：独立临时数据库；预热 3 轮后交错采样 15 轮/场景；统计对象为完整 HTTP 往返（含请求解析、DB 查询、scrypt、响应序列化）。
- 限流调高以避免干扰；每次响应均确认 `401 invalid_credentials`。

| 场景 | n | min | p25 | 中位数 | p75 | max（ms） |
|---|---:|---:|---:|---:|---:|---:|
| 未知邮箱 | 15 | 78.2 | 80.4 | 83.0 | 85.6 | 109.9 |
| 占位哈希 | 15 | 75.5 | 81.6 | 84.1 | 86.3 | 92.5 |
| 畸形哈希 | 15 | 75.0 | 79.0 | 81.8 | 87.3 | 91.9 |
| 禁用账号 | 15 | 71.7 | 80.0 | 84.6 | 87.0 | 96.1 |
| 错误密码 | 15 | 72.0 | 80.2 | 81.9 | 87.9 | 96.8 |

中位数区间 **81.8–84.6 ms**（跨度 2.8 ms），各分布重叠；修复前占位哈希约 5.5 ms 的离群路径已消失。

**局限**：这是本地回环、进程已预热、单并发、15 样本的统计，不等同于生产网络下的严格不可区分性证明；首次失败请求会额外生成进程级 decoy 哈希（一次性启动成本），本次统计已通过预热排除。判断依据以 spy 对 scrypt 调用路径的确定性验证为主，耗时数字仅作辅助。

## 7. 数据库指纹

| 时点 | size | mtime | SHA-256 |
|---|---:|---|---|
| 阶段 A 核对 | 212992 | 2026-12-14 09:23:22 +0800 | `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3` |
| 全部验证完成后 | 212992 | 2026-12-14 09:23:22 +0800 | `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3` |

未变化。

## 8. 剩余风险

- 进程启动后首次密码失败会生成 decoy 哈希（多一次 scrypt），可能造成一次性的冷启动时序差异；若需要彻底抹平，可在服务初始化时预生成 decoy。
- decoy 使用当前默认参数 N=16384；若将来某些存储哈希采用更高参数（参数随哈希存储，支持升级），真实哈希路径与 decoy 路径的成本仍可能不同，届时应让 decoy 跟随最高受支持参数。
- 审计报告中 R2–R6（弱因子/无 MFA、文档 shell 历史措辞、CLI 审计 email 未掩码、前端共享文件混合、Safari 第三方 cookie）未在本轮处理。
- `verificationHashFor()` 是为可测试性导出的内部函数，不属于 HTTP 登录协议；未来重构时应保留其“不可用哈希统一 decoy”的语义。

检查结束。未暂存、未提交、未推送、未合并、未部署、未执行迁移、未访问生产环境。等待下一步授权。
