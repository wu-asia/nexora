import { config } from "./config.js";
import { createApp } from "./app.js";
import { getDb, closeDb } from "./db/index.js";

// Open the database (and run migrations) before accepting traffic,
// so a broken schema fails at boot rather than on the first request.
getDb();

const app = createApp();

// InstaBox's port proxy reaches the container over the network,
// so bind 0.0.0.0 and read the port from the environment.
const server = app.listen(config.port, "0.0.0.0", () => {
  console.log(
    `[nexora-api] listening on http://0.0.0.0:${config.port} ` +
      `(admin routes: ${config.adminEnabled ? "enabled" : "disabled"})`
  );
});

// The published URL wakes a paused machine; give slow resumes room.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;

function shutdown(signal) {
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
