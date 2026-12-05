import express from "express";
import cors from "cors";
import { config } from "./config.js";
import contactRoutes from "./routes/contact.js";
import adminRoutes from "./routes/admin.js";
import healthRoutes from "./routes/health.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";

export function createApp() {
  const app = express();

  // Behind the InstaBox HTTPS proxy the client IP arrives in X-Forwarded-For.
  // Trusting exactly one hop keeps req.ip meaningful for rate limiting.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  // --- CORS: strict allow-list, no wildcard ---
  app.use(
    cors({
      origin(origin, callback) {
        // No Origin header: curl, server-to-server, health checks.
        if (!origin) return callback(null, true);
        const normalized = origin.replace(/\/+$/, "");
        if (config.allowedOrigins.includes(normalized)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      methods: ["GET", "POST", "PATCH", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      maxAge: 86400,
    })
  );

  app.use(express.json({ limit: config.bodyLimit }));

  // --- Routes ---
  app.use(healthRoutes); // GET /health
  app.use("/api/contact", contactRoutes); // GET /api/contact/token, POST /api/contact
  app.use("/api/admin", adminRoutes); // protected

  // --- 404 + error handling last ---
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
