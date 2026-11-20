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

const getModuleRootName = (
  id: ESTree.TSModuleDeclaration["id"]
): string | undefined => {
  let current: ESTree.TSModuleDeclaration["id"] | ESTree.TSTypeName = id;

  while (current.type === "TSQualifiedName") {
    current = current.left;
  }

  return current.type === "Identifier" ? current.name : undefined;
};

const isScopeExported = (
  scope: ESTree.Node,
  exportedNames: ReadonlySet<string>
): boolean => {
  let current: ESTree.Node = scope;

  while (current.type !== "Program") {
    if (current.type === "TSEnumBody") {
      const enumDecl = current.parent;

      if (enumDecl.type !== "TSEnumDeclaration") {
        return false;
      }

      if (enumDecl.parent.type === "ExportNamedDeclaration") {
        current = enumDecl.parent.parent;
        continue;
      }

      if (
        (enumDecl.parent.type === "Program" ||
          enumDecl.parent.type === "TSModuleBlock") &&
        exportedNames.has(`${enumDecl.parent.start}:${enumDecl.id.name}`)
      ) {
        current = enumDecl.parent;
        continue;
      }

      return false;
    }

    if (current.type === "TSModuleBlock") {
      const modDecl = current.parent;

      if (modDecl.type !== "TSModuleDeclaration") {
        return false;
      }

      if (modDecl.global || modDecl.id.type === "Literal") {
        current = modDecl.parent;
        continue;
      }

      if (modDecl.parent.type === "ExportNamedDeclaration") {
        current = modDecl.parent.parent;
        continue;
      }

      const rootName = getModuleRootName(modDecl.id);

      if (
        rootName !== undefined &&
        (modDecl.parent.type === "Program" ||
          modDecl.parent.type === "TSModuleBlock") &&
        exportedNames.has(`${modDecl.parent.start}:${rootName}`)
      ) {
        current = modDecl.parent;
        continue;
      }

      return false;
    }

    return false;
  }

  return true;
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
    const pending: (readonly [ESTree.Node, readonly Comment[]])[] = [];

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

    const queue = (scope: ESTree.Node, comments: readonly Comment[]): void => {
      if (comments.length > 0) {
        pending.push([scope, comments]);
      }
    };

    const recordExportedName = (scope: ESTree.Node, name: string): void => {
      exportedNames.add(`${scope.start}:${name}`);
    };

    const queueClassDecorators = (
      scope: ESTree.Node,
      decorators: readonly ESTree.Decorator[]
    ): void => {
      for (const decorator of decorators) {
        queue(scope, context.sourceCode.getCommentsBefore(decorator));
        queue(scope, context.sourceCode.getCommentsAfter(decorator));
      }
    };

    return {
      ExportAllDeclaration(node) {
        queue(node.parent, context.sourceCode.getCommentsBefore(node));
      },
      ExportDefaultDeclaration(node) {
        const { sourceCode } = context;
        queue(node.parent, sourceCode.getCommentsBefore(node));
        queue(node.parent, sourceCode.getCommentsBefore(node.declaration));

        if (
          node.declaration.type === "ClassDeclaration" ||
          node.declaration.type === "ClassExpression"
        ) {
          queueClassDecorators(node.parent, node.declaration.decorators);
        } else if (node.declaration.type === "Identifier") {
          recordExportedName(node.parent, node.declaration.name);
        }
      },
      ExportNamedDeclaration(node) {
        const { sourceCode } = context;
        queue(node.parent, sourceCode.getCommentsBefore(node));

        if (node.declaration !== null) {
          queue(node.parent, sourceCode.getCommentsBefore(node.declaration));

          if (node.declaration.type === "VariableDeclaration") {
            for (const declarator of node.declaration.declarations) {
              queue(node.parent, sourceCode.getCommentsBefore(declarator));
            }
          } else if (node.declaration.type === "ClassDeclaration") {
            queueClassDecorators(node.parent, node.declaration.decorators);
          } else if (node.declaration.type === "TSEnumDeclaration") {
            recordExportedName(node.parent, node.declaration.id.name);
          } else if (
            node.declaration.type === "TSModuleDeclaration" &&
            !node.declaration.global
          ) {
            const rootName = getModuleRootName(node.declaration.id);

            if (rootName !== undefined) {
              recordExportedName(node.parent, rootName);
            }
          }
        }

        for (const specifier of node.specifiers) {
          queue(node.parent, sourceCode.getCommentsBefore(specifier));

          if (node.source === null && specifier.local.type === "Identifier") {
            recordExportedName(node.parent, specifier.local.name);
          }
        }
      },
      TSEnumMember(node) {
        queue(node.parent, context.sourceCode.getCommentsBefore(node));
      },
      TSExportAssignment(node) {
        queue(node.parent, context.sourceCode.getCommentsBefore(node));
        queue(
          node.parent,
          context.sourceCode.getCommentsBefore(node.expression)
        );

        if (node.expression.type === "Identifier") {
          recordExportedName(node.parent, node.expression.name);
        }
      },
      after() {
        for (const [scope, comments] of pending) {
          if (isScopeExported(scope, exportedNames)) {
            checkAttachedJsdoc(comments);
          }
        }
      },
      before() {
        if (!context.sourceCode.text.includes("@public")) {
          return false;
        }

        checkedStarts.clear();
        exportedNames.clear();
        pending.length = 0;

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
