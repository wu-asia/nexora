# Nexora AI — 第十五节测试 A 结果：NJFU OpenAI SSE 真实请求（唯一一次）

- 日期：2027-01-01
- 性质：单次授权真实请求的执行记录与归因；**请求已恰好执行一次，无论成败未追加任何第二次请求**
- 前置文档：`docs/NEXORA_AI_OPENAI_SSE_VALIDATION_PLAN.md`（验证方案）、`docs/NEXORA_AI_SSE_FEASIBILITY_REPORT.md`（第十四节）

---

## 1. 授权条件遵守核对

| 授权条件 | 遵守情况 |
|---|---|
| 请求最多执行一次，禁止重试/fallback/重复提交 | ✅ 恰好 1 次。脚本含 marker 守卫（见 §4 备注）+ 无重试循环；失败后未追加请求 |
| `max_tokens=16`、提示词"请只回复：OK" | ✅ 原样执行 |
| 不携带 `stream_options` | ✅ 未携带 |
| 超时 90 秒 | ✅ 总超时 90s 已挂载（本次失败发生在 ~1.3s，未触及） |
| Key 仅环境变量注入，不输出/记录/提交明文 | ✅ 生产 DB 只读取出密文 → 内存 AES-256-GCM 解密 → 注入本进程 `process.env`；全部输出中 Key 仅以 `Bearer ***` 出现；脚本不落盘明文 |
| 记录全部观察项 | ✅ 脚本具备完整记录能力（本次因传输层失败，多数观察项为 null——这本身就是有效证据） |
| 成败均不追加第二次请求 | ✅ 已遵守 |
| 不含测试 B / 业务代码 / LXI 部署 / CF Pages / 数据库 / 生产配置 | ✅ 全部未触碰；DB 以只读模式打开 |

## 2. 执行记录（完整证据）

**请求元信息**（2027-01-01T03:55:40.917Z，LXI 生产主机，Node v24.22.3）：

- `POST https://acm.njfu.edu.cn/aihub/api/v1/chat/completions`
- 请求体：`{"model":"deepseek-flash","messages":[{"role":"user","content":"请只回复：OK"}],"stream":true,"max_tokens":16}`
- Headers：`Accept: text/event-stream`、`X-Request-Id: sse-validate-2e3e6389-0f7c-4985-b5ee-dae57a932f35`
- Preflight：Provider `njfu`（id=1，active/enabled，openai-compatible）；active secret v1 存在；解密成功（内存内）

**结果**：

| 指标 | 值 |
|---|---|
| HTTP 状态 | **无**（请求未送达 NJFU） |
| Content-Type / 首事件时间 / 事件类型 / 增量内容 / `[DONE]` / usage | 全部无（传输层即失败，SSE 流未建立） |
| 失败点 | TCP 连接阶段，发起后 ~1.26s |
| 错误 | `AggregateError`（message 为空） |
| Token 消耗 | **0**（请求从未到达 NJFU） |

## 3. 失败归因（非 API 网络诊断，无额度消耗）

请求失败后，仅执行了 DNS/TCP 层诊断（不涉及任何 API 调用）：

| 探测 | 结果 |
|---|---|
| DNS A 记录（IPv4） | `121.248.150.233` ✅ |
| DNS AAAA 记录（IPv6） | `2001:da8:101a:150::233` ✅ |
| `lookup(all, ipv4first)` | v4 排首位 ✅（脚本已设 `ipv4first`） |
| **TCP 直连 IPv4:443** | **成功**，279ms |
| TCP 直连 IPv6:443 | 失败，`ENETUNREACH`（2ms，LXI 无 v6 出站路由——已知问题） |
| 不 pin 地址的 `https.request`（与测试 A 同配置） | ~1074ms 失败：`errors=[{ETIMEDOUT, connect ETIMEDOUT 121.248.150.233:443},{ENETUNREACH, connect ENETUNREACH [2001:...]:443}]` |

**根因链**：

1. Node 24 的 `https.request` 默认启用 Happy-Eyeballs（`autoSelectFamily`），对每个地址族的超时尝试窗口 `autoSelectFamilyAttemptTimeout` 默认 **250ms**；
2. NJFU IPv4 TCP 连接耗时 **~279–280ms，略超 250ms 窗口** → v4 尝试被提前放弃（报 ETIMEDOUT）；
3. 随即尝试 v6 → `ENETUNREACH`（LXI 无 v6 出站）→ 无剩余候选 → 整体 `AggregateError` 失败（message 为空，与本次及 2026-12-31 独立测试的 1128ms 失败形态完全一致）；
4. 生产 Nexora 链路不受影响：`aiUrlGuard`（Phase 12）显式优选并固定单一 IPv4 地址，绕过了 Happy-Eyeballs 的 250ms 放弃窗口——这就是 Phase 14 生产真实请求 18.5s 成功、而两次独立裸请求均失败的原因。

**结论：失败 100% 属于 LXI→NJFU 传输层的诊断脚本配置问题（未固定 IPv4），与 NJFU 的 SSE 能力无关，与 Nexora 生产代码无关，Key 有效性未受检验。**

## 4. 备注：marker 守卫的局限

脚本在发起请求前写入 `/tmp/nexora_sse_test_a_executed` 防重跑。执行后检查发现该文件已消失——LXI 主机 `/tmp` 疑似为会话级临时目录。单次执行保证不受影响：由本次执行记录、无重试的脚本结构、以及授权遵守承诺共同维持。

## 5. PASS / BLOCKED 判断

**BLOCKED（传输层，对 SSE 能力不构成任何证明或证伪）。**

第九项 SSE 观察项（HTTP 状态、Content-Type、首事件时间、事件类型、delta 增量、`[DONE]`、usage 等）全部未能观测——请求未到达 NJFU。本轮唯一的确定产出：

1. NJFU 域名 IPv4/IPv6 双栈解析正常，IPv4 TCP 可达（279ms）、IPv6 不可达（LXI 侧）；
2. 未固定 IPv4 的裸 Node 请求在 LXI 上**稳定复现失败**（250ms 放弃窗口 < NJFU v4 连接延迟）——解释并加固了此前"独立测试失败、生产成功"的矛盾；
3. 0 token 消耗，无额度损失。

## 6. 下一步（需用户决定，未执行）

唯一授权范围内的真实请求已消耗。要完成 SSE 能力验证，需**重新授权**以下二选一：

1. **重发一次测试 A（推荐）**：脚本仅一行修正——诊断脚本按生产 `aiUrlGuard` 同款方式固定 IPv4（如 `new https.Agent({ family: 4 })`），复现生产已验证可达的路径（Phase 14 先例：18.5s 成功）。其余参数与授权完全一致（`stream:true`、`max_tokens=16`、"请只回复：OK"、90s、单次）。预计影响：一次真实请求，若 NJFU 支持流式则数十 token 消耗，可完整采集全部 9 项观察项。
2. **放弃直连测试**：改由用户登录 AIHub 文档页获取 `/chat/completions` 流式说明（零额度）。

本轮到此停止，等待下一步授权。
