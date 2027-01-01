# Nexora AI 客服 — 第十三节：聊天面板整合与响应体验专项优化报告

- 日期：2027-01-01
- 分支：`feature/chat-incremental-ux`（基于 `8deb561`，含第十二节全部提交）
- 范围：仅本地开发，未触碰生产环境（未部署、未 SSH、未调用真实 NJFU API）

---

## 1. 原有聊天页面结构及问题

第十二节完成后的结构：`/ai-chat` 独立页面承载全部聊天工作区（会话侧栏 + 消息区 + 输入区），增量更新机制已在页面内部生效。

遗留问题（本次改造动机）：

1. **可达性差**：用户必须专门导航到 `/ai-chat` 才能使用 AI 客服，离开页面即离开对话。
2. **页面切换丢失上下文**：聊天状态与路由绑定，浏览其他页面时无法继续对话。
3. **页面级布局冲突**：工作区依赖 `100vh` 减导航栏的高度计算，与公共页脚/导航的滚动交互耦合。

代码现状核实结论（第三节要求逐项确认）：

| 检查项 | 结论 |
|---|---|
| 页面如何打开/关闭 | 路由 `/ai-chat` 直接渲染整页工作区；无面板概念 |
| 响应完成是否重挂载 | 不会（Section 12 已保证 append-only） |
| 消息状态是否纯前端局部状态 | 是（仅切换会话/首载/显式错误时 refetch） |
| 发送/重试/切换竞态 | Section 12 有 `pendingViewRef` 绑定，但发现一个真实缺陷：响应到达时即使视图已切换，仍会执行 `setActiveId(result.data.conversationId)`，导致"当前会话"标签与消息列表错位（详见 §6） |
| timing 传递 | 后端六阶段 → `data.timing` → 消息气泡，链路完好（本次仅增强展示） |
| 重复请求/多余更新 | 无重复刷新；发送成功仅同步侧栏（不拉消息） |

## 2. 右侧聊天面板改造内容

**新增文件**：

- `src/components/ai/AiChatPanel.tsx` — 面板本体（由原 `AiChat.tsx` 工作区迁移 + 面板壳）。**Section 12 全部机制原样复用**（乐观追加、失败占位、Retry 去重、memo、滚动保护、请求-视图绑定、思考计时），未重新实现。
- `src/components/ai/AiChatDock.tsx` — 全局 Dock：Context（`useAiChatDock()` 供任意页面打开面板）+ 悬浮启动按钮 + 惰性挂载。

**修改文件**：

- `src/App.tsx` — 公共 shell 内挂载 `<AiChatDock>`（在 `AccountProvider` 之内）。
- `src/pages/account/AiChat.tsx` — 从 700 行整页工作区缩减为 ~90 行入口页：身份引导 + "Open AI chat panel" 按钮。

### 桌面端

- `position: fixed` 右侧覆盖面板，`md:w-[420px]`、`md:rounded-2xl`、上下留 3 号间距悬浮。
- `translate-x` + `duration-300` 平滑滑入滑出；关闭后 `pointer-events-none` + `aria-hidden="true"`。
- **关闭保留状态的关键设计**：Dock 首次打开才挂载面板（惰性加载，避免访客/首页无谓请求），此后**永不卸载**——关闭只是 CSS 移出视口。会话、消息、草稿、进行中的请求全部原样保留，重开零 refetch。
- 固定定位覆盖，不挤压主页面内容；打开/关闭不触发任何页面重载或滚动跳变。
- 面板头部：Nexora AI 标题、服务说明（no streaming 提示）、关闭按钮；子栏：当前会话名、New 新建会话、移动端侧栏开关。

### 消息区域

- 独立滚动（`overflow-y-auto` + `overscroll-contain` 防止滚动传播到背景页面）。
- 用户/AI 消息、SafeMarkdown 白名单渲染（无 HTML 注入面）、消息时间、思考状态秒数计时、错误+Retry。
- 新消息仅在用户位于底部时自动滚动（Section 12 机制，测试 17 验证读历史时不跳底）。

### 输入区域

- 固定面板底部，多行 `resize-y`（`min-h`/`max-h` 约束）、字数 `n/4000`、键盘提示（Enter send · Shift+Enter newline）。
- **Enter 发送 / Shift+Enter 换行 / IME 三重守卫**：`event.isComposing || nativeEvent.isComposing || keyCode === 229` 期间 Enter 永不发送。
- 空白消息拒绝（trim 后校验）、`sendingRef` 防重复提交、成功清空输入、失败恢复草稿。

### 移动端

- 全屏：`w-full` + `h-[100dvh]`（dvh 随软键盘自适应），`overflow-hidden` 防横向滚动。
- flex column + `min-h-0` 保证消息区独立滚动；输入区 `min-h-[2.5rem] max-h-40`。
- 关闭面板即回到原页面位置（面板关闭不改页面 DOM）。
- 打开时不自动聚焦输入框（避免页面跳动）。

## 3. 消息增量更新验收结果

全部通过（测试 09–13、20）：

- 发送立即乐观追加用户消息，思考状态出现；成功只追加 assistant 消息；**消息历史接口在发送/失败/重试全程零调用**（断言 `GET /api/ai/conversations/:id/messages` 次数为 0）。
- 连续两条消息：旧消息不闪烁、不消失、无重复（`getAllByText(...).toHaveLength(1)`）。
- 失败保留用户消息+恢复草稿+本地 failed 占位（含失败前等待秒数）；Retry 不重复创建用户气泡。
- 面板 DOM 节点在发送/收信前后**为同一节点**（测试 20 用 `toBe` 比对元素引用）——无整体重挂载。

## 4. 响应耗时展示和计时准确性分析

- 气泡时间行显示 `waited X.Xs`（客户端等待，Section 12 的 `clientWaitMs`）。
- **新增可展开详情**：`<details>` 折叠行 `response 305 ms`，展开显示六阶段遥测：`prepare · connect · first byte · upstream · persist · total` + client wait，全部来自后端 Section 12 阶段计时，不做前端推测。
- 普通视图默认只看到总耗时，技术指标按需展开——不与思考计时混淆（思考计时标注 "elapsed"，且 UI 明示非流式）。
- **timing 缺失兼容**（测试 19）：无 `timing` 字段的回复正常渲染，无 details 行；失败占位显示可获得的 `clientWaitMs`（"Waited X.Xs before failing"），后端阶段数据缺失时前端不虚构。

## 5. 会话隔离和请求竞态测试

- **测试 14（本轮新增修复的验证）**：请求进行中切换会话 → 响应到达后，回复**不出现在切换后的视图**、"Current:" 标签不被改写、消息列表不被触碰；回复属于其发起的会话，重新选择该会话时从历史加载。
- 修复内容（纯前端，`AiChatPanel.tsx`）：Section 12 成功路径无条件 `setActiveId(...)` → 仅在 `sameView`（响应视图 === 当前视图）时更新 activeId 并追加消息；失败路径首启会话的 `setActiveId(list[0])` 同样加 `sameView` 守卫。此为第十三节唯一逻辑变更，属于竞态缺陷修复而非行为重实现。
- 关闭面板不中断进行中的请求：重开面板后回复已在列表中（测试 02 场景覆盖状态保留）。

## 6. 桌面端与移动端测试

- 测试 03：桌面断言 `fixed` + `md:w-[420px]` + `md:rounded-2xl`，页面 shell（footer）仍存在不受挤压。
- 测试 04：移动断言 `w-full` + `h-[100dvh]` + `overflow-hidden`，滚动容器 `overscroll-contain`。
- 输入行为（测试 05–08）：Enter 发送并清空、Shift+Enter 换行不发送、IME（keyCode 229 与 isComposing）不发送、纯空白拒绝。
- 测试 01/02：开合滑入滑出（translate 类切换）、aria-hidden 状态、关闭重开状态保留零 refetch。

## 7. 修改文件清单

| 文件 | 变更 |
|---|---|
| `src/components/ai/AiChatPanel.tsx` | **新增**：面板本体（迁移自原页面工作区 + 面板壳 + timing 展开详情 + IME 安全输入 + sameView 竞态守卫） |
| `src/components/ai/AiChatDock.tsx` | **新增**：Dock Context + 悬浮启动按钮 + 惰性挂载 |
| `src/components/ai/AiChatPanel.test.tsx` | **新增**：20 项验收测试 |
| `src/App.tsx` | 公共 shell 挂载 AiChatDock |
| `src/pages/account/AiChat.tsx` | 整页工作区 → 轻量入口页（700→~90 行） |
| `src/pages/account/AiChat.test.tsx` | 重写为入口页测试（路由暴露、三种身份引导、打开面板入口） |

后端：**零修改**（本阶段无后端缺陷需要后端修复；timing 数据链路 Section 12 已完备）。

## 8. 测试结果

- 前端：**157/157 通过**（24 文件；其中面板验收 20 项 + 入口页 4 项为本次新增/重写）
- 后端：**640/640 通过**（未修改后端，回归确认）
- TypeScript：`tsc --noEmit` **0 错误**
- Vite production build：**通过**（7.35s；>500kB chunk 警告为项目既有现象，非本次引入）
- diff 审查：无秘密、无临时文件、无无关修改

## 9. Git 提交记录

- `feat(chat): fixed right-hand AI chat panel with incremental updates preserved`（本报告同批提交）
- 分支：`feature/chat-incremental-ux`，已推送 origin；**未合并 master、无 force push、未触发生产部署**

## 10. 尚未解决的问题及原因

1. **非流式等待仍存在**：上游 `stream=false`、账本按整响应结算、反代整响应超时——三项架构约束下本轮明确不实现 SSE（任务边界）。UI 已明示"replies arrive as one message (no streaming)"，等待期有秒数计时反馈，不会让用户误认为卡死。
2. **软键盘下的 dvh 兼容性**依赖浏览器实现（现代移动浏览器 dvh 随视口更新）；`visualViewport` 逐帧校正未实现，属增强项，未发现实际缺陷证据。
3. **桌面端面板遮挡右侧内容**：420px 固定覆盖属任务指定形态（不挤压内容）；如需主内容自适应让位，需改变应用布局策略，超出本节边界。
4. **`/ai-chat` 页面与面板的双入口**：保留路由是为兼容导航栏既有链接与直接 URL 访问；两者状态共享同一 Dock 实例，无重复请求。

## 11. 是否需要后续 SSE 改造的建议

**建议在模型推理耗时常态化超过 ~20s 时启动 SSE 改造**，理由：

- 六阶段遥测已证明瓶颈在 NJFU 推理段（生产实测 18.5s），非流式等待是该架构下的固有体验上限；
- 启动改造的前置条件已大部分具备：启动恢复扫描（Phase 8A）可兜底中断的 pending 消息、预留/账本支持整响应结算、错误分类完整；
- 改造要点：Provider 层启用 `stream:true` + SSE 解析、Gateway 按流式增量记账（completion tokens 在流结束结算）、`ai_messages` 支持分段更新或前端只读流、反代关闭响应缓冲。涉及后端结算语义，应作为独立任务评审。
