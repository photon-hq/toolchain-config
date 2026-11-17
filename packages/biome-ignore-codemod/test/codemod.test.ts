import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const oxlint = fileURLToPath(
  new URL("../../../node_modules/.bin/oxlint", import.meta.url)
);
const codemod = fileURLToPath(new URL("../src/codemod.ts", import.meta.url));
const preset = fileURLToPath(import.meta.resolve("@photon-hq/oxlint-config"));

describe("biome-ignore codemod", () => {
  it("drops the rules the preset turns off and keeps the rest", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "photon-codemod-"));
    writeFileSync(
      path.join(dir, "oxlint.config.ts"),
      `import { photon } from ${JSON.stringify(preset)};\nexport default photon({ type: "service", typeAware: false });\n`
    );
    writeFileSync(
      path.join(dir, "a.ts"),
      [
        "export const run = async (xs: number[]) => {",
        "  for (const x of xs) {",
        "    // biome-ignore lint/performance/noAwaitInLoops: in order",
        "    await Promise.resolve(x);",
        "  }",
        "  // biome-ignore lint/suspicious/noDebugger lint/performance/noAwaitInLoops: both",
        "  debugger;",
        "};",
        "",
      ].join("\n")
    );
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const summary: unknown = JSON.parse(
      execFileSync(process.execPath, [codemod, "--json", "--oxlint", oxlint], {
        cwd: dir,
        encoding: "utf-8",
      })
    );
    expect(readFileSync(path.join(dir, "a.ts"), "utf-8")).toBe(
      [
        "export const run = async (xs: number[]) => {",
        "  for (const x of xs) {",
        "    await Promise.resolve(x);",
        "  }",
        "  // oxlint-disable-next-line no-debugger -- both",
        "  debugger;",
        "};",
        "",
      ].join("\n")
    );
    expect(summary).toMatchObject({ converted: 3, prunedAsUnused: 2 });
  });

  it("restores every file when Oxlint gives no report", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "photon-codemod-"));
    const source =
      "// biome-ignore lint/suspicious/noDebugger: intentional\ndebugger;\n";
    writeFileSync(path.join(dir, "a.ts"), source);
    execFileSync("git", ["init", "-q"], { cwd: dir });
    expect(() =>
      execFileSync(
        process.execPath,
        [codemod, "--oxlint", path.join(dir, "no-oxlint")],
        { cwd: dir, stdio: "pipe" }
      )
    ).toThrow(/every file was restored/u);
    expect(readFileSync(path.join(dir, "a.ts"), "utf-8")).toBe(source);
  });
});
