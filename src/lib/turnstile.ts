/**
 * Cloudflare Turnstile loader helpers (SPA).
 *
 * The widget already exists on the Cloudflare dashboard; this module only
 * loads the public client script and drives the explicit-render API. The
 * Secret Key never touches the frontend — only this public Site Key does.
 *
 * Per Cloudflare's guidance, tokens are single-use: after every submission
 * attempt the page must reset the widget before the user can try again. Each
 * surface keeps its own widget id (the React component owns it).
 */

export const TURNSTILE_SITE_KEY: string =
  (import.meta.env.VITE_TURNSTILE_SITE_KEY ?? "0x4AAAAAAHMdPK6j01wrH0Q4")
    .toString()
    .trim();

export const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileRenderParams {
  sitekey: string;
  action?: string;
  callback?: (token: string) => void;
  "error-callback"?: (code: string | undefined) => boolean | void;
  "expired-callback"?: () => void;
  "timeout-callback"?: () => void;
  theme?: "light" | "dark" | "auto";
  retry?: "auto" | "never";
  "retry-interval"?: number;
  "refresh-expired"?: "auto" | "manual" | "never";
}

interface TurnstileApi {
  render: (container: HTMLElement | string, params: TurnstileRenderParams) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
  getResponse: (widgetId?: string) => string;
  isExpired: (widgetId?: string) => boolean;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export type { TurnstileApi, TurnstileRenderParams };

let scriptPromise: Promise<void> | null = null;

/** Loads the Turnstile script exactly once per page and resolves when ready. */
export function loadTurnstile(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_URL}"]`
    );
    const script = existing ?? document.createElement("script");

    const onLoad = () => {
      // The API object appears synchronously with the explicit render mode.
      if (window.turnstile) resolve();
      else reject(new Error("turnstile_api_missing"));
    };
    const onError = () => {
      scriptPromise = null; // allow a later retry
      reject(new Error("turnstile_script_failed"));
    };

    if (!existing) {
      script.src = TURNSTILE_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.addEventListener("load", onLoad);
      script.addEventListener("error", onError);
      document.head.appendChild(script);
    } else {
      script.addEventListener("load", onLoad);
      script.addEventListener("error", onError);
      if (window.turnstile) resolve();
    }
  });

  return scriptPromise;
}

export function getTurnstile(): TurnstileApi | null {
  return typeof window === "undefined" ? null : (window.turnstile ?? null);
}

export function resetTurnstileWidget(widgetId: string | null | undefined): void {
  if (!widgetId) return;
  try {
    getTurnstile()?.reset(widgetId);
  } catch {
    /* the widget may already be gone; a fresh render happens on retry */
  }
}

export function removeTurnstileWidget(widgetId: string | null | undefined): void {
  if (!widgetId) return;
  try {
    getTurnstile()?.remove(widgetId);
  } catch {
    /* ignore double removals */
  }
}
