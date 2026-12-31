import { config } from "./config/index.js";
import { createApp } from "./app.js";
import { getDb, closeDb, LATEST_VERSION } from "./database/index.js";
import {
  recoverStalePendingChatTurns,
  logRecoverySummary,
} from "./ai/chatRecovery.js";

// Open the database (and run pending migrations) before accepting traffic,
// so a broken schema fails at boot rather than on the first request.
try {
  getDb();
} catch (error) {
  console.error(`[nexora-api] startup failed: ${error.message}`);
  process.exit(1);
}

// Finalize chat turns orphaned by a previous process kill (pending assistant
// messages + reserved quota). Runs BEFORE the server listens, so nothing of
// this process is in flight and no concurrent request can be misjudged. A
// recovery failure must not block the service: the transaction has rolled
// back, the rows stay as they were, and the next boot retries.
try {
  logRecoverySummary(recoverStalePendingChatTurns());
} catch (error) {
  console.error(`[ai-recovery] startup recovery failed (will retry next boot): ${error.message}`);
}

const app = createApp();

// InstaBox's port proxy reaches the container over the network, so bind
// 0.0.0.0 and read the port from the environment.
const server = app.listen(config.port, "0.0.0.0", () => {
  const lines = [
    `[nexora-api] listening on http://0.0.0.0:${config.port}`,
    `[nexora-api] env=${config.isProduction ? "production" : "development"} schema=v${LATEST_VERSION} db=${config.dbPath}`,
    `[nexora-api] cors allow-list: ${config.allowedOrigins.join(", ")}`,
    `[nexora-api] legacy contact-message token (non-console): ${
      config.legacyAdminTokenEnabled ? "enabled" : "disabled"
    }`,
  ];
  console.log(lines.join("\n"));
});

// A paused sandbox wakes on the first request (~45 s); give that resume room.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;
server.requestTimeout = 120_000;

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[nexora-api] ${signal} received, shutting down`);

  server.close(() => {
    closeDb();
    process.exit(0);
  });
  // Do not hang forever on stuck keep-alive sockets.
  setTimeout(() => process.exit(1), 10_000).unref();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => shutdown(signal));
}

// Last-resort guard: log and exit rather than continue in an unknown state.
process.on("unhandledRejection", (reason) => {
  console.error("[nexora-api] unhandled rejection", reason);
});
process.on("uncaughtException", (error) => {
  console.error("[nexora-api] uncaught exception", error);
  shutdown("uncaughtException");
});
