/**
 * Production SSE parser for OpenAI-compatible chat completion streams
 * (Phase 16). Extracted from the Section 14 reference implementation that
 * passed all 14 local mock scenarios; behaviour is unchanged.
 *
 * Accepts raw byte chunks, decodes UTF-8 incrementally (multibyte sequences
 * split across chunks never emit U+FFFD), buffers incomplete blocks until a
 * blank line arrives and treats CRLF / LF / mixed separators as equivalent.
 */

export class SseParser {
  constructor(onData) {
    this.decoder = new TextDecoder("utf-8");
    this.buffer = "";
    this.onData = onData;
  }

  push(chunk) {
    // stream:true keeps partial multibyte sequences pending instead of
    // emitting U+FFFD replacement characters.
    this.buffer += this.decoder.decode(chunk, { stream: true });
    let boundary = this.buffer.search(/\r?\n\r?\n/);
    while (boundary !== -1) {
      const separator = /^\r?\n\r?\n/.exec(this.buffer.slice(boundary))[0];
      const raw = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + separator.length);
      this.emit(raw);
      boundary = this.buffer.search(/\r?\n\r?\n/);
    }
  }

  /** Flushes any pending decoder state and the final unterminated block. */
  end() {
    this.buffer += this.decoder.decode();
    if (this.buffer.trim().length > 0) this.emit(this.buffer);
    this.buffer = "";
  }

  emit(raw) {
    // Multi-line data: fields are joined with "\n" per the SSE spec.
    const dataLines = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""));
    if (dataLines.length > 0) this.onData(dataLines.join("\n"));
    // Comments (":keepalive"), event:/id: fields and empty blocks are ignored:
    // OpenAI chat completions carry everything inside data frames.
  }
}

/**
 * Reads a whole (small) non-SSE body from a response stream — used for the
 * JSON error paths and for the graceful "upstream ignored stream:true" adaption.
 * Rejects if the body exceeds maxBytes (the socket is destroyed in that case).
 */
export function readStreamBody(stream, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    stream.on("data", (chunk) => {
      size += chunk.length;
      if (size <= maxBytes) chunks.push(chunk);
      else {
        stream.destroy();
        reject(new Error("response body exceeds limit"));
      }
    });
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stream.on("error", reject);
  });
}
