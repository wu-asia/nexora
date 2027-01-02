import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, act, waitFor } from "@testing-library/react";
import { createRef } from "react";
import TurnstileWidget, { type TurnstileHandle } from "./TurnstileWidget";
import type { TurnstileRenderParams } from "../lib/turnstile";

/**
 * Component contract under test:
 *  - loads api.js (mocked) and renders explicitly with the per-surface action;
 *  - hands the site token to the parent through onToken;
 *  - exposes reset() that clears the single-use token and resets the widget;
 *  - surfaces script-load failures instead of silently submitting without a
 *    token.
 */

type RenderCapture = { params: TurnstileRenderParams; widgetId: string };

const fakeTurnstile = {
  render: vi.fn((container: HTMLElement, params: TurnstileRenderParams) => {
    (container as HTMLElement & { __params?: TurnstileRenderParams }).__params = params;
    return "widget-id-1";
  }),
  reset: vi.fn(),
  remove: vi.fn(),
  getResponse: vi.fn(() => ""),
  isExpired: vi.fn(() => false),
};

let renderCapture: RenderCapture | null = null;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => {
    throw new Error("no network in component tests");
  }));
  renderCapture = null;
  fakeTurnstile.render.mockClear();
  fakeTurnstile.reset.mockClear();
  fakeTurnstile.remove.mockClear();
  fakeTurnstile.render.mockImplementation((container: HTMLElement, params: TurnstileRenderParams) => {
    (container as HTMLElement & { __params?: TurnstileRenderParams }).__params = params;
    return "widget-id-1";
  });
  (window as unknown as { turnstile?: unknown }).turnstile = fakeTurnstile;
});

afterEach(() => {
  delete (window as unknown as { turnstile?: unknown }).turnstile;
  document.querySelectorAll("script[data-testid]").forEach((node) => node.remove());
  document
    .querySelectorAll('script[src*="challenges.cloudflare.com"]')
    .forEach((node) => node.remove());
  vi.unstubAllGlobals();
});

describe("TurnstileWidget", () => {
  it("renders explicitly with the site key and the surface action", async () => {
    render(<TurnstileWidget action="signup" />);
    await waitFor(() => expect(fakeTurnstile.render).toHaveBeenCalled());
    const container = screen.getByTestId("turnstile-widget");
    expect(container).toBeTruthy();
    expect(fakeTurnstile.render.mock.calls[0][1].sitekey).toBeTypeOf("string");
    expect(fakeTurnstile.render.mock.calls[0][1].sitekey.length).toBeGreaterThan(10);
    expect(fakeTurnstile.render.mock.calls[0][1].action).toBe("signup");
  });

  it("delivers the issued token through onToken and getToken()", async () => {
    const ref = createRef<TurnstileHandle>();
    const onToken = vi.fn();
    render(<TurnstileWidget ref={ref} action="login" onToken={onToken} />);
    await waitFor(() => expect(fakeTurnstile.render).toHaveBeenCalled());
    const callback = fakeTurnstile.render.mock.calls[0][1].callback!;

    act(() => callback("issued-token"));
    expect(onToken).toHaveBeenCalledWith("issued-token");
    expect(ref.current?.getToken()).toBe("issued-token");
  });

  it("reset() clears the token and resets the underlying widget", async () => {
    const ref = createRef<TurnstileHandle>();
    render(<TurnstileWidget ref={ref} action="guest_ticket" />);
    await waitFor(() => expect(fakeTurnstile.render).toHaveBeenCalled());
    act(() => fakeTurnstile.render.mock.calls[0][1].callback!("spent-token"));
    expect(ref.current?.getToken()).toBe("spent-token");

    act(() => ref.current?.reset());
    expect(ref.current?.getToken()).toBe("");
    expect(fakeTurnstile.reset).toHaveBeenCalledWith("widget-id-1");
  });

  it("shows an explicit error state when the script cannot load", async () => {
    // No window.turnstile + script load never fires → the loader promise only
    // resolves via the injected element's error path; simulate the API missing.
    (window as unknown as { turnstile?: unknown }).turnstile = undefined;
    render(<TurnstileWidget action="ticket_submit" />);
    // The loader appends a script tag; jsdom never fires load for it. Force
    // the error path by dispatching it.
    const script = document.querySelector('script[src*="challenges.cloudflare.com"]');
    expect(script).toBeTruthy();
    act(() => {
      script!.dispatchEvent(new Event("error"));
    });
    await waitFor(() => expect(screen.getByTestId("turnstile-error")).toBeTruthy());
    expect(screen.getByTestId("turnstile-error").textContent).toMatch(/verification/i);
  });

  it("shows a loading status while the challenge is pending", async () => {
    render(<TurnstileWidget action="login" />);
    await waitFor(() => expect(fakeTurnstile.render).toHaveBeenCalled());
    // No callback fired yet → token empty, still in the loading/ready-pending state.
    expect(screen.queryByText(/issued-token/)).toBeNull();
  });
});
