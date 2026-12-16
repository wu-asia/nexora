import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "./App";

// ScrollToTop calls window.scrollTo, which jsdom does not implement.
beforeAll(() => {
  Object.defineProperty(window, "scrollTo", {
    writable: true,
    configurable: true,
    value: () => {},
  });
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>
  );
}

/** Links whose destination is exactly `to` (used to count entry points). */
function linksTo(to: string) {
  return screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("href") === to);
}

describe("public entry points", () => {
  it("puts feedback, ticket and staff entries on the home page", () => {
    renderAt("/");

    // Home section heading
    expect(
      screen.getByRole("heading", { name: /Need help/ })
    ).toBeInTheDocument();

    // nav + hero + section + footer (Company column, bottom bar)
    expect(linksTo("/support").length).toBeGreaterThanOrEqual(4);
    expect(linksTo("/ticket").length).toBeGreaterThanOrEqual(3);

    // Staff entry lives in the footer and points at the guarded console route
    const staff = linksTo("/admin");
    expect(staff).toHaveLength(1);
    expect(staff[0]).toHaveTextContent(/staff sign-in/i);
  });

  it("offers both submit and lookup entries on the support page", () => {
    renderAt("/support");

    expect(screen.getByRole("heading", { name: /Create a ticket/ })).toBeInTheDocument();

    const lookup = screen.getAllByRole("link", { name: /Track a ticket/ });
    expect(lookup.some((link) => link.getAttribute("href") === "/ticket")).toBe(true);

    // Jump link from the hero down to the form
    expect(
      screen.getAllByRole("link").some((link) => link.getAttribute("href") === "#new-ticket")
    ).toBe(true);
  });

  it("serves the staff sign-in page with a way back to the site", () => {
    renderAt("/admin/login");

    expect(screen.getByRole("heading", { name: /Support admin console/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Back to the website/ })).toHaveAttribute("href", "/");
  });

  it("keeps unknown routes on the styled 404 with a way home", () => {
    renderAt("/this-page-does-not-exist");

    expect(screen.getByText("Page not found.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to home/i })).toHaveAttribute("href", "/");
  });
});
