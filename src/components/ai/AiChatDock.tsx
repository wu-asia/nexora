import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Bot } from "lucide-react";
import AiChatPanel from "./AiChatPanel";
import { useAccount } from "../../context/AccountContext";

interface AiChatDockValue {
  openPanel: () => void;
  closePanel: () => void;
}

const AiChatDockContext = createContext<AiChatDockValue>({
  openPanel: () => {},
  closePanel: () => {},
});

/** Access the panel opener from anywhere inside the public shell. */
export function useAiChatDock(): AiChatDockValue {
  return useContext(AiChatDockContext);
}

/**
 * Single AI customer-service entry point for the public shell.
 *
 * - One circular floating launcher at the bottom-right; the navbar has no
 *   duplicate AI Chat link.
 * - The panel is portaled to `document.body` on its own overlay layer above
 *   the fixed navbar (z-50 navbar, z-[60] chat overlay), so a mobile
 *   `transform`/`overflow` ancestor or the navbar can never cover its close
 *   button. Body scroll is locked only while open and restored on close.
 * - Lazily mounts the panel on first open, then keeps it mounted across
 *   open/close toggles so conversations, messages, drafts and in-flight SSE
 *   requests survive. On logout (or a confirmed session change) it closes
 *   and UNMOUNTS the panel, cancelling in-flight requests and clearing UI
 *   state without touching persisted server conversations.
 */
export default function AiChatDock({ children }: { children: ReactNode }) {
  const { user, status } = useAccount();
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const identity = status === "authenticated" && user ? user.id : null;
  const previousIdentityRef = useRef<number | null | undefined>(undefined);

  const openPanel = useCallback(() => {
    setEverOpened(true);
    setOpen(true);
  }, []);
  const closePanel = useCallback(() => setOpen(false), []);

  // Logout or an authenticated-user change tears down the panel and all of
  // its transient UI state. Initial "loading" -> "guest" is not a logout.
  useEffect(() => {
    const previous = previousIdentityRef.current;
    previousIdentityRef.current = identity;
    if (previous === undefined) return;
    if (previous !== identity) {
      setOpen(false);
      setEverOpened(false);
    }
  }, [identity]);

  // Lock background scrolling only while the overlay is open, and restore
  // the exact prior style on close/unmount (including mobile keyboard resize).
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  const value = useMemo(() => ({ openPanel, closePanel }), [openPanel, closePanel]);

  return (
    <AiChatDockContext.Provider value={value}>
      {children}
      {everOpened &&
        typeof document !== "undefined" &&
        createPortal(
          <AiChatPanel
            key={`user-${identity ?? "guest"}`}
            open={open}
            onClose={closePanel}
          />,
          document.body
        )}
      {!open && (
        <button
          type="button"
          onClick={openPanel}
          aria-label="Open Nexora AI chat"
          aria-haspopup="dialog"
          className="fixed bottom-5 right-5 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-brand-600 text-white shadow-lg shadow-brand-600/30 transition hover:bg-brand-700 hover:scale-105 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2"
        >
          <Bot className="h-6 w-6" />
        </button>
      )}
    </AiChatDockContext.Provider>
  );
}
