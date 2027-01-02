import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertCircle, Loader2, ShieldCheck } from "lucide-react";
import {
  TURNSTILE_SITE_KEY,
  getTurnstile,
  loadTurnstile,
  removeTurnstileWidget,
} from "../lib/turnstile";

export interface TurnstileHandle {
  /** Clears the current token server-side (tokens are single-use). */
  reset: () => void;
  /** The current token, or "" before the challenge completes. */
  getToken: () => string;
}

interface TurnstileWidgetProps {
  /** Per-endpoint action; must match the backend handler's expected action. */
  action: string;
  onToken?: (token: string) => void;
  onExpire?: () => void;
  onError?: (message: string) => void;
  /** Optional caption shown under the widget. */
  caption?: ReactNode;
}

interface WidgetState {
  status: "loading" | "ready" | "error";
  message?: string;
}

/**
 * One Turnstile widget instance for one form surface.
 *
 * - renders explicitly after the api.js script loads;
 * - keeps its own widget id, per Cloudflare's SPA guidance;
 * - hands the token to the parent via onToken as soon as it is issued;
 * - exposes reset() so the parent clears the single-use token after every
 *   submission attempt (success or failure) before allowing a retry.
 */
const TurnstileWidget = forwardRef<TurnstileHandle, TurnstileWidgetProps>(
  function TurnstileWidget({ action, onToken, onExpire, onError, caption }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const widgetIdRef = useRef<string | null>(null);
    const tokenRef = useRef("");
    const [state, setState] = useState<WidgetState>({ status: "loading" });

    useImperativeHandle(ref, () => ({
      reset: () => {
        tokenRef.current = "";
        const turnstile = getTurnstile();
        if (widgetIdRef.current && turnstile) {
          try {
            turnstile.reset(widgetIdRef.current);
          } catch {
            /* removed or not yet interactive — a re-render will recover */
          }
        }
      },
      getToken: () => tokenRef.current,
    }));

    useEffect(() => {
      let cancelled = false;

      async function render() {
        try {
          await loadTurnstile();
        } catch {
          if (!cancelled) {
            setState({
              status: "error",
              message:
                "Could not load the human verification component. Check your connection and retry.",
            });
            onError?.("turnstile_script_failed");
            return;
          }
          return;
        }
        if (cancelled || !containerRef.current) return;
        const turnstile = getTurnstile();
        if (!turnstile) {
          setState({ status: "error", message: "Human verification is unavailable." });
          return;
        }
        // Avoid double-rendering under React strict mode double-invocation.
        if (widgetIdRef.current) {
          try {
            turnstile.remove(widgetIdRef.current);
          } catch {
            /* ignore */
          }
          widgetIdRef.current = null;
        }
        widgetIdRef.current = turnstile.render(containerRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action,
          retry: "auto",
          "refresh-expired": "auto",
          callback: (token) => {
            tokenRef.current = token;
            setState({ status: "ready" });
            onToken?.(token);
          },
          "expired-callback": () => {
            tokenRef.current = "";
            onExpire?.();
          },
          "error-callback": (code) => {
            tokenRef.current = "";
            setState({
              status: "error",
              message:
                "Human verification failed to load. Wait a moment and retry, or reload the page.",
            });
            onError?.(code ?? "unknown");
            // Returning true tells Turnstile we handled the error; automatic
            // retry may still replace the widget state.
            return true;
          },
        });
        setState({ status: "loading", message: "Preparing verification…" });
      }

      void render();

      return () => {
        cancelled = true;
        removeTurnstileWidget(widgetIdRef.current);
        widgetIdRef.current = null;
        tokenRef.current = "";
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [action]);

    return (
      <div data-testid="turnstile-widget" className="space-y-2">
        <div ref={containerRef} />
        {state.status === "loading" && (
          <p
            role="status"
            data-testid="turnstile-loading"
            className="flex items-center gap-2 text-xs text-slate-500"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {state.message ?? "Loading human verification…"}
          </p>
        )}
        {state.status === "error" && (
          <p
            role="alert"
            data-testid="turnstile-error"
            className="flex items-start gap-1.5 text-xs text-red-600"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
            <span>{state.message}</span>
          </p>
        )}
        {state.status === "ready" && caption && (
          <p className="flex items-start gap-1.5 text-xs text-slate-500">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-green-600" />
            <span>{caption}</span>
          </p>
        )}
      </div>
    );
  }
);

export default TurnstileWidget;
