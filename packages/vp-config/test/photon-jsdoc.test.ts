import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { requirePublicDescriptionRule } from "../src/photon-jsdoc.ts";

RuleTester.describe = describe;

RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

ruleTester.run("require-public-description", requirePublicDescriptionRule, {
  invalid: [
    {
      code: "/** @public */\nexport const a = 1;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "bare @public on export const",
    },
    {
      code: "/** @public */\nexport function fn(): number { return 1; }",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "bare @public on export function",
    },
    {
      code: "/** @public */\nexport default function fn(): number { return 1; }",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "bare @public on export default",
    },
    {
      code: "/** @public */\nexport type Value = string;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "bare @public on export type",
    },
    {
      code: "/** @public */\nexport interface Shape { id: string; }",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "bare @public on export interface",
    },
    {
      code: "export enum Kind {\n  /** @public */\n  Alpha = 1,\n}",
      errors: [{ line: 2, messageId: "missingDescription" }],
      name: "bare @public on export enum member",
    },
    {
      code: "/** @public inline reason */\nexport const a = 1;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "inline text on the same line after @public",
    },
    {
      code: "/**\n * @public\n * Reason placed after @public.\n */\nexport const a = 1;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "summary prose placed below @public instead of above",
    },
    {
      code: "/**\n * ```ts\n * const x = 1;\n * ```\n * @public\n */\nexport const a = 1;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "fenced code block with no prose above @public",
    },
    {
      code: "/**\n * ` `\n * @public\n */\nexport const a = 1;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "whitespace-only inline code span above @public",
    },
    {
      code: "/**\n * ---\n * @public\n */\nexport const a = 1;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "punctuation-only summary line above @public",
    },
    {
      code: "/**\n * @param x - arg\n *   continuation\n * @public\n */\nexport const a = (x: number): number => x;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "@param block without summary prose above @public",
    },
    {
      code: "/** @beta @public */\nexport const a = 1;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "multiple modifier tags without description",
    },
    {
      code: "export /** @public */ const a = 1;",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "inner declaration comment after export keyword reported once",
    },
    {
      code: "export const /** @public */ a = 1, /** @public */ b = 2;",
      errors: [
        { column: 13, line: 1, messageId: "missingDescription" },
        { column: 35, line: 1, messageId: "missingDescription" },
      ],
      name: "comments attached to individual exported declarators",
    },
    {
      code: "export default /** @public */ function fn(): void {}",
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "inner comment on export default declaration reported once",
    },
    {
      code: "const a = 1;\nexport { /** @public */ a };",
      errors: [{ line: 2, messageId: "missingDescription" }],
      name: "comment on export specifier",
    },
    {
      code: '/** @public */\nexport * from "./other.js";',
      errors: [{ line: 1, messageId: "missingDescription" }],
      name: "comment on export all declaration",
    },
    {
      code: "const value = 1;\n/** @public */\nexport = value;",
      errors: [{ line: 2, messageId: "missingDescription" }],
      name: "comment on TSExportAssignment reported once",
    },
    {
      code: "declare const dec: ClassDecorator;\n/** @public */\n@dec\nexport class Service {}",
      errors: [{ line: 2, messageId: "missingDescription" }],
      name: "comment before decorator on exported class reported once",
    },
    {
      code: "declare const dec: ClassDecorator;\nexport @dec /** @public */ class Service {}",
      errors: [{ line: 2, messageId: "missingDescription" }],
      name: "comment after decorator on exported class reported once",
    },
    {
      code: "declare const first: ClassDecorator;\ndeclare const second: ClassDecorator;\nexport @first /** @public */ @second class Service {}",
      errors: [{ line: 3, messageId: "missingDescription" }],
      name: "comment between multiple decorators on exported class reported once",
    },
    {
      code: "enum Kind {\n  /** @public */\n  Alpha = 1,\n}\nexport { Kind };",
      errors: [{ line: 2, messageId: "missingDescription" }],
      name: "bare @public on member of re-exported enum",
    },
    {
      code: "namespace API {\n  /** @public */\n  export const value = 1;\n}\nexport { API };",
      errors: [{ line: 2, messageId: "missingDescription" }],
      name: "bare @public inside namespace exported via specifier",
    },
  ],
  valid: [
    "export const plain = 1;",
    "/** @public */\nconst internal = 1;\nexport const other = internal;",
    "/** @public */\nfunction internalFn(): void {}\ninternalFn();",
    "/** @public */\ntype InternalType = string;",
    "/** @public */\ninterface InternalShape { id: string; }",
    "enum InternalEnum {\n  /** @public */\n  Alpha = 1,\n}",
    "enum Kind {\n  /** @public */\n  Alpha = 1,\n}\nexport namespace API {\n  export enum Kind {\n    Beta = 1,\n  }\n}",
    "namespace InternalNS {\n  /** @public */\n  export const hidden = 1;\n}",
    "/** @public */\n\n/** Documented export without public tag. */\nexport const a = 1;",
    "/* @public */\n/*** @public ***/\n// @public\nexport const a = 1;",
    "/**\n * Reason above.\n * @public\n */\nexport const a = 1;",
    "/**\n * @param x - arg\n * Reason.\n */\nexport const a = (x: number): number => x;",
    "/**\n * Used by stacked PR #2.\n * @param x - arg\n * @public\n */\nexport const a = (x: number): number => x;",
    "/**\n * Delegates to {@link Foo}.\n * @public\n */\nexport const a = 1;",
    "/**\n * {@link Foo}\n * @public\n */\nexport const a = 1;",
    "/**\n * {@link @photon-hq/cli}\n * @public\n */\nexport const a = 1;",
    "/**\n * Invokes `foo`.\n * @public\n */\nexport const a = 1;",
    "/**\n * `foo`\n * @public\n */\nexport const a = 1;",
    "/**\n * @photon-hq/cli consumes this in PR #2.\n * @public\n */\nexport const a = 1;",
    "/**\n * ```ts\n * @public\n * ```\n */\nexport const a = 1;",
    "/**\n * Honors `@public` and `` `@public` `` tags.\n */\nexport const a = 1;",
    "/** @param mode - Use `@public` for public visibility. */\nexport const a = (mode: string): string => mode;",
    "/**\n * Uses @public/pkg.\n */\nexport const a = 1;",
  ],
});
