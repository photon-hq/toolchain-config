import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { photonBlocks } from "../src/index.ts";

const oxlint = fileURLToPath(
  new URL("../../../node_modules/.bin/oxlint", import.meta.url)
);
const preset = fileURLToPath(new URL("../src/index.ts", import.meta.url));

const lint = (files: Record<string, string>): string[] => {
  const dir = mkdtempSync(path.join(tmpdir(), "photon-oxlint-"));
  writeFileSync(
    path.join(dir, "oxlint.config.ts"),
    `import { photon } from ${JSON.stringify(preset)};\nexport default photon({ type: "service", typeAware: false });\n`
  );
  for (const [name, source] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), source);
  }
  let stdout: string;
  try {
    stdout = execFileSync(oxlint, ["--format=json", ...Object.keys(files)], {
      cwd: dir,
      encoding: "utf-8",
    });
  } catch (error) {
    ({ stdout } = error as { stdout: string });
  }
  const report = JSON.parse(stdout) as { diagnostics: { code: string }[] };
  return report.diagnostics.map((d) => d.code);
};

describe("photon", () => {
  it("loads every JS plugin from the preset's own dependencies", () => {
    const codes = lint({
      "a.ts": [
        "// eslint-enable no-console",
        "export const re = /^\\s*=\\s*([^=]*)$/u;",
        'export const b = Buffer.from(new Buffer("x"));',
        'import x from "./node_modules/x/index.js";',
        "export const y = x;",
        "",
      ].join("\n"),
    });
    expect(codes).toStrictEqual(
      expect.arrayContaining([
        "eslint-comments(no-unused-enable)",
        "regexp(no-super-linear-backtracking)",
        "n(no-deprecated-api)",
        "antfu(no-import-node-modules-by-path)",
      ])
    );
  });

  it("caps files at 500 lines of code, but not tests", () => {
    const long = `${Array.from({ length: 501 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`;
    expect(lint({ "long.ts": long })).toContain("eslint(max-lines)");
    expect(lint({ "long.test.ts": long })).not.toContain("eslint(max-lines)");
  });

  it("turns off the vitest style rules it lists", () => {
    const codes = lint({
      "a.test.ts": [
        'import { expect, it } from "vitest";',
        "",
        'it("adds", () => {',
        "  expect(1 + 1).toEqual(2);",
        "});",
        "",
      ].join("\n"),
    });
    expect(codes).not.toContain("vitest(prefer-strict-equal)");
    expect(codes).not.toContain("vitest(require-top-level-describe)");
  });
});

describe(photonBlocks, () => {
  it("names monorepo packages and drops blocks by name", () => {
    const names = Object.keys(
      photonBlocks({
        blocks: { "photon/max-lines": false },
        packages: { "packages/schema": "lib" },
        type: "service",
      })
    );
    expect(names).toContain("photon/type/lib@packages/schema");
    expect(names).not.toContain("photon/max-lines");
  });

  it("rejects an unknown block name", () => {
    expect(() =>
      photonBlocks({ blocks: { "photon/nope": false }, type: "lib" })
    ).toThrow(/Unknown block/u);
  });
});
