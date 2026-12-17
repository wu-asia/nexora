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
import {
  accountMe,
  clearAccountCsrfToken,
  logoutAccount,
  setAccountCsrfToken,
  type AccountUser,
} from "../api/account";

/**
 * Signed-in account state for the public site.
 *
 * On mount the provider asks the server who is signed in (GET /api/auth/me).
 * The cookie is HttpOnly so the browser cannot read it; a 401 simply means
 * guest. Nothing is cached beyond this tab's lifetime, so a suspension or a
 * password reset elsewhere takes effect on the next refresh.
 */

type AccountStatus = "loading" | "authenticated" | "guest";

interface AccountContextValue {
  user: AccountUser | null;
  status: AccountStatus;
  /** Called after a successful login: stores the CSRF token + user. */
  setSession: (user: AccountUser, csrfToken?: string) => void;
  updateUser: (user: AccountUser) => void;
  refresh: () => Promise<AccountUser | null>;
  logout: () => Promise<void>;
}

const AccountContext = createContext<AccountContextValue | null>(null);

export function AccountProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AccountUser | null>(null);
  const [status, setStatus] = useState<AccountStatus>("loading");
  const mountedRef = useRef(true);

  const refresh = useCallback(async (): Promise<AccountUser | null> => {
    const result = await accountMe();
    if (!mountedRef.current) return null;
    if (result.ok) {
      setUser(result.user);
      setStatus("authenticated");
      return result.user;
    }
    if (result.code === "unauthorized") {
      setUser(null);
      setStatus("guest");
      return null;
    }
    // Network failure: treat as guest for this render, keep any stored CSRF.
    setUser(null);
    setStatus("guest");
    return null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    return () => {
      mountedRef.current = false;
    };
  }, [refresh]);

  const setSession = useCallback((nextUser: AccountUser, csrfToken?: string) => {
    if (csrfToken !== undefined) setAccountCsrfToken(csrfToken);
    setUser(nextUser);
    setStatus("authenticated");
  }, []);

  const updateUser = useCallback((nextUser: AccountUser) => {
    setUser(nextUser);
  }, []);

  const logout = useCallback(async () => {
    await logoutAccount();
    clearAccountCsrfToken();
    setUser(null);
    setStatus("guest");
  }, []);

  const value = useMemo<AccountContextValue>(
    () => ({ user, status, setSession, updateUser, refresh, logout }),
    [user, status, setSession, updateUser, refresh, logout]
  );

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export function useAccount(): AccountContextValue {
  const context = useContext(AccountContext);
  if (!context) {
    throw new Error("useAccount must be used inside AccountProvider");
  }
  return context;
}

/**
 * Reads the account state when a provider exists, otherwise returns null.
 * Lets a page such as Contact render safely in isolation (guest preview/tests)
 * while still redirecting signed-in visitors when mounted inside the app.
 */
export function useOptionalAccount(): AccountContextValue | null {
  return useContext(AccountContext);
}
