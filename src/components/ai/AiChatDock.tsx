import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { Bot } from "lucide-react";
import AiChatPanel from "./AiChatPanel";

interface AiChatDockValue {
  openPanel: () => void;
}

const AiChatDockContext = createContext<AiChatDockValue>({ openPanel: () => {} });

/** Access the panel opener from anywhere inside the public shell. */
export function useAiChatDock(): AiChatDockValue {
  return useContext(AiChatDockContext);
}

/**
 * Global AI chat dock for the public shell (section 13).
 *
 * - Renders a floating launcher at the bottom-right of every public page.
 * - Lazily mounts the panel on first open, then keeps it mounted forever, so
 *   closing and reopening preserves conversations, messages, drafts and any
 *   in-flight request without refetching or remounting.
 * - The panel is `position: fixed` and overlays the page: no layout squeeze,
 *   no scroll jump, and background scroll is untouched.
 */
export default function AiChatDock({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);

  const openPanel = useCallback(() => {
    setEverOpened(true);
    setOpen(true);
  }, []);
  const closePanel = useCallback(() => setOpen(false), []);
  const value = useMemo(() => ({ openPanel }), [openPanel]);

  return (
    <AiChatDockContext.Provider value={value}>
      {children}
      {everOpened && <AiChatPanel open={open} onClose={closePanel} />}
      {!open && (
        <button
          type="button"
          onClick={openPanel}
          aria-label="Open Nexora AI chat"
          aria-haspopup="dialog"
          className="fixed bottom-5 right-5 z-30 flex items-center gap-2 rounded-full bg-brand-600 py-3 pl-4 pr-5 text-sm font-semibold text-white shadow-lg shadow-brand-600/30 transition hover:bg-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2"
        >
          <Bot className="h-5 w-5" />
          AI Chat
        </button>
      )}
    </AiChatDockContext.Provider>
  );
}
