import type { ReactNode } from "react";

/**
 * Minimal, dependency-free Markdown renderer for AI replies.
 *
 * Security: no `dangerouslySetInnerHTML`, no HTML parser and no raw HTML
 * support at all. Input is tokenised into React text nodes/elements, so any
 * `<script>`, `<img onerror=...>` or `javascript:` URL is rendered as inert
 * literal text. Only a small whitelist of inline formatting is recognised and
 * links are restricted to http/https/mailto with safe rel attributes.
 */

const INLINE_TOKEN = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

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
        <code key={key} className="rounded bg-slate-200 px-1 py-0.5 font-mono text-[0.9em] text-slate-800">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*")) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      const href = link?.[2]?.trim() ?? "";
      if (link && SAFE_HREF.test(href)) {
        nodes.push(
          <a key={key} href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-brand-600 underline">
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
    <p key={key} className="whitespace-pre-wrap break-words">
      {lines.map((line, i) => (
        <span key={i}>
          {i > 0 && <br />}
          {inline(line, `${key}-l${i}`)}
        </span>
      ))}
    </p>
  );
}

export default function SafeMarkdown({ text }: { text: string }) {
  const lines = (text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (/^```/.test(line.trim())) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        code.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={`b${key++}`} className="my-2 overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">
          <code>{code.join("\n")}</code>
        </pre>
      );
      continue;
    }

    // Heading
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const content = inline(heading[2], `b${key}`);
      const cls = "mt-2 mb-1 break-words font-semibold text-slate-900";
      blocks.push(
        level === 1 ? <h3 key={`b${key++}`} className={`${cls} text-base`}>{content}</h3> :
        level === 2 ? <h4 key={`b${key++}`} className={`${cls} text-sm`}>{content}</h4> :
        <h5 key={`b${key++}`} className={`${cls} text-sm`}>{content}</h5>
      );
      i += 1;
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`b${key++}`} className="my-2 list-disc space-y-1 pl-5">
          {items.map((item, n) => <li key={n} className="break-words">{inline(item, `b${key}-u${n}`)}</li>)}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol key={`b${key++}`} className="my-2 list-decimal space-y-1 pl-5">
          {items.map((item, n) => <li key={n} className="break-words">{inline(item, `b${key}-o${n}`)}</li>)}
        </ol>
      );
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote key={`b${key++}`} className="my-2 border-l-2 border-slate-300 pl-3 text-slate-600">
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
      !/^```/.test(lines[i].trim()) &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !/^[-*]\s+/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i])
    ) {
      group.push(lines[i]);
      i += 1;
    }
    blocks.push(paragraph(group, `b${key}`));
    key += 1;
  }

  return <div className="space-y-1 text-sm leading-relaxed text-slate-800">{blocks}</div>;
}
