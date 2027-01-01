import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { CodeBlock, familyOf, highlightLine } from "./codeHighlight";

describe("codeHighlight", () => {
  it("maps common language aliases to families", () => {
    expect(familyOf("tsx")).toBe("js");
    expect(familyOf("PYTHON")).toBe("py");
    expect(familyOf("sh")).toBe("shell");
    expect(familyOf("json")).toBe("json");
    expect(familyOf("unknown-lang")).toBe("plain");
  });

  it("emits highlighted spans without any HTML injection", () => {
    const { container } = render(
      <CodeBlock code={'const x = "<script>alert(1)</script>"; // note'} language="ts" />
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelectorAll("span span").length).toBeGreaterThan(0);
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });

  it("handles multi-language lines safely, including SQL and shell comments", () => {
    expect(highlightLine("SELECT id FROM users; -- comment", "sql").length).toBeGreaterThan(1);
    expect(highlightLine("echo 'ok' # comment", "shell").length).toBeGreaterThan(1);
    expect(highlightLine("plain text <b>raw</b>", "plain")).toEqual(["plain text <b>raw</b>"]);
  });
});
