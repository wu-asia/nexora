import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { useScrollReveal } from "./useScrollReveal";

const observed = new Set<Element>();
let triggerIntersect: ((el: Element) => void) | null = null;

class MockIntersectionObserver {
  constructor(private callback: IntersectionObserverCallback) {
    triggerIntersect = (el: Element) => {
      this.callback(
        [{ target: el, isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver
      );
    };
  }
  observe(el: Element) {
    observed.add(el);
  }
  unobserve(el: Element) {
    observed.delete(el);
  }
  disconnect() {
    observed.clear();
  }
}

function DeferredReveal() {
  useScrollReveal();
  const [ready, setReady] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setReady(true)}>Load content</button>
      {ready && <p className="reveal" data-reveal-delay="120">Contact hero</p>}
    </div>
  );
}

describe("useScrollReveal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    observed.clear();
    triggerIntersect = null;
  });

  it("observes reveal elements that appear after the initial mount", async () => {
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    render(<DeferredReveal />);
    expect(observed.size).toBe(0);

    screen.getByRole("button", { name: "Load content" }).click();
    const hero = await screen.findByText("Contact hero");
    await waitFor(() => expect(observed.has(hero)).toBe(true));

    triggerIntersect?.(hero);
    expect(hero).toHaveClass("is-visible");
    expect(hero.style.transitionDelay).toBe("120ms");
    expect(observed.has(hero)).toBe(false);
  });
});
