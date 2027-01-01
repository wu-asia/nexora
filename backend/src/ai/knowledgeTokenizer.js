/**
 * Knowledge-base tokenizer shared by the write path (term index) and the read
 * path (query terms). Pure functions, no I/O, so reindexing and retrieval use
 * exactly the same vocabulary. ASCII words get light plural/gerund folding;
 * CJK runs are indexed as bigrams (single-character words stay single).
 */

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "can", "could",
  "did", "do", "does", "doing", "for", "from", "had", "has", "have", "how", "i",
  "if", "in", "into", "is", "it", "its", "me", "my", "of", "on", "or", "our",
  "please", "should", "so", "that", "the", "their", "them", "then", "there",
  "these", "they", "this", "to", "was", "we", "were", "what", "when", "where",
  "which", "who", "why", "will", "with", "would", "you", "your", "yours",
  "about", "after", "before", "again", "also", "just", "not", "now", "only",
  "other", "some", "such", "than", "too", "very", "any", "all", "more", "most",
]);

const CJK_STOP_CHARS = new Set([
  "的", "了", "吗", "呢", "我", "你", "他", "她", "它", "是", "在", "有", "和",
  "就", "都", "而", "及", "与", "啊", "吧", "呀", "这", "那", "个", "们", "么",
  "请", "帮", "问", "下", "一", "上", "中", "为", "把", "被", "给", "让",
]);

const CJK_STOP_BIGRAMS = new Set([
  "怎么", "如何", "什么", "可以", "请问", "一下", "帮我", "我想", "你们", "这个",
  "那个", "是否", "有没", "没有", "可以", "需要", "怎么", "怎样", "为何", "哪些",
]);

function normalizeAscii(word) {
  const variants = [word];
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) {
    variants.push(word.slice(0, -1));
  }
  if (word.length > 5 && word.endsWith("ing")) {
    variants.push(word.slice(0, -3));
  }
  if (word.length > 4 && word.endsWith("ed")) {
    variants.push(word.slice(0, -2));
  }
  if (word.length > 5 && word.endsWith("ies")) {
    variants.push(`${word.slice(0, -3)}y`);
  }
  return variants;
}

/**
 * @param {string} text
 * @returns {string[]} unique terms in first-seen order (capped at 96)
 */
export function tokenize(text) {
  const lower = String(text ?? "").toLowerCase();
  const terms = [];
  const seen = new Set();
  const push = (term) => {
    if (!term || seen.has(term) || terms.length >= 96) return;
    seen.add(term);
    terms.push(term);
  };

  for (const match of lower.matchAll(/[a-z0-9][a-z0-9_'-]*/g)) {
    const raw = match[0].replace(/^['-]+|['-]+$/g, "");
    if (raw.length < 2 || STOPWORDS.has(raw)) continue;
    for (const variant of normalizeAscii(raw)) {
      if (variant.length >= 2 && !STOPWORDS.has(variant)) push(variant);
    }
  }

  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      if (!CJK_STOP_CHARS.has(run)) push(run);
      continue;
    }
    for (let index = 0; index < run.length - 1; index += 1) {
      const bigram = run.slice(index, index + 2);
      if (CJK_STOP_BIGRAMS.has(bigram)) continue;
      if (CJK_STOP_CHARS.has(bigram[0]) && CJK_STOP_CHARS.has(bigram[1])) continue;
      push(bigram);
    }
  }
  return terms;
}

/** True when the message contains at least one CJK character (reply language hint). */
export function prefersChinese(text) {
  return /[\u4e00-\u9fff]/.test(String(text ?? ""));
}

export const TOKENIZER_STOPWORDS = STOPWORDS;
