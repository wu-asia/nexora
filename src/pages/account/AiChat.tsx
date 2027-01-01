import { Loader2, MessageSquare } from "lucide-react";
import { Link } from "react-router-dom";
import SEO from "../../components/SEO";
import { useAiChatDock } from "../../components/ai/AiChatDock";
import { useAccount } from "../../context/AccountContext";

const MAX_MESSAGE_CHARS_HINT = "Markdown supported in replies.";

/**
 * Section 13: the AI customer service moved from this standalone page into a
 * right-hand fixed panel available on every public page. This route remains
 * as the discoverable entry point — it just opens the panel.
 *
 * The real permission check lives on the server (`/api/ai`): only a
 * signed-in, active, email-verified account can call any of these endpoints.
 */
export default function AiChat() {
  const { user, status } = useAccount();
  const { openPanel } = useAiChatDock();

  return (
    <>
      <SEO title="Nexora AI" description="AI-powered assistance for registered Nexora users." path="/ai-chat" />
      <div className="pt-16 md:pt-18">
        <section className="bg-slate-50 py-16">
          <div className="container-mw container-px">
            <div className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
              <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <MessageSquare className="h-6 w-6" />
              </span>
              <h1 className="mt-5 text-2xl font-bold text-slate-900">Nexora AI customer service</h1>

              {status === "loading" ? (
                <p role="status" className="mt-3 flex items-center justify-center gap-2 text-sm text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" /> Checking your session...
                </p>
              ) : status !== "authenticated" || !user ? (
                <>
                  <p className="mt-3 text-sm leading-relaxed text-slate-600">
                    The AI assistant is available to registered users with a verified email address.
                    Sign in, or create an account first — it only takes a moment.
                  </p>
                  <div className="mt-6 flex flex-wrap justify-center gap-3">
                    <Link to="/login" className="btn-primary !py-2.5">Sign in</Link>
                    <Link to="/register" className="btn-secondary !py-2.5">Create account</Link>
                  </div>
                </>
              ) : !user.emailVerified ? (
                <>
                  <p className="mt-3 text-sm leading-relaxed text-slate-600">
                    Your account {user.email} still needs email verification. Once verified, the AI
                    assistant will be available immediately.
                  </p>
                  <div className="mt-6 flex flex-wrap justify-center gap-3">
                    <Link to="/verify-email" className="btn-primary !py-2.5">Verify email</Link>
                    <Link to="/account" className="btn-secondary !py-2.5">Back to my account</Link>
                  </div>
                </>
              ) : (
                <>
                  <p className="mt-3 text-sm leading-relaxed text-slate-600">
                    The AI assistant now lives in a chat panel on the right side of every page.
                    Open it and your conversation stays with you while you browse.
                  </p>
                  <p className="mt-2 text-xs text-slate-400">
                    Replies arrive as one message (no streaming). {MAX_MESSAGE_CHARS_HINT}
                  </p>
                  <div className="mt-6">
                    <button
                      type="button"
                      onClick={openPanel}
                      className="btn-primary !py-2.5"
                    >
                      Open AI chat panel
                    </button>
                  </div>
                </>
              )}

              <p className="mt-6 text-xs text-slate-400">
                Access is enforced server-side; hiding this page's button would not grant access.
              </p>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
