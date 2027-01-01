# Nexora 第十八阶段 — AI Chat UI/UX 全面优化报告

- 日期：2027-01-01
- 分支：`feature/ai-chat-ui-ux`（基于 `master` `faf3b50`，**未合并、未推送、未部署**）
- 范围：仅限 AI Chat UI/UX（6 个前端文件）；SSE 协议、后端、认证、权限、计费、数据库、生产环境零改动

## 1. 原有 AI Chat 界面问题

| 问题 | 证据（改造前） |
|---|---|
| **桌面空间严重浪费** | 面板固定 420px，内部常驻 208px 历史侧栏，聊天主体仅剩 ~212px；表格、代码块、长文本极易挤压 |
| **移动端侧栏挤压内容** | 历史列表在窄屏展开为 `w-full` 覆盖层，但无遮罩、无抽屉语义，切换体验割裂 |
| **Markdown 能力不足** | `SafeMarkdown` 仅支持标题/段落/列表/引用/行内代码/粗斜体/链接；**不支持表格、删除线、分隔线、代码语言标识、语法高亮、复制** |
| **流式渲染易跳动** | 未闭合的 ``` 代码围栏在流中被当作普通文本，闭合瞬间突然重排；无流式光标；生成中状态与完成态无法区分 |
| **流式不跟随滚动** | 自动滚动依赖 `[messages.length, sending]`，而 SSE `content_delta` 原地补丁占位消息不改变长度，长回复时内容增长不会跟随；无「回到最新」快捷操作 |
| **输入框体验粗糙** | `rows={2}` + `resize-y`，无自动增高/最大高度内滚动；发送中无明确输入提示 |
| **面向用户暴露内部信息** | 失败气泡直接显示 `errorCode`（如 `AI_REQUEST_TIMEOUT`）；消息元数据直接显示模型名 |
| **停止后无状态反馈** | 用户点击 Stop 后仅移除占位气泡，无确认提示 |

## 2. 新的页面布局与交互设计

### 2.1 空间与布局
- 面板宽度：移动端 `w-full h-[100dvh]`；平板 `md:w-[560px]`；桌面 `lg:w-[660px]`；`md:h-[calc(100dvh-2rem)]`，`md:rounded-2xl` 浮层右侧停靠，不挤压页面主体。
- 聊天内容区与输入区共用 `mx-auto max-w-[720px]` 阅读宽度，留白统一（消息间距 `space-y-5`，滚动区 `px-3 sm:px-5`）。
- 历史对话列表：移动端**抽屉式覆盖层**（`absolute` + 半透明遮罩，避免挤压聊天内容）；桌面端为可折叠列（`md:w-48 lg:w-56`），通过顶部「Toggle conversation list」按钮随时收起以获得完整 660px 对话宽度。
- 消息区分：用户消息右对齐、品牌蓝实底 + `rounded-br-md`；AI 回复左对齐、白底细边框 + `rounded-bl-md`；去掉冗余卡片阴影，统一 `rounded-xl/2xl`、间距与品牌色阶。

### 2.2 消息展示与 Markdown
- 新增 GFM 表格（表头灰底、`overflow-x-auto` 容器、单元格溢出换行）、删除线、水平分隔线，保留原有标题/段落/列表/引用/安全链接能力。
- 代码块新增语言标签、轻量语法高亮（JS/TS/TSX、Python、Shell、SQL、JSON、CSS、HTML；未知语言纯文本）、复制按钮与「Copied」反馈（Clipboard API + 旧浏览器 textarea 回退）。
- **流式稳定**：`streaming` 属性下未闭合的代码围栏仍按代码块渲染并标注 `generating`，不因闭合瞬间产生布局跳变；未完成的行内语法保持字面文本；流式末尾显示轻量脉冲光标。
- 长 URL、连续字符、表格与代码均使用 `[overflow-wrap:anywhere]` / 局部 `overflow-x-auto`，防止页面级横向溢出。

### 2.3 SSE 流式交互（协议零改动）
- 生成前：可见等待指示器 + 秒数计时（保留 `\(Ns elapsed\)` 文案）；首 delta 后切换为「Receiving the reply…」。
- 生成中：最后一条 AI 消息带流式光标，`SafeMarkdown(streaming)` 渲染；停止按钮明确可见；停止后显示「Generation stopped. You can send a new message when you're ready.」。
- 错误与恢复：错误码映射为清晰、可执行的中文/英文用户文案（不再暴露 `AI_*` 内部码或模型名），保留 Retry / Sign in / Verify email 动作；`message_start`、`first_delta`、`content_delta`、`message_complete`、`cancelled`、`done`、错误事件、能力降级、状态查询与防重复发送机制**全部原样保留**。

### 2.4 输入与滚动
- 多行 `textarea` 随内容自动增高（44px 起，上限 160px，超出内部滚动），`resize-none`；Enter 发送、Shift+Enter 换行、IME 三重守卫不变；发送中保留草稿编辑但提示「Press Stop to start a new message」。
- 滚动跟随监听最后一条消息内容长度，流式增量也能平稳跟随；用户上滑阅读历史时不拉回，并显示「Latest」快捷按钮返回底部；底部内边距兼容移动端安全区 `env(safe-area-inset-bottom)`。

## 3. 修改和新增文件清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `src/components/ai/AiChatPanel.tsx` | 修改 | 布局、抽屉、滚动/跳转、自动增高输入、流式光标、友好错误文案 |
| `src/components/ai/SafeMarkdown.tsx` | 修改 | 表格、代码块、删除线、分隔线、流式安全、溢出保护 |
| `src/components/ai/codeHighlight.tsx` | 新增 | 零依赖语法高亮 + 代码块复制反馈 |
| `src/components/ai/AiChatPanel.test.tsx` | 修改 | 更新布局断言 + 新增 U1–U6 UI/UX 测试 |
| `src/components/ai/SafeMarkdown.test.tsx` | 修改 | 新增表格、代码块、流式围栏、安全长文本测试 |
| `src/components/ai/codeHighlight.test.tsx` | 新增 | 高亮语言族与无 HTML 注入测试 |

**未新增 npm 依赖**；`package.json` / `package-lock.json` 未修改。AI Chat 以外文件零改动。

## 4. 关键组件改造说明

- `codeHighlight.tsx`：`highlightLine()` 使用单个正则将注释/字符串/数字/关键字/类型拆成 React `<span>`（绝不使用 `dangerouslySetInnerHTML`）；`CodeBlock` 负责语言标签、复制与 1.8s 反馈计时器（卸载清理）。
- `SafeMarkdown.tsx`：块级解析新增围栏代码块（含未闭合容错）、GFM 表格（表头+分隔行校验）、分隔线；行内解析新增 `~~删除~~`；链接白名单 `http/https/mailto` 与 `rel="noopener noreferrer nofollow"` 不变。
- `AiChatPanel.tsx`：新增 `sidebarCollapsed`、`showJumpToLatest`、`textareaRef`、`lastContentLength`；`toggleHistory()` 按 `matchMedia("(min-width: 768px)")` 区分桌面折叠与移动抽屉；`describeMessageFailure()` 统一 friendly 文案；`MessageBubble` 新增 `streaming` / `describeFailureText` 属性并添加 `data-testid="ai-message"`。
- **SSE 兼容性**：`src/api/account.ts`、`backend/*` 完全未触碰；测试 S1–S4 与 12.2/13 既有断言全部通过，验证零回归。

## 5. SSE 兼容性验证

| 项 | 结果 |
|---|---|
| `message_start` / `first_delta` / `content_delta` / `message_complete` / `done` | PASS（S1/S4/U5） |
| 增量 Markdown 与未闭合代码围栏 | PASS（U5 + SafeMarkdown 流式测试） |
| Stop 取消、单次请求、状态提示 | PASS（S2/U3） |
| 流中错误、状态查询防重复发送 | PASS（S3） |
| 能力降级（旧后端回退非流式） | PASS（既有 09-10 等测试） |
| 后端 674/674 回归 | 未修改后端，沿用上次全绿结果 |

## 6. 响应式适配结果

| 宽度 | 面板 | 历史列表 | 聊天主体 |
|---|---|---|---|
| 1440px / 1280px | 660px 右侧浮层 | 224px 可折叠列（可收起至 0） | ~436px，内容上限 720px |
| 768px | 560px 右侧浮层 | 192px 可折叠列 | ~368px，内容上限 720px |
| 390px | 100dvh 全屏 | 抽屉覆盖层（≤86% 宽 + 遮罩） | 全宽，表格/代码局部滚动 |

通过 U6 结构断言验证上述断点类齐备；**真实浏览器 4 档宽度的视觉截图检查：NOT TESTED**（本阶段未启动本地浏览器预览，未部署生产）。

## 7. 测试结果及构建结果

| 检查 | 结果 |
|---|---|
| 前端完整测试 `npm test` | **175/175 通过**（25 个测试文件；原 161，新增 14 项） |
| AI 组件专项 | **40/40 通过**（面板 29 + Markdown 8 + 高亮 3） |
| TypeScript `npx tsc --noEmit` | **0 错误** |
| ESLint `npm run lint` | **N/A**（项目未安装 eslint、无配置文件） |
| `npm run build` | **成功**（`index-K_yCsn0m.js` 520.54 kB / gzip 131.04 kB；仅 Vite 500kB chunk 提示） |
| 依赖变化 | 0 |
| 授权边界 | 无生产/数据库/CF Pages/LXI/master 变更 |

## 8. Git 分支、提交哈希和工作区状态

- 分支：`feature/ai-chat-ui-ux`（未合并 master、未推送）
- 提交：
  - `d137e08` feat(ai-chat): product-grade markdown with tables, syntax-highlighted copyable code blocks and streaming-stable rendering
  - `5385f22` feat(ai-chat): responsive panel layout, drawer history, auto-growing composer, scroll-follow and jump-to-latest
  - `77a2e80` test(ai-chat): markdown, code highlighter and UI/UX regression coverage
  - `5ce26dc` docs(ai-chat): UI/UX optimization report（本报告）
- 工作区：本阶段 6 个 AI Chat 文件全部已提交；仓库中既有的其他未跟踪 `docs/*.md` 历史报告与 `scripts/` 本地验证脚本保持原样、未触碰。

## 9. 尚未解决的问题及后续建议

1. **真实浏览器视觉验收 NOT TESTED**：建议在本地运行 `npm run dev`，分别以 1440/1280/768/390 宽度登录已验证账户打开 AI 面板，检查表格/代码块横向滚动与移动端软键盘表现。
2. **语法高亮为轻量自研 tokenizer**：覆盖常见语言但非完整 AST 高亮；若未来需要更精细高亮，可再评估引入 Prism/Shiki（本阶段按“不引入不必要依赖”原则未引入）。
3. **服务端渲染计时细节**：仍保留在可折叠 `<details>` 中（维持既有测试契约），普通用户默认不可见；如需进一步简化可另立需求。
4. 本阶段未触发生产部署；如需上线，请单独授权合并 `feature/ai-chat-ui-ux` → `master` 并触发 CF Pages 构建。
