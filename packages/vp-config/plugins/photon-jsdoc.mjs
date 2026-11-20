const LEADING_STAR_RE = /^\s*\*\s?/;
const TRAILING_STARS_RE = /\*+$/;
const BLOCK_TAG_RE = /^@[A-Za-z][\w-]*(?=\s|$)/;
const PUBLIC_TAG_LINE_RE = /^(?:@[A-Za-z][\w-]*\s+)*@public(?=\s|$)/;
const PROSE_CHAR_RE = /[\p{L}\p{N}]/u;

/**
 * @typedef {{ line: number, column: number }} LineColumn
 * @typedef {{ start: LineColumn, end: LineColumn }} SourceLocation
 * @typedef {{ type: string, value: string, loc: SourceLocation }} CommentNode
 * @typedef {{ char: "`" | "~", count: number }} FenceState
 * @typedef {{
 *   sourceCode: { getAllComments: () => readonly CommentNode[] },
 *   report: (descriptor: { loc: SourceLocation, messageId: string }) => void,
 * }} RuleContext
 */

/** @type {(text: string, start: number, char: string) => number} */
const countRun = (text, start, char) => {
  let index = start;

  while (text[index] === char) {
    index += 1;
  }

  return index - start;
};

/** @type {(text: string) => number} */
const countNewlines = (text) => {
  let count = 0;

  for (const char of text) {
    if (char === "\n") {
      count += 1;
    }
  }

  return count;
};

/** @type {(text: string, start: number, length: number) => number} */
const findClosingBackticks = (text, start, length) => {
  let index = start;

  while (index < text.length) {
    if (text[index] !== "`") {
      index += 1;
      continue;
    }

    const run = countRun(text, index, "`");

    if (run === length) {
      return index;
    }

    index += run;
  }

  return -1;
};

/** @type {(text: string) => string} */
const stripInlineCode = (text) => {
  if (!text.includes("`")) {
    return text;
  }

  let out = "";
  let index = 0;

  while (index < text.length) {
    const current = text[index];

    if (current !== "`") {
      out += current ?? "";
      index += 1;
      continue;
    }

    const ticks = countRun(text, index, "`");
    const close = findClosingBackticks(text, index + ticks, ticks);

    if (close === -1) {
      out += text.slice(index, index + ticks);
      index += ticks;
    } else {
      const inner = text.slice(index + ticks, close);
      const token = PROSE_CHAR_RE.test(inner) ? "code" : " ";
      out += `${token}${"\n".repeat(countNewlines(inner))}`;
      index = close + ticks;
    }
  }

  return out;
};

/** @type {(trimmed: string) => FenceState | null} */
const parseOpeningFence = (trimmed) => {
  const [char] = trimmed;

  if (char !== "`" && char !== "~") {
    return null;
  }

  const count = countRun(trimmed, 0, char);

  if (count < 3) {
    return null;
  }

  if (char === "`" && trimmed.slice(count).includes("`")) {
    return null;
  }

  return { char, count };
};

/** @type {(trimmed: string, fence: FenceState) => boolean} */
const isClosingFence = (trimmed, fence) => {
  const [char] = trimmed;

  if (char !== fence.char) {
    return false;
  }

  const count = countRun(trimmed, 0, fence.char);

  return count >= fence.count && trimmed.slice(count).trim() === "";
};

/** @type {(commentValue: string) => string[]} */
const extractNonFencedLines = (commentValue) => {
  const rawLines = commentValue
    .slice(1)
    .replace(TRAILING_STARS_RE, "")
    .split(/\r?\n/);

  /** @type {FenceState | null} */
  let fence = null;
  /** @type {string[][]} */
  const paragraphs = [];
  /** @type {string[]} */
  let currentParagraph = [];

  const flushParagraph = () => {
    if (currentParagraph.length > 0) {
      paragraphs.push(currentParagraph);
      currentParagraph = [];
    }
  };

  for (const [index, rawLine] of rawLines.entries()) {
    const content =
      index === 0 ? rawLine : rawLine.replace(LEADING_STAR_RE, "");

    const trimmed = content.trim();

    if (fence !== null) {
      if (isClosingFence(trimmed, fence)) {
        fence = null;
      }

      continue;
    }

    fence = parseOpeningFence(trimmed);

    if (fence !== null || trimmed === "") {
      flushParagraph();
      continue;
    }

    currentParagraph.push(trimmed);
  }

  flushParagraph();

  return paragraphs.flatMap((paragraph) =>
    stripInlineCode(paragraph.join("\n")).split("\n")
  );
};

/** @type {(comment: CommentNode) => boolean} */
const isMissingPublicDescription = (comment) => {
  if (
    comment.type !== "Block" ||
    !comment.value.startsWith("*") ||
    comment.value.startsWith("**")
  ) {
    return false;
  }

  let inTagSection = false;
  let hasPublicTag = false;
  let hasDescription = false;

  for (const rawLine of extractNonFencedLines(comment.value)) {
    const line = rawLine.trim();

    if (PUBLIC_TAG_LINE_RE.test(line)) {
      hasPublicTag = true;
    }

    if (inTagSection) {
      continue;
    }

    if (BLOCK_TAG_RE.test(line)) {
      inTagSection = true;
      continue;
    }

    if (PROSE_CHAR_RE.test(line)) {
      hasDescription = true;
    }
  }

  return hasPublicTag && !hasDescription;
};

const requirePublicDescriptionRule = {
  /** @param {RuleContext} context - Oxlint rule context. @returns {{ Program: () => void }} AST visitor. */
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (isMissingPublicDescription(comment)) {
            context.report({
              loc: comment.loc,
              messageId: "missingDescription",
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        "Require a JSDoc description above `@public` tags outside library packages.",
    },
    messages: {
      missingDescription:
        "Add a description line above `@public` explaining why this export is public (for example, `/**\\n * Used by follow-up PR.\\n * @public\\n */`); inline text on the `@public` line is disallowed by `jsdoc/empty-tags`.",
    },
    schema: [],
    type: "problem",
  },
};

export default {
  meta: { name: "photon-jsdoc" },
  rules: {
    "require-public-description": requirePublicDescriptionRule,
  },
};
