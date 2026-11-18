import { describe, expect, it } from "vitest";
import { rewrite } from "../src/biome-ignore.ts";

const text = (source: string): string => rewrite(source, "a.tsx").text;

describe(rewrite, () => {
  it("maps a rule and keeps the reason", () => {
    expect(
      text(
        "  // biome-ignore lint/performance/noAwaitInLoops: steps run in order\n  await step();"
      )
    ).toBe(
      "  // oxlint-disable-next-line no-await-in-loop -- steps run in order\n  await step();"
    );
  });

  it("maps a Biome rule to every Oxlint rule that covers it", () => {
    expect(
      text("// biome-ignore lint/style/useThrowOnlyError: legacy API\nthrow x;")
    ).toBe(
      "// oxlint-disable-next-line no-throw-literal, typescript/only-throw-error -- legacy API\nthrow x;"
    );
  });

  it("drops a suppression Oxlint has no rule for", () => {
    const result = rewrite(
      "// biome-ignore lint/performance/useTopLevelRegex: hot path\nconst r = /a/;",
      "a.tsx"
    );

    expect(result.text).toBe("const r = /a/;");
    expect(result.outcomes).toStrictEqual([
      { biomeRule: "lint/performance/useTopLevelRegex", result: "dropped" },
    ]);
  });

  it("merges stacked comments and moves past blank and comment lines", () => {
    expect(
      text(
        [
          "// biome-ignore lint/suspicious/noExplicitAny: SDK type",
          "// biome-ignore lint/style/useErrorCause: rethrown as is",
          "",
          "// the call below is intentional",
          "throw new Error(String(e as any));",
        ].join("\n")
      )
    ).toBe(
      [
        "",
        "// the call below is intentional",
        "// oxlint-disable-next-line typescript/no-explicit-any, preserve-caught-error -- SDK type; rethrown as is",
        "throw new Error(String(e as any));",
      ].join("\n")
    );
  });

  it("converts file and range suppressions", () => {
    expect(
      text(
        [
          "// biome-ignore-all lint/performance/noBarrelFile: package entry",
          "// biome-ignore-start lint/suspicious/noBitwiseOperators: flags",
          "a | b;",
          "// biome-ignore-end lint/suspicious/noBitwiseOperators: flags",
        ].join("\n")
      )
    ).toBe(
      [
        "// oxlint-disable oxc/no-barrel-file -- package entry",
        "// oxlint-disable no-bitwise -- flags",
        "a | b;",
        "// oxlint-enable no-bitwise",
      ].join("\n")
    );
  });

  it("converts JSX and trailing comments in place", () => {
    expect(
      text(
        "const head = (\n  <head>\n    {/* biome-ignore lint/security/noDangerouslySetInnerHtml: inline theme */}\n    <script />\n  </head>\n);"
      )
    ).toBe(
      "const head = (\n  <head>\n    {/* oxlint-disable-next-line react/no-danger -- inline theme */}\n    <script />\n  </head>\n);"
    );
    expect(
      text(
        "type H = R extends true\n  ? // biome-ignore lint/suspicious/noConfusingVoidType: void handler\n    void\n  : never;"
      )
    ).toBe(
      "type H = R extends true\n  ? // oxlint-disable-next-line typescript/no-invalid-void-type -- void handler\n    void\n  : never;"
    );
  });

  it("keeps a suppression for a rule the map lacks", () => {
    const source =
      "// biome-ignore lint/nursery/noMadeUpRule: reason\nconst x = 1;";

    const result = rewrite(source, "a.tsx");
    expect(result.text).toBe(source);
    expect(result.outcomes).toStrictEqual([
      { biomeRule: "lint/nursery/noMadeUpRule", result: "unknown" },
    ]);
  });

  it("stops at code that follows a block comment", () => {
    expect(
      text(
        "// biome-ignore lint/suspicious/noDebugger: intentional\n/* why */ debugger;"
      )
    ).toBe(
      "// oxlint-disable-next-line no-debugger -- intentional\n/* why */ debugger;"
    );
  });

  it("moves past a suppression it keeps", () => {
    const result = rewrite(
      [
        "// biome-ignore lint/suspicious/noDebugger: intentional",
        "// biome-ignore format: preserve layout",
        "debugger;",
      ].join("\n"),
      "a.tsx"
    );

    expect(result.text).toBe(
      [
        "// biome-ignore format: preserve layout",
        "// oxlint-disable-next-line no-debugger -- intentional",
        "debugger;",
      ].join("\n")
    );
    expect(result.outcomes.map((o) => o.result)).toStrictEqual([
      "converted",
      "unhandled",
    ]);
  });

  it("leaves suppression text inside a string alone", () => {
    const source =
      'const example = "// biome-ignore lint/suspicious/noDebugger: example";';

    expect(rewrite(source, "a.tsx")).toStrictEqual({
      directives: [],
      outcomes: [],
      text: source,
    });
  });

  it("moves past a multi-line block comment", () => {
    expect(
      text(
        [
          "// biome-ignore lint/suspicious/noDebugger: intentional",
          "/*",
          "explanation",
          "*/",
          "debugger;",
        ].join("\n")
      )
    ).toBe(
      [
        "/*",
        "explanation",
        "*/",
        "// oxlint-disable-next-line no-debugger -- intentional",
        "debugger;",
      ].join("\n")
    );

    const source = [
      "// biome-ignore lint/suspicious/noDebugger: intentional",
      "/*",
      "explanation",
      "*/ debugger;",
    ].join("\n");

    const result = rewrite(source, "a.tsx");
    expect(result.text).toBe(source);
    expect(result.outcomes.map((o) => o.result)).toStrictEqual(["unhandled"]);
  });

  it("keeps a suppression above a next-line directive that is already there", () => {
    const source = [
      "// biome-ignore lint/suspicious/noExplicitAny: SDK type",
      "// oxlint-disable-next-line no-console",
      "console.log(value as any);",
    ].join("\n");

    const result = rewrite(source, "a.tsx");
    expect(result.text).toBe(source);
    expect(result.outcomes.map((o) => o.result)).toStrictEqual(["unhandled"]);
  });

  it("converts a range start between a suppression and its code", () => {
    const result = rewrite(
      [
        "// biome-ignore lint/suspicious/noDebugger: intentional",
        "// biome-ignore-start lint/suspicious/noBitwiseOperators: flags",
        "debugger; a | b;",
        "// biome-ignore-end lint/suspicious/noBitwiseOperators: flags",
      ].join("\n"),
      "a.tsx"
    );

    expect(result.text).toBe(
      [
        "// oxlint-disable no-bitwise -- flags",
        "// oxlint-disable-next-line no-debugger -- intentional",
        "debugger; a | b;",
        "// oxlint-enable no-bitwise",
      ].join("\n")
    );
    expect(result.directives.map((d) => [d.line, d.kind])).toStrictEqual([
      [1, "disable"],
      [2, "disable-next-line"],
      [4, "enable"],
    ]);
  });

  it("keeps a file-wide suppression on after a range of the same rule ends", () => {
    expect(
      text(
        [
          "// biome-ignore-all lint/suspicious/noBitwiseOperators: flags everywhere",
          "// biome-ignore-start lint/suspicious/noBitwiseOperators: flags",
          "a | b;",
          "// biome-ignore-end lint/suspicious/noBitwiseOperators: flags",
          "c | d;",
        ].join("\n")
      )
    ).toBe(
      [
        "// oxlint-disable no-bitwise -- flags everywhere",
        "// oxlint-disable no-bitwise -- flags",
        "a | b;",
        "c | d;",
      ].join("\n")
    );
  });

  it("leaves suppression text in string, template and regex literals alone", () => {
    const source = [
      "const a = '// biome-ignore lint/suspicious/noDebugger: in a string';",
      "const b = `",
      "// biome-ignore lint/suspicious/noDebugger: in a template",
      "`;",
      "const c = /[// biome-ignore lint/suspicious/noDebugger: x]/u;",
      "debugger;",
    ].join("\n");

    expect(rewrite(source, "a.ts")).toStrictEqual({
      directives: [],
      outcomes: [],
      text: source,
    });
  });

  it("leaves a file it can't parse unchanged and says why", () => {
    const source =
      "// biome-ignore lint/suspicious/noDebugger: intentional\ndebugger;\nconst x = ;\n";

    expect(rewrite(source, "a.ts")).toStrictEqual({
      directives: [],
      error: "Unexpected token (line 3)",
      outcomes: [],
      text: source,
    });
    expect(rewrite(source, "a.vue").error).toBe(
      "oxc-parser has no parser for .vue files"
    );
  });

  it("drops a trailing JSX comment with its braces", () => {
    expect(
      text(
        "const view = <div>{/* biome-ignore lint/performance/useTopLevelRegex: legacy */}\n  <span />\n</div>;"
      )
    ).toBe("const view = <div>\n  <span />\n</div>;");
  });

  it("leaves a JSX suppression for review when a JSX next-line directive is in the way", () => {
    const source = [
      "const view = (",
      "  <div>",
      "    {/* biome-ignore lint/suspicious/noExplicitAny: SDK type */}",
      "    {/* oxlint-disable-next-line no-console */}",
      "    <Component value={value as any} />",
      "  </div>",
      ");",
    ].join("\n");

    const result = rewrite(source, "a.tsx");
    expect(result.text).toBe(source);
    expect(result.outcomes.map((o) => o.result)).toStrictEqual(["unhandled"]);
  });

  it("leaves formatter and group suppressions for review", () => {
    const source = "// biome-ignore format: aligned table\nconst t = [1,2];";
    const result = rewrite(source, "a.tsx");
    expect(result.text).toBe(source);
    expect(result.outcomes[0]?.result).toBe("unhandled");
  });
});
