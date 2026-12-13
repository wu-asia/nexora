import express from "express";
import { config } from "./config/index.js";
import {
  corsMiddleware,
  securityHeaders,
  requireJsonBody,
} from "./middleware/cors.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import healthController from "./controllers/health.js";
import contactRoutes from "./routes/contact.js";
import feedbackRoutes from "./routes/feedback.js";
import adminRoutes from "./routes/admin.js";
import adminAuthRoutes from "./routes/adminAuth.js";
import adminConsoleRoutes from "./routes/adminConsole.js";
import authRoutes from "./routes/auth.js";
import { ensureOwnerSeed } from "./services/adminAuth.js";

/**
 * Builds the Express application. Kept free of side effects (no listen, no
 * file writes) so tests can mount it on an ephemeral port.
 */
export function createApp() {
  // Idempotent: the configured owner address is inserted once, never taken
  // from a request. No password is written to disk.
  ensureOwnerSeed();

  const app = express();

  // Behind the InstaBox HTTPS proxy the client IP arrives in X-Forwarded-For.
  // Trusting exactly one hop keeps req.ip meaningful for rate limiting.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.set("etag", false);

  // --- Cross-cutting headers ---
  app.use(securityHeaders);
  app.use(corsMiddleware());

  // --- Body parsing ---
  // The limit is deliberately small: feedback text is capped at 5 000 chars,
  // so 64 kB of JSON is already generous.
  app.use(express.json({ limit: config.bodyLimit }));
  app.use(requireJsonBody);

  // --- Health ---
  app.use(healthController);

  // --- Existing contact form (kept for backward compatibility) ---
  app.use("/api/contact", contactRoutes);

  // --- Feedback & support centre (visitor side) ---
  app.use("/api/feedback", feedbackRoutes);

  // --- Email verification (Resend-backed) ---
  app.use("/api/auth", authRoutes);

  // --- Admin console authentication (cookies + CSRF) ---
  app.use("/api/admin/auth", adminAuthRoutes);

  // --- Admin console API (session + role guards) ---
  app.use("/api/admin/console", adminConsoleRoutes);

  // --- Admin API (legacy bearer-token routes, unchanged) ---
  app.use("/api/admin", adminRoutes);

  // --- 404 + error handling last ---
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
