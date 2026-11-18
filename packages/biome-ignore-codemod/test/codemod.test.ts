import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const oxlint = fileURLToPath(
  new URL("../../../node_modules/.bin/oxlint", import.meta.url)
);

const codemod = fileURLToPath(new URL("../src/codemod.ts", import.meta.url));

const preset = fileURLToPath(
  new URL("../../vp-config/src/lint.ts", import.meta.url)
);

const suppressed =
  "// biome-ignore lint/suspicious/noDebugger: intentional\ndebugger;\n";

const converted =
  "// oxlint-disable-next-line no-debugger -- intentional\ndebugger;\n";

/** A git repository whose files are all tracked. */
const repo = (files: Record<string, string>): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "photon-codemod-"));

  for (const [file, text] of Object.entries(files)) {
    writeFileSync(path.join(dir, file), text);
  }

  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });

  return dir;
};

const run = (dir: string, args: string[]): string =>
  execFileSync(process.execPath, [codemod, ...args], {
    cwd: dir,
    encoding: "utf-8",
    stdio: "pipe",
  });

describe("biome-ignore codemod", () => {
  it("drops the rules the preset turns off and keeps the rest", () => {
    const dir = repo({
      "a.ts": [
        "export const run = async (xs: number[]) => {",
        "  for (const x of xs) {",
        "    // biome-ignore lint/performance/noAwaitInLoops: in order",
        "    await Promise.resolve(x);",
        "  }",
        "  // biome-ignore lint/suspicious/noDebugger lint/performance/noAwaitInLoops: both",
        "  debugger;",
        "};",
        "",
      ].join("\n"),
      "oxlint.config.ts": `import { photon } from ${JSON.stringify(preset)};\nexport default photon({ type: "service", typeAware: false });\n`,
    });

    const summary: unknown = JSON.parse(
      run(dir, ["--json", "--oxlint", oxlint])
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
    const dir = repo({ "a.ts": suppressed });
    expect(() => run(dir, ["--oxlint", path.join(dir, "no-oxlint")])).toThrow(
      /every file was restored/u
    );
    expect(readFileSync(path.join(dir, "a.ts"), "utf-8")).toBe(suppressed);
  });

  it("leaves untracked files alone", () => {
    const dir = repo({ "a.ts": suppressed });
    writeFileSync(path.join(dir, "scratch.ts"), suppressed);
    run(dir, ["--no-prune"]);
    expect(readFileSync(path.join(dir, "a.ts"), "utf-8")).toBe(converted);
    expect(readFileSync(path.join(dir, "scratch.ts"), "utf-8")).toBe(
      suppressed
    );
  });

  it("skips a tracked file deleted from the working tree", () => {
    const dir = repo({ "a.ts": suppressed, "gone.ts": suppressed });
    rmSync(path.join(dir, "gone.ts"));
    expect(JSON.parse(run(dir, ["--no-prune", "--json"]))).toMatchObject({
      files: 1,
    });
    expect(readFileSync(path.join(dir, "a.ts"), "utf-8")).toBe(converted);
  });

  it("keeps CRLF line endings", () => {
    const crlf = (text: string): string => text.replaceAll("\n", "\r\n");
    const dir = repo({ "a.ts": crlf(suppressed) });
    run(dir, ["--no-prune"]);
    expect(readFileSync(path.join(dir, "a.ts"), "utf-8")).toBe(crlf(converted));
  });

  it("lists a file it can't parse as not parsed and leaves it alone", () => {
    const broken = `${suppressed}const x = ;\n`;
    const dir = repo({ "a.ts": suppressed, "b.ts": broken });
    expect(JSON.parse(run(dir, ["--no-prune", "--json"]))).toMatchObject({
      files: 1,
      notParsed: { "b.ts": "Unexpected token (line 3)" },
    });
    expect(readFileSync(path.join(dir, "b.ts"), "utf-8")).toBe(broken);
  });
});
