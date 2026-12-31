/**
 * Coherent cached view of AI configuration used by the Gateway.
 *
 * ProviderManager and ModelManager both read the same snapshot so a single
 * request cannot see half of an admin update. Any write through the AI admin
 * repository eagerly invalidates this cache.
 */

import * as repo from "../repositories/aiAdmin.js";
import { getCachedGatewaySnapshot } from "./configCache.js";

function loadSnapshot() {
  const providers = repo.listProviders();
  const secretsByProvider = new Map();
  for (const provider of providers) {
    const secret = repo.activeSecretForProvider(provider.id);
    if (secret) secretsByProvider.set(provider.id, secret);
  }
  return {
    providers,
    secretsByProvider,
    models: repo.listModels(),
    settingsRows: repo.getSettingsRows(),
    policy: repo.getDefaultPolicy(),
  };
}

export function getGatewaySnapshot() {
  return getCachedGatewaySnapshot(loadSnapshot);
}
