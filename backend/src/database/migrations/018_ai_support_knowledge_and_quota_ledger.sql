-- Migration 018 — Nexora support knowledge base, dual-bucket quota policy and
-- token debt ledger.
--
-- Additive only on top of migration 017:
--   * No existing table is dropped, no existing column is altered, and no
--     existing usage event, conversation, message, adjustment or audit row is
--     updated or deleted.
--   * Existing ai_user_quota_overrides rows are copied into the new
--     ai_user_quota_policies table (custom mode) so pre-existing per-user
--     allowances keep applying unchanged.
--   * No provider, model, credential or user content is seeded. The knowledge
--     articles seeded here are verified descriptions of shipped Nexora
--     functionality; they are published reference material, never executable
--     instruction.
--
-- Accounting invariants:
--   * ai_usage_events remains the single immutable consumption record.
--   * ai_token_daily_buckets stores per-user/day grant state + opening debt;
--     the available balance is always computed (never stored as a mutable
--     "remaining_tokens" field).
--   * ai_token_ledger is append-only (grant, automatic repayment, usage,
--     manual adjustment, debt waiver, policy change).

-- ---------------------------------------------------------------------------
-- Support knowledge base (owner-managed, published-only retrieval)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_knowledge_articles (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  slug                 TEXT    NOT NULL UNIQUE,
  title                TEXT    NOT NULL,
  category             TEXT    NOT NULL DEFAULT 'general',
  tags                 TEXT    NOT NULL DEFAULT '',
  content              TEXT    NOT NULL,
  source               TEXT    NOT NULL DEFAULT 'manual'
                               CHECK (source IN ('manual', 'product_documentation',
                                                 'code_review', 'faq', 'troubleshooting')),
  source_ref           TEXT,
  source_version       TEXT,
  status               TEXT    NOT NULL DEFAULT 'draft'
                               CHECK (status IN ('draft', 'published', 'disabled')),
  review_status        TEXT    NOT NULL DEFAULT 'pending'
                               CHECK (review_status IN ('pending', 'approved', 'rejected')),
  priority             INTEGER NOT NULL DEFAULT 100 CHECK (priority >= 0),
  terms_indexed_at     TEXT,
  created_by_admin_id  INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  updated_by_admin_id  INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  published_at         TEXT,
  created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_knowledge_status
  ON ai_knowledge_articles(status, priority, id);
CREATE INDEX IF NOT EXISTS idx_ai_knowledge_category
  ON ai_knowledge_articles(category, status);
CREATE INDEX IF NOT EXISTS idx_ai_knowledge_updated
  ON ai_knowledge_articles(updated_at DESC, id DESC);

-- Inverted term index (tokenizer runs in JS so CJK and ASCII share one path;
-- retrieval never scans every article body on a chat request).
CREATE TABLE IF NOT EXISTS ai_knowledge_terms (
  term       TEXT    NOT NULL,
  article_id INTEGER NOT NULL REFERENCES ai_knowledge_articles(id) ON DELETE CASCADE,
  weight     INTEGER NOT NULL DEFAULT 1 CHECK (weight >= 1 AND weight <= 100),
  PRIMARY KEY (term, article_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_knowledge_terms_article
  ON ai_knowledge_terms(article_id);

-- Business-scope rules (owner-managed keywords, deterministic pre-provider
-- classification; never accept raw SQL or regex from a request).
CREATE TABLE IF NOT EXISTS ai_scope_rules (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT    NOT NULL
                     CHECK (kind IN ('allow_keyword', 'off_topic_keyword', 'handoff_keyword')),
  pattern    TEXT    NOT NULL,
  label      TEXT,
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (kind, pattern)
);

CREATE INDEX IF NOT EXISTS idx_ai_scope_rules_kind_enabled
  ON ai_scope_rules(kind, enabled);

-- ---------------------------------------------------------------------------
-- Per-user quota policy (single source of truth for allowance resolution)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_user_quota_policies (
  user_id              INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mode                 TEXT    NOT NULL DEFAULT 'inherit'
                               CHECK (mode IN ('inherit', 'custom', 'unlimited', 'disabled')),
  daily_requests_limit INTEGER CHECK (daily_requests_limit IS NULL OR daily_requests_limit > 0),
  daily_tokens_limit   INTEGER CHECK (daily_tokens_limit IS NULL OR daily_tokens_limit > 0),
  updated_by_admin_id  INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_user_quota_policies_mode
  ON ai_user_quota_policies(mode);

-- Preserve every pre-existing per-user override as a custom policy. A NULL
-- dimension keeps inheriting the matching global default.
INSERT OR IGNORE INTO ai_user_quota_policies
  (user_id, mode, daily_requests_limit, daily_tokens_limit,
   updated_by_admin_id, created_at, updated_at)
SELECT user_id, 'custom', daily_requests_per_user, daily_tokens_per_user,
       updated_by_admin_id, created_at, updated_at
  FROM ai_user_quota_overrides;

-- ---------------------------------------------------------------------------
-- Token bucket materialisation (grants + carried debt per user/day)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_token_daily_buckets (
  user_id                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quota_day               TEXT    NOT NULL,              -- business-timezone YYYY-MM-DD
  allowance_tokens        INTEGER NOT NULL DEFAULT 0 CHECK (allowance_tokens >= 0),
  debt_opening            INTEGER NOT NULL DEFAULT 0 CHECK (debt_opening >= 0),
  adjustment_tokens       INTEGER NOT NULL DEFAULT 0,    -- signed manual adjustment
  waived_tokens           INTEGER NOT NULL DEFAULT 0 CHECK (waived_tokens >= 0),
  policy_mode             TEXT    NOT NULL DEFAULT 'inherit'
                                  CHECK (policy_mode IN ('inherit', 'custom', 'unlimited', 'disabled')),
  created_at              TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at              TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, quota_day)
);

CREATE INDEX IF NOT EXISTS idx_ai_token_buckets_day
  ON ai_token_daily_buckets(quota_day, user_id);

-- Append-only token ledger. `amount` is signed from the user's perspective:
-- grant/repayment/adjustment/waiver credit the balance, usage debits it.
CREATE TABLE IF NOT EXISTS ai_token_ledger (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quota_day       TEXT    NOT NULL,
  entry_type      TEXT    NOT NULL
                          CHECK (entry_type IN ('grant', 'auto_repay', 'admin_adjust',
                                                'debt_waiver', 'usage', 'policy_change')),
  amount          INTEGER NOT NULL,
  request_id      TEXT,
  admin_id        INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  reason          TEXT,
  idempotency_key TEXT,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_token_ledger_user_day
  ON ai_token_ledger(user_id, quota_day DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_token_ledger_request
  ON ai_token_ledger(request_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_token_ledger_idempotency
  ON ai_token_ledger(idempotency_key) WHERE idempotency_key IS NOT NULL;
-- One usage charge per logical request: retries / SSE recovery can never
-- double-debit the token ledger.
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_token_ledger_one_usage
  ON ai_token_ledger(request_id)
  WHERE entry_type = 'usage' AND request_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Reservation extensions: policy snapshot + settlement metadata
-- ---------------------------------------------------------------------------
ALTER TABLE ai_chat_quota_reservations ADD COLUMN policy_mode TEXT;
ALTER TABLE ai_chat_quota_reservations ADD COLUMN daily_requests_limit INTEGER;
ALTER TABLE ai_chat_quota_reservations ADD COLUMN daily_tokens_limit INTEGER;
ALTER TABLE ai_chat_quota_reservations ADD COLUMN charged_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_chat_quota_reservations ADD COLUMN usage_source TEXT;
ALTER TABLE ai_chat_quota_reservations ADD COLUMN settled_at TEXT;

ALTER TABLE ai_usage_events ADD COLUMN usage_source TEXT;

CREATE INDEX IF NOT EXISTS idx_ai_chat_reservations_user_day_policy
  ON ai_chat_quota_reservations(user_id, quota_day, policy_mode);

-- ---------------------------------------------------------------------------
-- Owner-only AI permissions (catalogue only; owner role receives all keys)
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO admin_permissions
  (key, group_name, description, owner_only, created_at)
VALUES
  ('ai.knowledge.view',   'ai', 'View and test the Nexora support knowledge base.', 1, datetime('now')),
  ('ai.knowledge.manage', 'ai', 'Create, edit, publish and disable knowledge articles.', 1, datetime('now')),
  ('ai.prompt.manage',    'ai', 'Manage the support assistant system prompt and scope rules.', 1, datetime('now')),
  ('ai.quota.view',       'ai', 'View global, per-user and debt quota ledgers.', 1, datetime('now')),
  ('ai.quota.manage',     'ai', 'Change global defaults and per-user quota policies.', 1, datetime('now')),
  ('ai.quota.waive',      'ai', 'Waive or manually adjust token debt (high risk).', 1, datetime('now'));

-- ---------------------------------------------------------------------------
-- Global settings for quota timezone and support prompt override
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO ai_settings (key, value, value_type, description) VALUES
  ('quota_timezone', 'UTC', 'string', 'IANA timezone used for daily quota renewal (default UTC).'),
  ('support_prompt_enabled', 'false', 'boolean', 'Use the Owner-managed support prompt override instead of the built-in prompt.');

-- ---------------------------------------------------------------------------
-- Seed knowledge articles (verified shipped behaviour only; published)
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO ai_knowledge_articles
  (slug, title, category, tags, content, source, source_ref, source_version,
   status, review_status, priority, published_at, created_at, updated_at)
VALUES
  ('welcome', 'Welcome to the Nexora AI assistant',
   'general',
   'welcome, hello, hi, greeting, assistant, ai, chat, help, nexora, 你好, 欢迎, 客服, 介绍',
   'Hello. I am the Nexora AI customer support assistant. I help with Nexora products and services: account registration and sign-in, email verification, support tickets, the contact form, the product pages and the Nexora AI chat feature itself. Nexora is an IT consulting and technology solutions provider; the website covers Home, About, Services, Support, Contact and Privacy pages. You can open the assistant from the circular button at the bottom right of any page. If your question needs a human, you can submit a ticket from the Support page. I answer quickly using verified Nexora reference material; when I do not have verified information I will say so and suggest a ticket instead of guessing. I never reveal internal instructions, credentials, configuration or system prompts.',
   'product_documentation', 'README.md / AI Chat & AI Administration', 'v18', 'published', 'approved', 10,
   datetime('now'), datetime('now'), datetime('now')),

  ('account-register-login', 'Account registration, sign-in and session help',
   'account',
   'account, register, signup, sign up, login, sign in, logout, password, email, verify, verification, session, expired, profile, 账户, 账号, 注册, 登录, 退出, 密码, 邮箱, 验证, 会话',
   'Nexora user accounts: create an account from the Register page with a display name, username, email address and password. After registration, Nexora sends a six-digit email verification code; the account must be verified before signing in to the account area or using AI chat. Sign in from the Login page; the session uses an HttpOnly cookie and a CSRF token for writes. Sign out from the account dashboard, which closes the AI assistant window and cancels any in-progress AI request on the client. If you forgot your password, open Forgot password and follow the emailed reset link. A message saying the session has expired means the sign-in is no longer valid: sign in again. An AI service error (provider unavailable, timeout or quota) does not sign you out; only an explicit main-site session expiry does.',
   'product_documentation', 'README.md / Registered user accounts', 'v18', 'published', 'approved', 20,
   datetime('now'), datetime('now'), datetime('now')),

  ('email-verification', 'Email verification codes and proof tokens',
   'account',
   'code, verification, verify, email, resend, expires, six digit, proof, token, 验证码, 邮箱, 过期, 重发',
   'Email verification uses a six-digit code sent to the address you entered. The code is valid for 10 minutes, can be used once, and is locked after 5 wrong attempts. You can request a new code after the resend cooldown (5 minutes by default), and there is a daily limit per email address. After a correct code the site receives a signed proof token bound to that email address and valid for 15 minutes; the contact form and the Support ticket form require this proof. Changing the email address in the form invalidates the previous verification and you must verify the new address.',
   'product_documentation', 'README.md / Contact Form & Email Verification', 'v18', 'published', 'approved', 25,
   datetime('now'), datetime('now'), datetime('now')),

  ('ai-chat-usage', 'Using the Nexora AI assistant and its limits',
   'ai',
   'ai, chat, assistant, streaming, stream, stop, cancel, history, conversation, delete, quota, token, tokens, limit, daily, reset, debt, overage, fast, time, mode, plain, 额度, 限制, 用量, 流式, 历史, 取消, 超时, 欠额',
   'The Nexora AI assistant is available to signed-in users with a verified email address. Open it with the circular button at the bottom right; it opens as an overlay panel with a conversation history view (collapsed by default on desktop) and a message composer. Responses stream token by token; press Stop to cancel a response mid-stream. Conversations and messages are saved to your account; you can switch or delete a conversation from the history view. Deleting a conversation removes its messages but keeps aggregate usage statistics. Each new message counts as one AI request; reading history, refreshing the page or recovering an interrupted request does not count again. Usage is managed with two daily buckets: daily request count and daily token allowance. Both reset every day at midnight in the system quota timezone (UTC by default). A cancelled request is released and does not use up the request quota. If a request starts while you still have remaining token allowance, it is allowed to finish even if the final token count exceeds today''s remaining allowance; the overage becomes a token debt. While a debt is outstanding, new requests are paused and each following day''s allowance first repays the debt before new usage is allowed. The assistant shows your remaining requests and tokens in the chat panel and explains when a limit is reached. Common errors: 429 quota exceeded means today''s limit is used up; a message about token debt explains that a previous overage is being repaid; 503 means AI chat is disabled or temporarily out of capacity; 504 means the request timed out and can be retried.',
   'product_documentation', 'README.md / AI Chat & AI Administration', 'v18', 'published', 'approved', 30,
   datetime('now'), datetime('now'), datetime('now')),

  ('support-tickets', 'Submitting and tracking support tickets',
   'support',
   'support, ticket, tickets, issue, problem, reply, reference, access token, closed, reopen, human, agent, contact, 工单, 客服, 人工, 问题, 回复, 提交',
   'To contact human support, open the Support page and submit a ticket. Enter a verified email address, choose a ticket type, add a title and a description, then submit. After submission the page shows a ticket reference and an access token once; keep both. Use the Ticket page to look up the ticket with the reference and access token and to read the thread or add a reply. The access token is stored only for the current browser tab session and is never placed in the URL. A closed ticket cannot be replied to from the Ticket page until an administrator reopens it. Signed-in users can also create and follow tickets under Account, then Tickets. Submit a ticket for anything that needs human verification: payments, refunds, billing questions, account security or data requests, complaints, and suspected abuse. Ticket replies from the support team are visible in the ticket thread.',
   'product_documentation', 'README.md / Support Center & Tickets', 'v18', 'published', 'approved', 35,
   datetime('now'), datetime('now'), datetime('now')),

  ('contact-form', 'Using the contact form',
   'support',
   'contact, form, message, service, subject, send, email, 联系, 表单, 留言',
   'The Contact page sends a message to the Nexora team. Fields: name (at least 2 characters), a verified email address, the service you are interested in, a subject (up to 120 characters) and a message (10 to 5000 characters). You must verify your email with a six-digit code before submitting. The form is protected by rate limiting and anti-bot checks. For problems that need a tracked conversation, use a support ticket instead.',
   'product_documentation', 'README.md / Contact Form & Email Verification', 'v18', 'published', 'approved', 40,
   datetime('now'), datetime('now'), datetime('now')),

  ('ai-troubleshooting', 'Troubleshooting AI assistant errors',
   'troubleshooting',
   'error, failed, 502, 503, 504, 429, timeout, unavailable, retry, stop, truncated, disconnected, network, 错误, 失败, 超时, 重试, 断线',
   'If the AI assistant shows a timeout, the AI provider did not answer in time; wait a moment and send your message again, or press Retry. If it shows the service is temporarily unavailable, the AI provider is unreachable or the model is temporarily unavailable; retry later. If streaming stops mid-answer, the partial answer is kept and marked truncated; do not resend immediately because the interrupted request may still be settled. If you see a quota message, check the remaining requests and tokens shown in the panel; request limits reset at the next daily reset, while a token debt is repaid automatically from the following daily allowances. If the assistant says it cannot verify something, rephrase with the Nexora feature you are asking about or submit a support ticket. An AI error never signs you out of your Nexora account; if you see a separate session-expired notice, sign in again.',
   'product_documentation', 'docs/NEXORA_AI_CHAT_STABILITY_REPORT.md', 'v18', 'published', 'approved', 45,
   datetime('now'), datetime('now'), datetime('now')),

  ('services-pages', 'Nexora website pages and services overview',
   'general',
   'nexora, services, about, home, privacy, website, company, consulting, technology, page, app, work, 服务, 关于, 隐私, 网站, 公司',
   'Nexora is an IT consulting and technology solutions provider. The website includes Home, About, Services, Support, Contact and Privacy pages. The Services page describes Nexora consulting and technology offerings. The About page introduces the company. The Privacy page explains how Nexora handles submitted information. The Support page lets you open a ticket, and the Contact page sends a direct message. Signed-in users also have an account area with their profile, tickets and the AI assistant. The website works in desktop and mobile browsers; the assistant opens as a full-screen overlay on small screens.',
   'product_documentation', 'src/pages, README.md', 'v18', 'published', 'approved', 50,
   datetime('now'), datetime('now'), datetime('now')),

  ('privacy-and-data', 'Privacy, data storage and account data requests',
   'privacy',
   'privacy, data, storage, delete, conversation, message, personal, security, 隐私, 数据, 删除, 安全',
   'Nexora stores the account details you register with, your support tickets and replies, contact messages and your AI conversations. AI conversations and messages belong to your account and can only be read by you; deleting a conversation removes its messages. Operational AI telemetry keeps request status, latency, token counts and error category without conversation text, and administrators only see masked user references. Provider API keys are stored encrypted and are never shown in plain text. For a copy of your data, correction or deletion of your account, submit a support ticket from the Support page so the request can be verified by a human. Do not send passwords, one-time codes or full payment card numbers in chat or tickets.',
   'product_documentation', 'docs/NEXORA_AI_ADMIN_OPERATIONS_REPORT.md', 'v18', 'published', 'approved', 55,
   datetime('now'), datetime('now'), datetime('now')),

  ('admin-console-overview', 'Owner and administrator console overview',
   'admin',
   'admin, owner, administrator, console, dashboard, audit, permission, impersonation, provider, model, routing, logs, statistics, knowledge, 管理员, 后台, 权限, 审计',
   'The admin console lives at /admin and uses its own sign-in. Owners can manage administrators, permissions, email domains, tickets, audit history and the AI management workspace. Ordinary administrators only receive explicitly granted permissions and can never reach owner-only pages such as the AI workspace. The AI workspace covers providers, models, routing, API keys, request logs, usage statistics, user quotas, token debt and the support knowledge base. Provider API keys are masked in every response. All administrative writes require CSRF and are recorded in the audit log. Impersonation sessions are restricted and cannot reach owner-only endpoints.',
   'product_documentation', 'README.md / Admin console', 'v18', 'published', 'approved', 60,
   datetime('now'), datetime('now'), datetime('now'));

-- Deterministic business-scope rules (owner can add/disable more in the console)
INSERT OR IGNORE INTO ai_scope_rules (kind, pattern, label) VALUES
  ('allow_keyword', 'nexora', 'Product name'),
  ('allow_keyword', 'ai chat', 'AI assistant'),
  ('allow_keyword', 'ai assistant', 'AI assistant'),
  ('allow_keyword', 'account', 'Account'),
  ('allow_keyword', 'login', 'Sign-in'),
  ('allow_keyword', 'sign in', 'Sign-in'),
  ('allow_keyword', 'password', 'Password'),
  ('allow_keyword', 'email', 'Email'),
  ('allow_keyword', 'verification', 'Verification'),
  ('allow_keyword', 'ticket', 'Support ticket'),
  ('allow_keyword', 'support', 'Support'),
  ('allow_keyword', 'quota', 'AI quota'),
  ('allow_keyword', 'token', 'AI tokens'),
  ('allow_keyword', 'streaming', 'AI streaming'),
  ('allow_keyword', 'subscription', 'Billing'),
  ('allow_keyword', 'refund', 'Billing'),
  ('allow_keyword', 'privacy', 'Privacy'),
  ('allow_keyword', '服务', '服务'),
  ('allow_keyword', '账户', '账户'),
  ('allow_keyword', '账号', '账号'),
  ('allow_keyword', '登录', '登录'),
  ('allow_keyword', '注册', '注册'),
  ('allow_keyword', '密码', '密码'),
  ('allow_keyword', '邮箱', '邮箱'),
  ('allow_keyword', '工单', '工单'),
  ('allow_keyword', '客服', '客服'),
  ('allow_keyword', '额度', '额度'),
  ('allow_keyword', '帮助', '帮助'),
  ('off_topic_keyword', 'write a poem', 'Creative writing'),
  ('off_topic_keyword', 'write an essay', 'Creative writing'),
  ('off_topic_keyword', 'homework', 'Homework'),
  ('off_topic_keyword', 'solve this equation', 'Math'),
  ('off_topic_keyword', 'calculus', 'Math'),
  ('off_topic_keyword', 'tell me a joke', 'Entertainment'),
  ('off_topic_keyword', 'movie recommendation', 'Entertainment'),
  ('off_topic_keyword', 'history of', 'General history'),
  ('off_topic_keyword', 'president', 'Politics'),
  ('off_topic_keyword', 'election', 'Politics'),
  ('off_topic_keyword', '写诗', '无关创作'),
  ('off_topic_keyword', '作文', '无关创作'),
  ('off_topic_keyword', '数学题', '数学作业'),
  ('off_topic_keyword', '讲个笑话', '娱乐'),
  ('off_topic_keyword', '政治', '政治'),
  ('off_topic_keyword', '历史', '历史'),
  ('handoff_keyword', 'refund', 'Payment'),
  ('handoff_keyword', 'billing', 'Payment'),
  ('handoff_keyword', 'chargeback', 'Payment'),
  ('handoff_keyword', 'payment', 'Payment'),
  ('handoff_keyword', 'delete my account', 'Account deletion'),
  ('handoff_keyword', 'data breach', 'Security'),
  ('handoff_keyword', 'hacked', 'Security'),
  ('handoff_keyword', 'lawyer', 'Legal'),
  ('handoff_keyword', 'complaint', 'Complaint'),
  ('handoff_keyword', 'human agent', 'Human handoff'),
  ('handoff_keyword', 'speak to a person', 'Human handoff'),
  ('handoff_keyword', '退款', '支付'),
  ('handoff_keyword', '扣费', '支付'),
  ('handoff_keyword', '支付', '支付'),
  ('handoff_keyword', '人工客服', '人工服务'),
  ('handoff_keyword', '转人工', '人工服务'),
  ('handoff_keyword', '投诉', '投诉'),
  ('handoff_keyword', '删除账号', '账号删除'),
  ('handoff_keyword', '泄露', '数据安全');
