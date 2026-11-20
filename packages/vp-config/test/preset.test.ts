import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ultraciteCore from "ultracite/oxlint/core";
import ultraciteVitest from "ultracite/oxlint/vitest";
import { describe, expect, it } from "vitest";
import { photon, photonConfigs } from "../src/lint.ts";
import type { PhotonOptions } from "../src/lint.ts";

const oxlint = fileURLToPath(
  new URL("../../../node_modules/.bin/oxlint", import.meta.url)
);

const preset = fileURLToPath(new URL("../src/lint.ts", import.meta.url));

interface Diagnostic {
  code: string;
  filename: string;
}

const report = (
  files: Record<string, string>,
  options: Partial<PhotonOptions> = {},
  steps = "",
  extra = ""
): Diagnostic[] => {
  const dir = mkdtempSync(path.join(tmpdir(), "photon-oxlint-"));
  writeFileSync(
    path.join(dir, "oxlint.config.ts"),
    `import { photon } from ${JSON.stringify(preset)};\nexport default photon(${JSON.stringify({ type: "service", ...options, typeAware: false })}${extra})${steps};\n`
  );

  for (const [name, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), source);
  }

  const run = spawnSync(oxlint, ["--format=json", ...Object.keys(files)], {
    cwd: dir,
    encoding: "utf-8",
  });

  if (run.status !== 0 && run.status !== 1) {
    throw run.error ?? new Error(run.stderr);
  }

  // SAFETY: the pinned Oxlint CLI writes this report for clean files and rule violations.
  return (JSON.parse(run.stdout) as { diagnostics: Diagnostic[] }).diagnostics;
};

const lint = (...args: Parameters<typeof report>): string[] =>
  report(...args).map((d) => d.code);

describe(photon, () => {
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

  it("enforces only the selected Landmines rules, including outside test files", () => {
    const diagnostics = report({
      "package.json": '{"type":"module","exports":{"./*":"./src/*.ts"}}',
      "src/subject/value.ts":
        "// A comment.\nexport const value = (): number => 1;\n",
      "test/detached.test.ts":
        'import { value } from "../src/subject/value.js";\nvalue();\n',
      "test/suite.spec.ts": [
        'import { setupServer } from "msw/node";',
        'import { expect, it, vi } from "vitest";',
        "const server = setupServer();",
        "server.listen();",
        'const spy = vi.fn(() => "replacement");',
        'it("waits", async () => {',
        "  await new Promise(resolve => setTimeout(resolve, 20));",
        "  await expect.poll(() => spy.mock.calls).toHaveLength(1);",
        "});",
      ].join("\n"),
      "vitest.config.ts": "export default { test: { retry: 2 } };\n",
    }).filter(({ code }) => code.startsWith("landmines-"));

    expect(new Set(diagnostics.map(({ code }) => code))).toStrictEqual(
      new Set([
        "landmines-structure(colocated-tests)",
        "landmines-structure(package-exports)",
        "landmines-structure(test-file-names)",
        "landmines-testing(no-fixed-sleep)",
        "landmines-testing(no-flake-masking)",
        "landmines-testing(no-test-doubles)",
        "landmines-testing(no-unsignaled-poll)",
        "landmines-testing(strict-msw)",
      ])
    );
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "landmines-structure(package-exports)",
        filename: "src/subject/value.ts",
      })
    );
  });

  it("only flags object spreads with an empty ternary arm", () => {
    const files = {
      "left.ts": "export const x = { ...(ok ? {} : props) };",
      "right.ts": "export const x = { ...((ok ? props : ({}))) };",
      "allowed.ts": [
        "export const x = { ...props, ...(ok ? first : second) };",
        "export const list = items.filter(Boolean).map(String);",
        "export const arg = ok ? {} : props;",
      ].join("\n"),
    };

    expect(
      report(files)
        .filter(({ code }) => code.startsWith("anti-slop"))
        .map(({ filename, code }) => `${filename}: ${code}`)
        .toSorted()
    ).toStrictEqual([
      "left.ts: anti-slop(no-conditional-empty-object-spread)",
      "right.ts: anti-slop(no-conditional-empty-object-spread)",
    ]);
  });

  it("keeps one class per file in a lib package under a service root", () => {
    const options: PhotonOptions = {
      packages: { "packages/schema": "lib" },
      type: "service",
    };

    const twoClasses = "export class A {}\nexport class B {}\n";
    expect(lint({ "a.ts": twoClasses }, options)).not.toContain(
      "eslint(max-classes-per-file)"
    );
    expect(lint({ "packages/schema/a.ts": twoClasses }, options)).toContain(
      "eslint(max-classes-per-file)"
    );
  });

  it("turns off the vitest style rules it lists", () => {
    const test = {
      "a.test.ts": [
        'import { expect, it } from "vitest";',
        "",
        'it("adds", () => {',
        "  expect(1 + 1).toEqual(2);",
        "});",
        "",
      ].join("\n"),
    };

    const offs = [
      "vitest(prefer-strict-equal)",
      "vitest(require-top-level-describe)",
    ];

    expect(lint(test, {}, '.remove("photon/role/vitest")')).toStrictEqual(
      expect.arrayContaining(offs)
    );
    const codes = lint(test);

    for (const code of offs) {
      expect(codes).not.toContain(code);
    }
  });

  it("names every config object, so the composer can change it", () => {
    const names = photonConfigs({
      packages: { "packages/schema": "lib" },
      type: "service",
    }).map((config) => config.name);

    expect(names).toContain("photon/type/lib@packages/schema");
    expect(new Set(names).size).toBe(names.length);
    const long = `${Array.from({ length: 501 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`;
    expect(
      lint({ "long.ts": long }, {}, '.remove("photon/max-lines")')
    ).not.toContain("eslint(max-lines)");
  });

  it("allows process.exit only in service entrypoints, scripts and CLIs", () => {
    const exits = (files: string[], options: Partial<PhotonOptions>) =>
      report(
        Object.fromEntries(files.map((file) => [file, "process.exit(1);\n"])),
        options
      )
        .filter((d) => d.code === "unicorn(no-process-exit)")
        .map((d) => d.filename)
        .toSorted();

    expect(
      exits(["src/index.ts", "src/util.ts", "scripts/a.ts", "bin/b.ts"], {
        type: "service",
      })
    ).toStrictEqual(["src/util.ts"]);
    expect(
      exits(["src/util.ts", "packages/lib/src/index.ts"], {
        packages: { "packages/lib": "lib" },
        type: "cli",
      })
    ).toStrictEqual(["packages/lib/src/index.ts"]);
    expect(exits(["src/index.ts"], { type: "lib" })).toStrictEqual([
      "src/index.ts",
    ]);
  });

  it("keeps React rules out of a non-web package under a web root", () => {
    const hook =
      "declare function useThing(): void;\nexport function run() {\n  useThing();\n}\n";

    expect(
      report(
        { "a.ts": hook, "packages/api/a.ts": hook },
        { packages: { "packages/api": "service" }, type: "web" }
      )
        .filter((d) => d.code === "react-hooks(rules-of-hooks)")
        .map((d) => d.filename)
    ).toStrictEqual(["a.ts"]);
  });

  it("lets a nested package's type win over its outer package", () => {
    const hook =
      "declare function useThing(): void;\nexport function run() {\n  useThing();\n}\n";

    expect(
      report(
        {
          "packages/api/tool/a.ts": "process.exit(1);\n",
          "packages/api/ui/a.ts": hook,
        },
        {
          packages: {
            "packages/api/tool": "cli",
            "packages/api/ui": "web",
            "packages/api": "service",
          },
          type: "web",
        }
      )
        .filter((d) =>
          ["react-hooks(rules-of-hooks)", "unicorn(no-process-exit)"].includes(
            d.code
          )
        )
        .map((d) => `${d.filename} ${d.code}`)
    ).toStrictEqual(["packages/api/ui/a.ts react-hooks(rules-of-hooks)"]);
  });

  it("appends extra config objects after Photon's", () => {
    const files = { "a.ts": "debugger;\nexport {};\n" };
    expect(lint(files)).toContain("eslint(no-debugger)");
    expect(
      lint(
        files,
        {},
        "",
        ', { name: "repo/local", rules: { "no-debugger": "off" } }'
      )
    ).not.toContain("eslint(no-debugger)");
  });

  it("converts every field of Ultracite's presets", () => {
    const presets = [ultraciteCore, ultraciteVitest];
    // fromOxlint keeps rules and each override's files and rules, and ignorePatterns go to photon/ignores. It drops plugins, because flat config enables every built-in plugin, and env, which extends never applied.
    expect(
      new Set(presets.flatMap((config) => Object.keys(config)))
    ).toStrictEqual(
      new Set(["env", "ignorePatterns", "overrides", "plugins", "rules"])
    );

    const overrideKeys = presets.flatMap((config) =>
      (config.overrides ?? []).flatMap((override) => Object.keys(override))
    );

    expect(new Set(overrideKeys)).toStrictEqual(
      new Set(["files", "plugins", "rules"])
    );
  });

  it("matches an ignore pattern without a slash at any depth", () => {
    const files = {
      "a.ts": "debugger;\n",
      "packages/a/vendor/x.ts": "debugger;\n",
    };

    const debuggers = (options: Partial<PhotonOptions>) =>
      lint(files, options).filter((code) => code === "eslint(no-debugger)");

    expect(debuggers({})).toHaveLength(2);
    expect(debuggers({ ignorePatterns: ["vendor"] })).toHaveLength(1);
    expect(debuggers({ ignorePatterns: ["*.ts", "!x.ts"] })).toHaveLength(1);
  });

  it("requires a description above @public outside lib packages", () => {
    const files = {
      "bare-const.ts": "/** @public */\nexport const a = 1;\n",
      "bare-default.ts":
        "/** @public */\nexport default function fn(): number {\n  return 1;\n}\n",
      "bare-enum-member.ts":
        "export enum Kind {\n  /** @public */\n  Alpha = 1,\n}\n",
      "bare-function.ts":
        "/** @public */\nexport function fn(): number {\n  return 1;\n}\n",
      "bare-interface.ts":
        "/** @public */\nexport interface Shape {\n  id: string;\n}\n",
      "bare-type.ts": "/** @public */\nexport type Value = string;\n",
      "code-fence.ts":
        "/**\n * ```ts\n * @public\n * ```\n */\nexport const a = 1;\n",
      "cross-blank-backticks.ts":
        "/**\n * `\n *\n * @public\n * `\n */\nexport const a = 1;\n",
      "cross-fence-backticks.ts":
        "/**\n * `\n * ```ts\n * const x = 1;\n * ```\n * @public\n * `\n */\nexport const a = 1;\n",
      "described-rich.ts":
        "/**\n * Calls {@link Foo} with `foo`.\n * @param x - Input value.\n * @public\n */\nexport const a = (x: number): number => x;\n",
      "described.ts":
        "/**\n * Consumed by stacked PR #2.\n * @public\n */\nexport const a = 1;\n",
      "empty-inline-code.ts":
        "/**\n * ` `\n * @public\n */\nexport const a = 1;\n",
      "fenced-no-prose.ts":
        "/**\n * ```ts\n * const x = 1;\n * ```\n * @public\n */\nexport const a = 1;\n",
      "inline-code.ts":
        "/**\n * Honors `@public` and `` `@public` `` tags.\n */\nexport const a = 1;\n",
      "inline-reason.ts":
        "/** @public consumed by PR #2 */\nexport const a = 1;\n",
      "internal-only.ts":
        "/** @public */\nconst internal = 1;\nexport const a = internal;\n",
      "multi-tag.ts": "/** @beta @public */\nexport const a = 1;\n",
      "multiline-bare.ts": "/**\n * @public\n */\nexport const a = 1;\n",
      "non-jsdoc.ts":
        "/* @public */\n/*** @public ***/\n// @public\n/**\n * Uses @public/pkg.\n */\nexport const a = 1;\n",
      "param-continuation.ts":
        "/**\n * @param value - Input.\n *   More detail on input.\n * @public\n */\nexport const a = (value: number): number => value;\n",
      "param-mention.ts":
        "/** @param mode - Use `@public` for public visibility. */\nexport const a = (mode: string): string => mode;\n",
      "param-reason.ts":
        "/**\n * @param x - arg\n * Reason.\n */\nexport const a = (x: number): number => x;\n",
      "reason-below.ts":
        "/**\n * @public\n * Consumed by PR #2.\n */\nexport const a = 1;\n",
      "scoped-prose.ts":
        "/**\n * @photon-hq/cli consumes this in PR #2.\n * @public\n */\nexport const a = 1;\n",
      "tag-only.ts":
        "/**\n * @public\n * @returns The value.\n */\nexport const a = (): number => 1;\n",
    };

    const expectedMissing = [
      "bare-const.ts",
      "bare-default.ts",
      "bare-enum-member.ts",
      "bare-function.ts",
      "bare-interface.ts",
      "bare-type.ts",
      "cross-blank-backticks.ts",
      "cross-fence-backticks.ts",
      "empty-inline-code.ts",
      "fenced-no-prose.ts",
      "inline-reason.ts",
      "multi-tag.ts",
      "multiline-bare.ts",
      "param-continuation.ts",
      "reason-below.ts",
      "tag-only.ts",
    ];

    const cleanDescribed = new Set([
      "described-rich.ts",
      "described.ts",
      "param-mention.ts",
      "param-reason.ts",
      "scoped-prose.ts",
    ]);

    for (const type of ["service", "cli", "web"] as const) {
      const diagnostics = report(files, { type });

      expect(
        diagnostics
          .filter((d) => d.code === "photon-jsdoc(require-public-description)")
          .map((d) => d.filename)
          .toSorted()
      ).toStrictEqual(expectedMissing);
      expect(
        diagnostics
          .filter((d) => d.filename === "inline-reason.ts")
          .map((d) => d.code)
      ).toContain("jsdoc(empty-tags)");
      expect(
        diagnostics.filter(
          (d) =>
            cleanDescribed.has(d.filename) &&
            (d.code.startsWith("jsdoc(") || d.code.startsWith("photon-jsdoc("))
        )
      ).toStrictEqual([]);
    }

    const libDiagnostics = report(files, { type: "lib" });
    expect(
      libDiagnostics.filter(
        (d) => d.code === "photon-jsdoc(require-public-description)"
      )
    ).toStrictEqual([]);
    expect(
      libDiagnostics.filter(
        (d) =>
          (d.filename.startsWith("bare-") ||
            d.filename === "multiline-bare.ts") &&
          (d.code.startsWith("jsdoc(") || d.code.startsWith("photon-jsdoc("))
      )
    ).toStrictEqual([]);
  });

  it("scopes @public description requirements per monorepo package type", () => {
    const bare = "/** @public */\nexport const a = 1;\n";

    const flagged = (
      files: Record<string, string>,
      options: PhotonOptions
    ): string[] =>
      report(files, options)
        .filter((d) => d.code === "photon-jsdoc(require-public-description)")
        .map((d) => d.filename)
        .toSorted();

    expect(
      flagged(
        {
          "packages/sdk/cli/src/index.ts": bare,
          "packages/sdk/src/index.ts": bare,
          "src/root.ts": bare,
        },
        {
          packages: {
            "packages/sdk": "lib",
            "packages/sdk/cli": "cli",
          },
          type: "service",
        }
      )
    ).toStrictEqual(["packages/sdk/cli/src/index.ts", "src/root.ts"]);

    expect(
      flagged(
        {
          "apps/api/src/index.ts": bare,
          "apps/web/src/index.ts": bare,
          "src/root.ts": bare,
        },
        {
          packages: {
            "apps/api": "service",
            "apps/web": "web",
          },
          type: "lib",
        }
      )
    ).toStrictEqual(["apps/api/src/index.ts", "apps/web/src/index.ts"]);
  });
});
