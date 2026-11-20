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

const isExportedScope = (scope: ESTree.Node): boolean => {
  let current: ESTree.Node | null = scope;

  while (current !== null) {
    if (current.type === "Program") {
      return true;
    }

    if (
      current.type === "TSModuleDeclaration" &&
      current.parent.type !== "ExportNamedDeclaration" &&
      current.parent.type !== "TSModuleDeclaration"
    ) {
      return false;
    }

    current = current.parent;
  }

  return false;
};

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
    const exportedNames = new Set<string>();
    const localEnums = new Map<string, ESTree.TSEnumDeclaration[]>();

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

    const checkEnumMembers = (enumDecl: ESTree.TSEnumDeclaration): void => {
      for (const member of enumDecl.body.members) {
        checkAttachedJsdoc(context.sourceCode.getCommentsBefore(member));
      }
    };

    const markExportedName = (scope: ESTree.Node, name: string): void => {
      const key = `${scope.start}:${name}`;
      exportedNames.add(key);
      const enums = localEnums.get(key);

      if (enums !== undefined) {
        for (const enumDecl of enums) {
          checkEnumMembers(enumDecl);
        }
      }
    };

    const checkClassDecorators = (
      decorators: readonly ESTree.Decorator[]
    ): void => {
      for (const decorator of decorators) {
        checkAttachedJsdoc(context.sourceCode.getCommentsBefore(decorator));
        checkAttachedJsdoc(context.sourceCode.getCommentsAfter(decorator));
      }
    };

    return {
      ExportAllDeclaration(node) {
        if (!isExportedScope(node.parent)) {
          return;
        }

        checkAttachedJsdoc(context.sourceCode.getCommentsBefore(node));
      },
      ExportDefaultDeclaration(node) {
        if (!isExportedScope(node.parent)) {
          return;
        }

        const { sourceCode } = context;
        checkAttachedJsdoc(sourceCode.getCommentsBefore(node));
        checkAttachedJsdoc(sourceCode.getCommentsBefore(node.declaration));

        if (
          node.declaration.type === "ClassDeclaration" ||
          node.declaration.type === "ClassExpression"
        ) {
          checkClassDecorators(node.declaration.decorators);
        } else if (node.declaration.type === "Identifier") {
          markExportedName(node.parent, node.declaration.name);
        }
      },
      ExportNamedDeclaration(node) {
        if (!isExportedScope(node.parent)) {
          return;
        }

        const { sourceCode } = context;
        checkAttachedJsdoc(sourceCode.getCommentsBefore(node));

        if (node.declaration !== null) {
          checkAttachedJsdoc(sourceCode.getCommentsBefore(node.declaration));

          if (node.declaration.type === "VariableDeclaration") {
            for (const declarator of node.declaration.declarations) {
              checkAttachedJsdoc(sourceCode.getCommentsBefore(declarator));
            }
          } else if (node.declaration.type === "ClassDeclaration") {
            checkClassDecorators(node.declaration.decorators);
          } else if (node.declaration.type === "TSEnumDeclaration") {
            checkEnumMembers(node.declaration);
            markExportedName(node.parent, node.declaration.id.name);
          }
        }

        for (const specifier of node.specifiers) {
          checkAttachedJsdoc(sourceCode.getCommentsBefore(specifier));

          if (node.source === null && specifier.local.type === "Identifier") {
            markExportedName(node.parent, specifier.local.name);
          }
        }
      },
      TSEnumDeclaration(node) {
        if (
          (node.parent.type !== "Program" &&
            node.parent.type !== "TSModuleBlock") ||
          !isExportedScope(node.parent)
        ) {
          return;
        }

        const key = `${node.parent.start}:${node.id.name}`;

        if (exportedNames.has(key)) {
          checkEnumMembers(node);

          return;
        }

        const existing = localEnums.get(key);

        if (existing === undefined) {
          localEnums.set(key, [node]);
        } else {
          existing.push(node);
        }
      },
      TSExportAssignment(node) {
        if (!isExportedScope(node.parent)) {
          return;
        }

        checkAttachedJsdoc(context.sourceCode.getCommentsBefore(node));
        checkAttachedJsdoc(
          context.sourceCode.getCommentsBefore(node.expression)
        );

        if (node.expression.type === "Identifier") {
          markExportedName(node.parent, node.expression.name);
        }
      },
      before() {
        if (!context.sourceCode.text.includes("@public")) {
          return false;
        }

        checkedStarts.clear();
        exportedNames.clear();
        localEnums.clear();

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
