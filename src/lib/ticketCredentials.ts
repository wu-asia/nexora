/**
 * Minimal, tab-scoped credential storage for the ticket lookup page.
 *
 * Only the two secrets needed to re-open a ticket are kept. Ticket contents,
 * messages and staff replies are always fetched from the server on load, so a
 * stale copy never sits in browser storage. `sessionStorage` (rather than
 * `localStorage`) means the pair disappears when the tab is closed.
 */

const STORAGE_KEY = "nexora.ticket.credentials.v1";

export interface TicketCredentials {
  reference: string;
  accessToken: string;
}

export function saveTicketCredentials(credentials: TicketCredentials): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(credentials));
  } catch {
    // Private browsing or a full quota must not break the user flow.
  }
}

export function loadTicketCredentials(): TicketCredentials | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as TicketCredentials).reference === "string" &&
      typeof (parsed as TicketCredentials).accessToken === "string" &&
      (parsed as TicketCredentials).reference.length > 0 &&
      (parsed as TicketCredentials).accessToken.length > 0
    ) {
      return {
        reference: (parsed as TicketCredentials).reference,
        accessToken: (parsed as TicketCredentials).accessToken,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearTicketCredentials(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to do — storage is best-effort.
  }
}
