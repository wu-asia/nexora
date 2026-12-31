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
import userAuthRoutes from "./routes/userAuth.js";
import userRoutes from "./routes/user.js";
import aiChatRoutes from "./routes/aiChat.js";

/**
 * Builds the Express application. Kept free of side effects (no listen, no
 * file writes, no account seeding) so tests can mount it on an ephemeral port.
 * The first Owner is created only through the explicit bootstrap CLI.
 */
export function createApp() {
  const app = express();

  // Behind the InstaBox HTTPS proxy the client IP arrives in X-Forwarded-For.
  // Trusting exactly one hop keeps req.ip meaningful for rate limiting.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.set("etag", false);

  // A reverse proxy in front of this app percent-encodes hyphens in proxied
  // paths (`-` -> `%2D`), which makes Express route matching miss hyphenated
  // endpoints such as `/api/auth/verify-email` and
  // `/api/admin/auth/change-password`. Decode only `%2D` in the path portion
  // before routing; query strings and req.originalUrl stay untouched.
  app.use((req, _res, next) => {
    if (typeof req.url === "string" && /%2d/i.test(req.url)) {
      const queryAt = req.url.indexOf("?");
      const pathname = queryAt === -1 ? req.url : req.url.slice(0, queryAt);
      const search = queryAt === -1 ? "" : req.url.slice(queryAt);
      req.url = pathname.replace(/%2d/gi, "-") + search;
    }
    return next();
  });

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

  // --- Registered user authentication (cookies + CSRF) ---
  app.use("/api/auth", userAuthRoutes);

  // --- Registered user account + personal tickets ---
  app.use("/api/user", userRoutes);

  // --- Registered-user AI chat (Phase 4: inherits the user auth system) ---
  app.use("/api/ai", aiChatRoutes);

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
