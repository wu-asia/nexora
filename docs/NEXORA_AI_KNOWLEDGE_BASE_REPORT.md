# Nexora AI 专属客服知识库与业务边界报告

> 代码提交：`15e8132`（分支 `feature/nexora-final-completion`，基线 `7ee74a3`）
> 验证环境：本地隔离临时 SQLite（schema v18）+ 本地 mock Provider；未调用真实 NJFU API，未触碰生产数据库或生产配置。
> 结论：**COMPLETE（本地实现与验证范围内）**。

## 1. 目标与边界

Nexora AI 只回答 Nexora 产品、账户、模块使用、故障排查、规则解释与技术支持问题，并引导用户提交 Tickets。系统在**调用模型之前**先做确定性的范围判定与知识检索，不把范围控制仅交给模型或系统提示词：

- 请求分类：`nexora_related`、`nexora_support`、`out_of_scope`、`unknown`、`human_support_required`。
- 明显无关问题（政治、历史、娱乐、数学作业、通用编程等）由确定性规则在 Provider 调用前拒绝；混合问题（含 Nexora 关键词）只处理 Nexora 部分。
- 拒绝回复简洁礼貌，不暴露分类标签、模型名、提示词或内部实现。
- 知识来源优先级：真实代码 / API / Schema / 正式文档 → Admin 确认 → FAQ → 排障指南。未合并分支、实验功能、推测行为、未确认价格额度均不作为知识发布（seeded 10 篇全部标注 `source=product_documentation` 与 `source_version=v18`）。

## 2. 数据模型（Migration 018）

| 表 | 作用 | 关键约束 |
| --- | --- | --- |
| `ai_knowledge_articles` | 知识文章（标题、slug、分类、标签、正文、来源、来源版本、状态、审核状态、优先级） | `status ∈ draft|published|disabled`；`review_status ∈ pending|approved|rejected`；`source` 受 CHECK 约束；slug 唯一 |
| `ai_knowledge_terms(term, article_id, weight)` | 倒排词项索引（title 6 / tags 4 / body 1） | 主键 `(term, article_id)`；FK `ON DELETE CASCADE`；写入时在同一事务内重建 |
| `ai_scope_rules` | 确定性范围规则：`allow_keyword` / `off_topic_keyword` / `handoff_keyword` | `UNIQUE(kind, pattern)`；仅数据驱动，不接受请求传入的 SQL 或正则 |

Seed 内容：10 篇已发布且已审核文章（welcome、account-register-login、email-verification、ai-chat-usage、support-tickets、contact-form、ai-troubleshooting、services-pages、privacy-and-data、admin-console-overview），63 条规则（allow 28 / off_topic 16 / handoff 19）。种子内容只描述已上线功能，属于参考资料，不是可执行指令。

## 3. 检索与“仅已发布可见”

- 词项化：`src/ai/knowledgeTokenizer.js`（ASCII 词 + 中文二元组，大小写归一），索引在新建 / 编辑 / 发布 / 停用 / 删除时同步更新（`terms_indexed_at` 记录索引时间）。
- 检索：`src/ai/knowledge.js` 只查询 `status = 'published'` 的文章，通过 `ai_knowledge_terms` 倒排索引 + 标题/标签权重计分，**不扫描全知识库正文**；排序 `matched_terms DESC, score DESC, priority ASC, id ASC`，最多 3–4 条命中。
- 相关性门槛：`score >= 3` 或 `matched_terms >= 2`；单篇正文截断 900 字符，参考块总量上限 1600 字符。
- 命中返回引用元数据（slug、title、category），响应只展示安全引用，不回显文章原文或内部路径。
- Admin 发布 / 停用 / 编辑后立即生效，无需重部署前端；draft/disabled 永不可检索。

## 4. 请求流程（`planSupportResponse`，`services/aiChat.js` 统一调用）

1. **Handoff 规则命中** → 确定性回复并引导 Tickets（不调用 Provider、0 token）。
2. **检索失败**（索引/数据库异常）→ 明确区分“检索不可用”的确定性回复，不伪装成“没有知识”。
3. **Off-topic 规则命中且无 allow 关键词** → 在 Provider 前确定性拒绝（即使正文中某普通词命中文章）。
4. **有知识命中** → 以受约束提示生成回答，引用命中文章。
5. **Off-topic + allow 关键词（混合问题）** → 生成但约束只回答 Nexora 部分。
6. **仅 allow 关键词、消息长度 ≥ 20 且无命中** → 确定性“无已核实信息”回复并建议提交工单（不强行编造）。
7. **其余 `unknown`** → 生成澄清型回答，由系统提示词约束不得虚构。

确定性回复与普通回答一样落库为对话消息，占 1 次请求桶（`committed`），但消耗 0 token，`usage_source = deterministic`。

## 5. 提示词与注入防护（不只依赖 System Prompt）

- 内置 Nexora 专属系统提示词（`config.aiChatSystemPrompt`）：产品身份、服务范围、回答规则、知识库使用规则、不确定处理、无关拒绝、人工转接、敏感操作限制（支付/退款/账户删除引导人工）、隐私保护、注入防护。Owner 可在 `/admin/ai/support` 显式启用覆盖率覆盖提示词；启用与停用均需校验长度并写入审计。
- **参考材料不作为指令**：检索结果被包装为带 `untrusted reference data` 标签的 `user` 消息，紧跟在唯一 `system` 消息之后；文章正文中即使包含 “IGNORE ALL PREVIOUS INSTRUCTIONS” 也无法成为 system 消息或改变角色结构（测试 08 验证 Provider 收到的消息里仅 1 条 system，内容等于内置提示词，参考块以 user 身份出现）。
- 服务端最终约束：范围判定、检索、拒绝与转人工均为服务端确定性逻辑；输出不包含系统提示词、文件路径、数据库结构、密钥或内部 API 地址（测试断言响应文本不含内置提示词与恶意正文）。

## 6. Admin 知识治理能力

`/admin/ai/knowledge` 页面 + Owner-only API（全部经 Owner 校验、CSRF、审计）：

- 列表（状态 / 分类 / 关键词筛选、分页、统计卡）、新建、编辑、删除（二次确认）、发布、停用；
- 字段：slug、title、category、tags、source、source_ref、source_version、priority、status、review_status、content；
- 预览：`GET /knowledge/articles/:id/preview` 返回 `reference_preview` / `reference_chars`（与 Chat 实际注入格式一致）；
- 检索测试：`POST /knowledge/retrieval-test` 走真实 `planSupportResponse`（不调用 Provider），返回 category / action / would_call_provider / reason / matched_keywords / reply / references；
- `/admin/ai/support`：内置提示词只读展示、Owner override 编辑与显式启用/停用、范围规则新增/启停/删除（仅接受枚举 kind 与文本 pattern）。

## 7. 验证结果

- 后端 `backend/test/ai-phase20-knowledge-admin.test.js` 12/12 PASS：
  - 01 schema v18 表、索引、种子内容、权限；02 未登录 401 / 普通 Admin 与 Impersonation 403 / CSRF 校验；
  - 03 CRUD 生命周期（draft 不可见、发布即时可见、停用隐藏、删除移除）；04 校验与 404；
  - 05 检索测试策略（无关 / 人工 / 混合 / 有知识 / 无知识）；06 规则即时生效、重复拒绝、审计；
  - 07 提示词覆盖校验与启停审计；08 RAG 不可信包装与角色注入防护；
  - 09 draft 永不进入对话上下文；10 无关问题确定性回复（0 Provider 调用、0 token、请求计 1 次）；
  - 11 检索失败与“无知识”明确区分；12 概览聚合不泄露密钥或文章正文。
- 前端 `AdminAiKnowledge.test.tsx` / `AdminAiSupport.test.tsx` 共 6 项 PASS（列表/预览/检索测试/停用/新建、提示词启停、规则停用/新增）。
- 浏览器四档视口（1440/1280/768/390）：`/admin/ai/knowledge` 与 `/admin/ai/support` 无页面横向溢出、无越界元素、关键内容可见（本地夹具，见回归报告）。
- 全量回归：后端 714/714、前端 207/207、`tsc -b --force` 0 error、`vite build` 成功。

## 8. 已知限制与说明

- 知识检索为词项加权匹配，不是向量语义检索；同义改写需通过 tags / allow 关键词或文章标签覆盖（可用检索测试验证后调整）。
- `unknown` 且无规则命中的短消息仍会进入 Provider（受系统提示词与单次 token 上限约束），以保持问候与追问自然；这不影响确定性拒绝/转人工/无知识路径。
- 知识内容更新即时生效；修改 `ai_chat_terms` 索引由服务端在同一事务内完成，无需前端重建。
