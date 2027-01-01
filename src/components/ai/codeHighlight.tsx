import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

/**
 * Lightweight, dependency-free syntax highlighter for AI code blocks.
 * Emits React text nodes only — no HTML parsing and no dangerouslySetInnerHTML,
 * so AI-supplied code can never inject markup. Covers the languages Nexora's
 * customers most often ask about; unknown languages render as plain text.
 */

type LangFamily = "js" | "py" | "shell" | "sql" | "json" | "css" | "html" | "plain";

function familyOf(language: string): LangFamily {
  const lang = language.trim().toLowerCase();
  if (/^(js|jsx|ts|tsx|javascript|typescript|mjs|cjs|node)$/.test(lang)) return "js";
  if (/^(py|python)$/.test(lang)) return "py";
  if (/^(sh|bash|zsh|shell|console)$/.test(lang)) return "shell";
  if (/^sql$/i.test(lang)) return "sql";
  if (/^json$/i.test(lang)) return "json";
  if (/^(css|scss|less)$/.test(lang)) return "css";
  if (/^(html|xml|svg)$/.test(lang)) return "html";
  return "plain";
}

const KEYWORDS: Record<Exclude<LangFamily, "plain">, Set<string>> = {
  js: new Set([
    "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
    "default", "delete", "do", "else", "export", "extends", "false", "finally",
    "for", "from", "function", "if", "import", "in", "instanceof", "let", "new",
    "null", "of", "return", "static", "super", "switch", "this", "throw", "true",
    "try", "type", "interface", "typeof", "undefined", "var", "void", "while", "yield",
  ]),
  py: new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
    "del", "elif", "else", "except", "False", "finally", "for", "from", "global",
    "if", "import", "in", "is", "lambda", "None", "nonlocal", "not", "or", "pass",
    "raise", "return", "True", "try", "while", "with", "yield",
  ]),
  shell: new Set([
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case",
    "esac", "function", "export", "local", "return", "exit", "set", "cd", "echo",
    "grep", "sed", "awk", "curl", "npm", "node", "git", "docker",
  ]),
  sql: new Set([
    "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
    "CREATE", "TABLE", "INDEX", "DROP", "ALTER", "JOIN", "LEFT", "RIGHT", "INNER",
    "OUTER", "ON", "GROUP", "BY", "ORDER", "LIMIT", "OFFSET", "AS", "AND", "OR",
    "NOT", "NULL", "IS", "IN", "LIKE", "DISTINCT", "COUNT", "SUM", "AVG", "PRIMARY",
    "KEY", "FOREIGN", "REFERENCES", "UNIQUE", "DEFAULT", "PRAGMA", "WITH", "UNION",
  ]),
  json: new Set(["true", "false", "null"]),
  css: new Set([
    "display", "flex", "grid", "position", "absolute", "relative", "fixed", "color",
    "background", "border", "margin", "padding", "width", "height", "font", "gap",
    "align-items", "justify-content", "import", "media", "important", "none", "auto",
  ]),
  html: new Set(["div", "span", "p", "a", "button", "form", "input", "section", "ul", "li", "table", "tr", "td", "script", "style", "href", "src", "class", "id"]),
};

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$-]*)/g;

function highlightLine(line: string, family: LangFamily): ReactNode[] {
  if (family === "plain") return [line];
  const keywords = KEYWORDS[family];
  const nodes: ReactNode[] = [];
  TOKEN_RE.lastIndex = 0;
  let cursor = 0;
  let index = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(line)) !== null) {
    if (match.index > cursor) nodes.push(line.slice(cursor, match.index));
    const [token, comment, string, number, word] = match;
    const key = `t${index++}`;
    if (comment && (family !== "js" || !token.startsWith("#")) && (family !== "css" || token.startsWith("/*"))) {
      nodes.push(<span key={key} className="text-slate-400 italic">{token}</span>);
    } else if (string) {
      nodes.push(<span key={key} className="text-emerald-300">{token}</span>);
    } else if (number) {
      nodes.push(<span key={key} className="text-amber-300">{token}</span>);
    } else if (word) {
      const isKeyword =
        family === "sql" ? keywords.has(word.toUpperCase()) : keywords.has(word);
      if (isKeyword) {
        nodes.push(<span key={key} className="text-sky-300 font-medium">{token}</span>);
      } else if (/^[A-Z]/.test(word) || /^(?:useState|useEffect|useRef|console|JSON|Math|Promise|Array|Object)$/.test(word)) {
        nodes.push(<span key={key} className="text-violet-300">{token}</span>);
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }
    cursor = match.index + token.length;
  }
  if (cursor < line.length) nodes.push(line.slice(cursor));
  return nodes;
}

export function CodeBlock({
  code,
  language,
  streaming = false,
}: {
  code: string;
  language: string;
  streaming?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const family = familyOf(language);
  const label = language.trim() || "text";

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  async function copy() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        // Fallback for older browsers / test environments without Clipboard API.
        const ta = document.createElement("textarea");
        ta.value = code;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div
      data-testid="ai-code-block"
      className="my-2.5 min-w-0 overflow-hidden rounded-xl border border-slate-800 bg-ink-900"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3 py-1.5">
        <span className="truncate font-mono text-[10px] uppercase tracking-wide text-slate-400">
          {label}
          {streaming ? " · generating" : ""}
        </span>
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? "Code copied" : "Copy code"}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="max-h-80 overflow-auto p-3 font-mono text-[12px] leading-relaxed text-slate-100">
        <code>
          {code.split("\n").map((line, i) => (
            <span key={i} className="block whitespace-pre">
              {highlightLine(line, family)}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}

/** Exported for targeted highlighter tests without rendering a copy button. */
export { highlightLine, familyOf };
