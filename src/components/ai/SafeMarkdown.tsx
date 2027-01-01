import type { ReactNode } from "react";
import { CodeBlock } from "./codeHighlight";

/**
 * Dependency-free Markdown renderer for AI replies.
 *
 * Security: no `dangerouslySetInnerHTML`, no HTML parser and no raw HTML
 * support at all. Input is tokenised into React text nodes/elements, so any
 * `<script>`, `<img onerror=...>` or `javascript:` URL is rendered as inert
 * literal text. Links are restricted to http/https/mailto with safe rel
 * attributes.
 *
 * Streaming-safe: during incremental SSE rendering, an unclosed trailing code
 * fence is rendered as an in-progress code block instead of snapping between
 * plain text and code, and incomplete inline syntax simply stays literal.
 * Long URLs and continuous character runs are wrapped safely so neither tables
 * nor code blocks can cause horizontal page overflow.
 */

const INLINE_TOKEN =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(~~[^~\n]+~~)|(\[[^\]\n]+\]\([^)\s]+\))/g;
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  INLINE_TOKEN.lastIndex = 0;
  while ((match = INLINE_TOKEN.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    const key = `${keyPrefix}-i${index++}`;
    if (token.startsWith("`")) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.88em] text-slate-800 [overflow-wrap:anywhere]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={key} className="font-semibold text-slate-900">{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("~~")) {
      nodes.push(<del key={key} className="text-slate-500">{token.slice(2, -2)}</del>);
    } else if (token.startsWith("*")) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      const href = link?.[2]?.trim() ?? "";
      if (link && SAFE_HREF.test(href)) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="font-medium text-brand-600 underline decoration-brand-300 underline-offset-2 hover:text-brand-700 hover:decoration-brand-600 [overflow-wrap:anywhere]"
          >
            {link[1]}
          </a>
        );
      } else {
        // Unsafe or malformed link: keep it as plain text, never as an anchor.
        nodes.push(token);
      }
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function paragraph(lines: string[], key: string): ReactNode {
  return (
    <p key={key} className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
      {lines.map((line, i) => (
        <span key={i}>
          {i > 0 && <br />}
          {inline(line, `${key}-l${i}`)}
        </span>
      ))}
    </p>
  );
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function renderTable(headers: string[], body: string[][], key: string): ReactNode {
  return (
    <div key={key} className="my-2.5 w-full overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full min-w-[260px] border-collapse text-left text-xs">
        <thead className="bg-slate-50">
          <tr>
            {headers.map((cell, i) => (
              <th key={i} className="whitespace-nowrap border-b border-slate-200 px-3 py-2 font-semibold text-slate-700">
                {inline(cell, `${key}-h${i}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {body.map((row, r) => (
            <tr key={r} className="odd:bg-white even:bg-slate-50/60">
              {headers.map((_, c) => (
                <td key={c} className="px-3 py-2 align-top text-slate-700 [overflow-wrap:anywhere]">
                  {inline(row[c] ?? "", `${key}-r${r}c${c}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function SafeMarkdown({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const lines = (text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block — an unclosed fence at the end of a stream is still
    // treated as code so incremental output never reflows into plain text.
    const fence = /^\s*```(\S*)/.exec(line);
    if (fence) {
      const language = fence[1] ?? "";
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      const closed = i < lines.length;
      if (closed) i += 1;
      blocks.push(
        <CodeBlock
          key={`b${key++}`}
          code={code.join("\n")}
          language={language}
          streaming={streaming && !closed}
        />
      );
      continue;
    }

    // Heading
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const content = inline(heading[2], `b${key}`);
      const cls = "mt-2 mb-1 break-words font-semibold tracking-tight text-slate-900 [overflow-wrap:anywhere]";
      blocks.push(
        level === 1 ? <h3 key={`b${key++}`} className={`${cls} text-base`}>{content}</h3> :
        level === 2 ? <h4 key={`b${key++}`} className={`${cls} text-sm`}>{content}</h4> :
        <h5 key={`b${key++}`} className={`${cls} text-sm`}>{content}</h5>
      );
      i += 1;
      continue;
    }

    // GFM pipe table (header + separator line)
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      TABLE_SEPARATOR.test(lines[i + 1])
    ) {
      const headers = splitRow(line);
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        body.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push(renderTable(headers, body, `b${key++}`));
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(<hr key={`b${key++}`} className="my-3 border-slate-200" />);
      i += 1;
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`b${key++}`} className="my-2 list-disc space-y-1 pl-5">
          {items.map((item, n) => (
            <li key={n} className="break-words [overflow-wrap:anywhere]">{inline(item, `b${key}-u${n}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol key={`b${key++}`} className="my-2 list-decimal space-y-1 pl-5">
          {items.map((item, n) => (
            <li key={n} className="break-words [overflow-wrap:anywhere]">{inline(item, `b${key}-o${n}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote key={`b${key++}`} className="my-2 border-l-2 border-brand-200 bg-brand-50/40 py-1 pl-3 text-slate-600">
          {paragraph(quoted, `b${key}-q`)}
        </blockquote>
      );
      continue;
    }

    if (line.trim() === "") {
      i += 1;
      continue;
    }

    // Plain paragraph: group consecutive non-block lines.
    const group: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^\s*```/.test(lines[i]) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1]))
    ) {
      group.push(lines[i]);
      i += 1;
    }
    blocks.push(paragraph(group, `b${key}`));
    key += 1;
  }

  return <div className="space-y-2 text-sm leading-relaxed text-slate-800 [overflow-wrap:anywhere]">{blocks}</div>;
}
