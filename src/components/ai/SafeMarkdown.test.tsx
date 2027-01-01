import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import SafeMarkdown from "./SafeMarkdown";

describe("SafeMarkdown", () => {
  it("renders basic markdown formatting", () => {
    const { container } = render(
      <SafeMarkdown text={"# Title\n\nHello **bold**, *italic*, `code` and [Nexora](https://example.com).\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted\n\n```js\nconst x = 1;\n```"} />
    );

    expect(container.querySelector("h3")).toHaveTextContent("Title");
    expect(container.querySelector("strong")).toHaveTextContent("bold");
    expect(container.querySelector("em")).toHaveTextContent("italic");
    expect(container.querySelector("code")).toHaveTextContent("code");
    expect(container.querySelectorAll("li")).toHaveLength(4);
    expect(container.querySelector("blockquote")).toHaveTextContent("quoted");
    expect(screen.getByRole("link", { name: "Nexora" })).toHaveAttribute("href", "https://example.com");
    expect(screen.getByRole("link", { name: "Nexora" }).getAttribute("rel")).toContain("noopener");
  });

  it("never executes user or AI-supplied HTML", () => {
    const hostile = [
      '<script>window.__pwned = true</script>',
      '<img src=x onerror="window.__pwned = true">',
      '<iframe src="https://evil.test"></iframe>',
      '[click](javascript:window.__pwned=true)',
      '[data](data:text/html,<script>alert(1)</script>)',
    ].join("\n\n");
    const { container } = render(<SafeMarkdown text={hostile} />);

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
    // The hostile markup is shown as inert text rather than executed.
    expect(container.textContent).toContain("<script>window.__pwned = true</script>");
  });

  it("handles long multi-line text without truncating content", () => {
    const longLine = "word ".repeat(500);
    const { container } = render(<SafeMarkdown text={longLine} />);
    expect(container.textContent).toContain("word ".repeat(500));
  });

  it("renders GFM tables inside a contained horizontal scroller", () => {
    const { container } = render(
      <SafeMarkdown text={"| Feature | Status |\n| --- | --- |\n| SSE | Ready |\n| Retry | Safe |"} />
    );
    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect(container.querySelectorAll("th")).toHaveLength(2);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(table?.parentElement?.className).toContain("overflow-x-auto");
    expect(container.textContent).toContain("Ready");
  });

  it("renders fenced code with language label, highlighting and copy feedback", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(
      <SafeMarkdown text={"```ts\nconst answer: number = 42;\n```"} />
    );
    expect(container.querySelector('[data-testid="ai-code-block"]')).not.toBeNull();
    expect(container.textContent).toContain("ts");
    // Keyword 'const' and number '42' are highlighted as distinct spans.
    expect(container.querySelectorAll("pre span span").length).toBeGreaterThan(0);
    await fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith("const answer: number = 42;");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Code copied" })).toHaveTextContent("Copied");
    });
  });

  it("keeps an unclosed code fence stable during streaming", () => {
    const { container } = render(
      <SafeMarkdown text={"```json\n{\"ready\": true"} streaming />
    );
    const block = container.querySelector('[data-testid="ai-code-block"]');
    expect(block).not.toBeNull();
    expect(block?.textContent).toContain("generating");
    expect(container.querySelector("pre")).not.toBeNull();
  });

  it("wraps unsafe URLs and long continuous characters without creating anchors", () => {
    const { container } = render(
      <SafeMarkdown text={"[bad](javascript:alert(1)) " + "A".repeat(120) + " https://example.com/" + "x".repeat(120)} />
    );
    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect(container.querySelector(".break-words")?.className).toContain("overflow-wrap:anywhere");
    expect(container.textContent).toContain("A".repeat(120));
  });

  it("renders strikethrough and horizontal rules", () => {
    const { container } = render(<SafeMarkdown text={"~~removed~~\n\n---\n\nkept"} />);
    expect(container.querySelector("del")).toHaveTextContent("removed");
    expect(container.querySelector("hr")).not.toBeNull();
    expect(container.textContent).toContain("kept");
  });
});
