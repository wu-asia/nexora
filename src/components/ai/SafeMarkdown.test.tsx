import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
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
});
