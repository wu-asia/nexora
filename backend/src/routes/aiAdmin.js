/**
 * AI Admin API routes — mounted at /api/admin/console/ai.
 *
 * Inherits the entire Admin Console middleware chain from adminConsole.js:
 *   requireAdminSession → requirePasswordCurrent → applyImpersonation
 *   → requireImpersonationWritable → requireAdminCsrf (writes)
 *
 * Every route additionally requires requireOwner and the matching owner-only
 * capability, so ordinary Admins and impersonation sessions always get 403.
 * No separate administrator authentication mechanism is introduced.
 */

import express from "express";
import { requireOwner, requirePermission } from "../middleware/adminRoles.js";
import { audit } from "../services/audit.js";
import { AppError } from "../utils/errors.js";
import * as ai from "../services/aiAdmin.js";
import supportAdminRoutes from "./aiSupportAdmin.js";

const router = express.Router();

const ownerProvider = [requireOwner, requirePermission("ai.providers.manage")];
const ownerModel = [requireOwner, requirePermission("ai.models.manage")];
const ownerSettings = [requireOwner, requirePermission("ai.settings.manage")];
const ownerLogs = [requireOwner, requirePermission("ai.logs.view")];
const ownerUsage = [requireOwner, requirePermission("ai.usage.view")];

function parseId(raw) {
  const id = Number.parseInt(raw, 10);
  if (!Number.isInteger(id) || id < 1 || String(id) !== String(raw)) {
    throw new AppError("not_found", { status: 404, message: "AI resource not found." });
  }
  return id;
}

// --- Providers -------------------------------------------------------------

router.get("/providers", ...ownerProvider, (_req, res, next) => {
  try {
    return res.json(ai.listProviders());
  } catch (error) {
    return next(error);
  }
});

router.post("/providers", ...ownerProvider, async (req, res, next) => {
  try {
    const result = await ai.createProvider(req.body);
    audit(req, "ai_provider_created", {
      targetType: "ai_provider",
      targetId: result.provider.id,
      detail: {
        name: result.provider.name,
        provider_type: result.provider.provider_type,
        protocol: result.provider.protocol,
        base_url: result.provider.base_url,
        enabled: result.provider.enabled,
      },
    });
    return res.status(201).json(result);
  } catch (error) {
    return next(error);
  }
});

router.put("/providers/:id", ...ownerProvider, async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = await ai.updateProvider(id, req.body);
    audit(req, "ai_provider_updated", {
      targetType: "ai_provider",
      targetId: id,
      detail: {
        name: result.provider.name,
        enabled: result.provider.enabled,
        protocol: result.provider.protocol,
        base_url: result.provider.base_url,
      },
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.delete("/providers/:id", ...ownerProvider, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const existing = ai.listProviders().providers.find((p) => p.id === id);
    const result = ai.deleteProvider(id);
    audit(req, "ai_provider_deleted", {
      targetType: "ai_provider",
      targetId: id,
      detail: { name: existing?.name ?? null },
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.post("/providers/:id/secret", ...ownerProvider, async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = ai.setProviderSecret(id, req.body);
    audit(req, "ai_provider_secret_updated", {
      targetType: "ai_provider",
      targetId: id,
      detail: {
        key_hint: result.secret.key_hint,
        secret_version: result.secret.secret_version,
        algorithm: result.secret.algorithm,
      },
    });
    res.set("Cache-Control", "no-store");
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.delete("/providers/:id/secret", ...ownerProvider, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = ai.deleteProviderSecret(id);
    audit(req, "ai_provider_secret_deleted", {
      targetType: "ai_provider",
      targetId: id,
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.post("/providers/:id/test", ...ownerProvider, async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = await ai.testProvider(id);
    audit(req, "ai_provider_tested", {
      targetType: "ai_provider",
      targetId: id,
      detail: {
        reachable: result.reachable,
        http_status: result.http_status,
        health_status: result.health_status,
      },
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

// --- Models ----------------------------------------------------------------

router.get("/models", ...ownerModel, (req, res, next) => {
  try {
    return res.json(ai.listModels(req.query));
  } catch (error) {
    return next(error);
  }
});

router.post("/models", ...ownerModel, (req, res, next) => {
  try {
    const result = ai.createModel(req.body);
    audit(req, "ai_model_created", {
      targetType: "ai_model",
      targetId: result.model.id,
      detail: {
        model_id: result.model.model_id,
        provider_id: result.model.provider_id,
        enabled: result.model.enabled,
      },
    });
    return res.status(201).json(result);
  } catch (error) {
    return next(error);
  }
});

router.put("/models/:id", ...ownerModel, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = ai.updateModel(id, req.body);
    audit(req, "ai_model_updated", {
      targetType: "ai_model",
      targetId: id,
      detail: {
        model_id: result.model.model_id,
        enabled: result.model.enabled,
      },
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.delete("/models/:id", ...ownerModel, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = ai.deleteModel(id);
    audit(req, "ai_model_deleted", {
      targetType: "ai_model",
      targetId: id,
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.post("/models/:id/test", ...ownerModel, async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = await ai.testModel(id);
    audit(req, "ai_model_tested", {
      targetType: "ai_model",
      targetId: id,
      detail: {
        reachable: result.reachable,
        model_available: result.model_available,
        http_status: result.http_status,
      },
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

// --- Scheduling settings ---------------------------------------------------

router.get("/settings", ...ownerSettings, (_req, res, next) => {
  try {
    return res.json(ai.getSettings());
  } catch (error) {
    return next(error);
  }
});

router.put("/settings", ...ownerSettings, (req, res, next) => {
  try {
    const result = ai.updateSettings(req.body, req.admin?.id);
    const { changes } = result;

    if (Object.prototype.hasOwnProperty.call(changes, "chat_enabled")) {
      audit(req, changes.chat_enabled.after ? "ai_global_enabled" : "ai_global_disabled", {
        targetType: "ai_settings",
        targetId: "chat_enabled",
        detail: changes.chat_enabled,
      });
    }
    if (Object.prototype.hasOwnProperty.call(changes, "default_model_id")) {
      audit(req, "ai_default_model_changed", {
        targetType: "ai_settings",
        targetId: "default_model_id",
        detail: changes.default_model_id,
      });
    }
    if (Object.prototype.hasOwnProperty.call(changes, "fallback_model_id")) {
      audit(req, "ai_fallback_model_changed", {
        targetType: "ai_settings",
        targetId: "fallback_model_id",
        detail: changes.fallback_model_id,
      });
    }
    const otherChanges = Object.fromEntries(
      Object.entries(changes).filter(
        ([key]) => !["chat_enabled", "default_model_id", "fallback_model_id"].includes(key)
      )
    );
    if (Object.keys(otherChanges).length > 0) {
      audit(req, "ai_settings_updated", {
        targetType: "ai_settings",
        targetId: "default",
        detail: otherChanges,
      });
    }
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

// --- Telemetry, statistics and health --------------------------------------

router.get("/logs", ...ownerLogs, (req, res, next) => {
  try {
    return res.json(ai.getLogs(req.query));
  } catch (error) {
    return next(error);
  }
});

router.get("/statistics", ...ownerUsage, (req, res, next) => {
  try {
    return res.json(ai.getStatistics(req.query));
  } catch (error) {
    return next(error);
  }
});

router.get("/health", ...ownerLogs, (req, res, next) => {
  try {
    return res.json(ai.getHealth(req.query));
  } catch (error) {
    return next(error);
  }
});

// --- Support knowledge, prompt, quota ledger (Owner only, Phase 20) --------
router.use(supportAdminRoutes);

// --- User quota management (Owner only) -----------------------------------

router.get("/users", ...ownerUsage, (req, res, next) => {
  try {
    return res.json(ai.getUserQuotas(req.query));
  } catch (error) {
    return next(error);
  }
});

router.get("/users/:id/quota", ...ownerUsage, (req, res, next) => {
  try {
    return res.json(ai.getUserQuotaDetail(req.params.id, req.query));
  } catch (error) {
    return next(error);
  }
});

router.post("/users/:id/quota-adjustments", ...ownerSettings, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = ai.adjustUserQuota(id, req.body, req.admin?.id);
    if (!result.idempotent_replay) {
      audit(req, "ai_user_quota_adjusted", {
        targetType: "ai_user_quota",
        targetId: id,
        detail: {
          field: result.adjustment.field,
          before_value: result.adjustment.before_value,
          after_value: result.adjustment.after_value,
          reason: result.adjustment.reason,
          idempotency_key: result.adjustment.idempotency_key,
        },
      });
    }
    res.set("Cache-Control", "no-store");
    return res.status(result.idempotent_replay ? 200 : 201).json(result);
  } catch (error) {
    return next(error);
  }
});

export default router;
