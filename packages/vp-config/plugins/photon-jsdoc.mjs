const LEADING_STAR_RE = /^\s*\*\s?/;
const TRAILING_STARS_RE = /\*+$/;
const FIRST_TAG_RE = /(?:^|\s)@[a-z][\w-]*(?=\s|$)/i;
const PUBLIC_TAG_RE = /(?:^|\s)@public(?=\s|$)/;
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

/** @type {(line: string) => string} */
const stripInlineCode = (line) => {
  if (!line.includes("`")) {
    return line;
  }

  let out = "";
  let index = 0;

  while (index < line.length) {
    const current = line[index];

    if (current !== "`") {
      out += current ?? "";
      index += 1;
      continue;
    }

    const ticks = countRun(line, index, "`");
    const close = findClosingBackticks(line, index + ticks, ticks);

    if (close === -1) {
      out += line.slice(index, index + ticks);
      index += ticks;
    } else {
      const inner = line.slice(index + ticks, close);
      out += PROSE_CHAR_RE.test(inner) ? "code" : " ";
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

/** @type {(comment: CommentNode) => boolean} */
const isMissingPublicDescription = (comment) => {
  if (
    comment.type !== "Block" ||
    !comment.value.startsWith("*") ||
    comment.value.startsWith("**")
  ) {
    return false;
  }

  const lines = comment.value
    .slice(1)
    .replace(TRAILING_STARS_RE, "")
    .split(/\r?\n/);

  /** @type {FenceState | null} */
  let fence = null;
  let inTagSection = false;
  let hasPublicTag = false;
  let hasDescription = false;

  for (const [index, rawLine] of lines.entries()) {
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

    if (fence !== null) {
      continue;
    }

    const cleaned = stripInlineCode(trimmed);

    if (PUBLIC_TAG_RE.test(cleaned)) {
      hasPublicTag = true;
    }

    if (inTagSection) {
      continue;
    }

    const tagIndex = cleaned.search(FIRST_TAG_RE);

    if (tagIndex === 0) {
      inTagSection = true;
      continue;
    }

    const prose = tagIndex === -1 ? cleaned : cleaned.slice(0, tagIndex);

    if (PROSE_CHAR_RE.test(prose)) {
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
