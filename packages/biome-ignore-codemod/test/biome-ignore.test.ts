import { describe, expect, it } from "vitest";
import { rewrite } from "../src/biome-ignore.ts";

const text = (source: string): string => rewrite(source).text;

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
      "// biome-ignore lint/performance/useTopLevelRegex: hot path\nconst r = /a/;"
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
        "{/* biome-ignore lint/security/noDangerouslySetInnerHtml: inline theme */}\n<script />"
      )
    ).toBe(
      "{/* oxlint-disable-next-line react/no-danger -- inline theme */}\n<script />"
    );
    expect(
      text(
        "  ? // biome-ignore lint/suspicious/noConfusingVoidType: void handler\n    void"
      )
    ).toBe(
      "  ? // oxlint-disable-next-line typescript/no-invalid-void-type -- void handler\n    void"
    );
  });

  it("leaves formatter and group suppressions for review", () => {
    const source = "// biome-ignore format: aligned table\nconst t = [1,2];";
    const result = rewrite(source);
    expect(result.text).toBe(source);
    expect(result.outcomes[0]?.result).toBe("unhandled");
  });
});
