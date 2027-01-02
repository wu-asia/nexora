// Read-only production DB inspection (runs ON the LXI host via node:sqlite).
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync("/workspace/apps/nexora-data/nexora.db", { readOnly: true });
const q = (sql) => JSON.stringify(db.prepare(sql).all());

console.log("ai_settings keys:", q(
  "SELECT key, value, value_type, updated_at FROM ai_settings ORDER BY key"
));
console.log("policies:", q(
  "SELECT mode, COUNT(*) n FROM ai_user_quota_policies GROUP BY mode"
));
console.log("buckets:", q(
  "SELECT quota_day, COUNT(*) n, MIN(allowance_tokens) mn, MAX(allowance_tokens) mx FROM ai_token_daily_buckets GROUP BY quota_day ORDER BY quota_day DESC LIMIT 3"
));
db.close();
