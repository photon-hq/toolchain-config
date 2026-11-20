import {
  DocCodeSpan,
  DocExcerpt,
  DocFencedCode,
  DocInlineTag,
  DocLinkTag,
  DocPlainText,
  TSDocParser,
  TextRange,
} from "@microsoft/tsdoc";
import type { DocNode } from "@microsoft/tsdoc";
import { defineRule, eslintCompatPlugin } from "@oxlint/plugins";
import type { Comment, ESTree, Plugin, Rule } from "@oxlint/plugins";

const PROSE_CHAR_RE = /[\p{L}\p{N}]/u;
const tsdocParser = new TSDocParser();

const isJsdocBlock = (comment: Comment): boolean =>
  comment.type === "Block" &&
  comment.value.startsWith("*") &&
  !comment.value.startsWith("**");

const getNodeEndOffset = (root: DocNode): number | undefined => {
  let end: number | undefined;
  const stack: DocNode[] = [root];

  while (stack.length > 0) {
    const current = stack.pop();

    if (current === undefined) {
      continue;
    }

    if (current instanceof DocExcerpt) {
      const range = current.content.getContainingTextRange();

      if (!range.isEmpty() && (end === undefined || range.end > end)) {
        ({ end } = range);
      }

      continue;
    }

    for (const child of current.getChildNodes()) {
      stack.push(child);
    }
  }

  return end;
};

const isMeaningfulSummaryLeaf = (node: DocNode): boolean => {
  if (node instanceof DocPlainText) {
    return PROSE_CHAR_RE.test(node.text);
  }

  if (node instanceof DocCodeSpan) {
    return PROSE_CHAR_RE.test(node.code);
  }

  if (node instanceof DocLinkTag) {
    return (
      node.codeDestination !== undefined ||
      (node.urlDestination !== undefined &&
        PROSE_CHAR_RE.test(node.urlDestination)) ||
      (node.linkText !== undefined && PROSE_CHAR_RE.test(node.linkText))
    );
  }

  if (node instanceof DocInlineTag) {
    return PROSE_CHAR_RE.test(node.tagContent);
  }

  return false;
};

const isMissingPublicDescription = (
  sourceText: string,
  comment: Comment
): boolean => {
  if (!comment.value.includes("@public")) {
    return false;
  }

  const { docComment } = tsdocParser.parseRange(
    TextRange.fromStringRange(sourceText, comment.start, comment.end)
  );

  if (!docComment.modifierTagSet.isPublic()) {
    return false;
  }

  let firstPublicPos = Number.POSITIVE_INFINITY;

  for (const tag of docComment.modifierTagSet.nodes) {
    if (tag.tagName === "@public") {
      const range = tag.getTokenSequence().getContainingTextRange();

      if (!range.isEmpty() && range.pos < firstPublicPos) {
        firstPublicPos = range.pos;
      }
    }
  }

  if (firstPublicPos === Number.POSITIVE_INFINITY) {
    return false;
  }

  const stack: DocNode[] = [...docComment.summarySection.getChildNodes()];

  while (stack.length > 0) {
    const node = stack.pop();

    if (node === undefined || node instanceof DocFencedCode) {
      continue;
    }

    if (isMeaningfulSummaryLeaf(node)) {
      const nodeEnd = getNodeEndOffset(node);

      if (nodeEnd !== undefined && nodeEnd <= firstPublicPos) {
        return false;
      }

      continue;
    }

    for (const child of node.getChildNodes()) {
      stack.push(child);
    }
  }

  return true;
};

/** Require explanatory summary prose above `@public` modifier tags on exports. */
export const requirePublicDescriptionRule: Rule = defineRule({
  createOnce(context) {
    const checkedStarts = new Set<number>();

    const checkAttachedJsdoc = (comments: readonly Comment[]): void => {
      const comment = comments.findLast(isJsdocBlock);

      if (comment === undefined || checkedStarts.has(comment.start)) {
        return;
      }

      checkedStarts.add(comment.start);

      if (isMissingPublicDescription(context.sourceCode.text, comment)) {
        context.report({
          loc: comment.loc,
          messageId: "missingDescription",
        });
      }
    };

    const checkClassDecorators = (
      decorators: readonly ESTree.Decorator[]
    ): void => {
      const [firstDecorator] = decorators;
      const lastDecorator = decorators.at(-1);

      if (firstDecorator !== undefined) {
        checkAttachedJsdoc(
          context.sourceCode.getCommentsBefore(firstDecorator)
        );
      }

      if (lastDecorator !== undefined) {
        checkAttachedJsdoc(context.sourceCode.getCommentsAfter(lastDecorator));
      }
    };

    return {
      ExportAllDeclaration(node) {
        checkAttachedJsdoc(context.sourceCode.getCommentsBefore(node));
      },
      ExportDefaultDeclaration(node) {
        const { sourceCode } = context;
        checkAttachedJsdoc(sourceCode.getCommentsBefore(node));
        checkAttachedJsdoc(sourceCode.getCommentsBefore(node.declaration));

        if (
          node.declaration.type === "ClassDeclaration" ||
          node.declaration.type === "ClassExpression"
        ) {
          checkClassDecorators(node.declaration.decorators);
        }
      },
      ExportNamedDeclaration(node) {
        const { sourceCode } = context;
        checkAttachedJsdoc(sourceCode.getCommentsBefore(node));

        if (node.declaration !== null) {
          checkAttachedJsdoc(sourceCode.getCommentsBefore(node.declaration));

          if (node.declaration.type === "VariableDeclaration") {
            for (const declarator of node.declaration.declarations) {
              checkAttachedJsdoc(sourceCode.getCommentsBefore(declarator));
            }
          }

          if (node.declaration.type === "ClassDeclaration") {
            checkClassDecorators(node.declaration.decorators);
          }
        }

        for (const specifier of node.specifiers) {
          checkAttachedJsdoc(sourceCode.getCommentsBefore(specifier));
        }
      },
      TSEnumMember(node) {
        checkAttachedJsdoc(context.sourceCode.getCommentsBefore(node));
      },
      TSExportAssignment(node) {
        checkAttachedJsdoc(context.sourceCode.getCommentsBefore(node));
        checkAttachedJsdoc(
          context.sourceCode.getCommentsBefore(node.expression)
        );
      },
      before() {
        if (!context.sourceCode.text.includes("@public")) {
          return false;
        }

        checkedStarts.clear();

        return true;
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
});

const photonJsdocPlugin: Plugin = eslintCompatPlugin({
  meta: { name: "photon-jsdoc" },
  rules: {
    "require-public-description": requirePublicDescriptionRule,
  },
});

export default photonJsdocPlugin;
