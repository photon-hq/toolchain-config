import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { KnipConfiguration } from "knip";
import { describe, expect, it } from "vitest";
import { knip } from "../src/knip.ts";
import type { KnipOptions } from "../src/knip.ts";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

const knipCli = path.join(repoRoot, "node_modules/.bin/knip");

const knipPreset = fileURLToPath(new URL("../src/knip.ts", import.meta.url));

const builtIndex = fileURLToPath(new URL("../dist/index.mjs", import.meta.url));

const builtKnip = fileURLToPath(new URL("../dist/knip.mjs", import.meta.url));

const builtIndexTypes = fileURLToPath(
  new URL("../dist/index.d.mts", import.meta.url)
);

const builtKnipTypes = fileURLToPath(
  new URL("../dist/knip.d.mts", import.meta.url)
);

const ensureBuiltArtifacts = (): void => {
  if (
    existsSync(builtIndex) &&
    existsSync(builtKnip) &&
    existsSync(builtIndexTypes) &&
    existsSync(builtKnipTypes)
  ) {
    return;
  }

  const build = spawnSync(
    "pnpm",
    ["--filter", "@photon-hq/vp-config", "build"],
    {
      cwd: repoRoot,
      encoding: "utf-8",
    }
  );

  if (build.status !== 0) {
    throw build.error ?? new Error(build.stderr || build.stdout);
  }
};

interface JsonIssueGroup {
  file: string;
  binaries?: { name: string }[];
  dependencies?: { name: string }[];
  devDependencies?: { name: string }[];
  exports?: { name: string }[];
  files?: unknown[];
  types?: { name: string }[];
}

interface JsonReport {
  issues: JsonIssueGroup[];
}

interface KnipRunResult {
  report: JsonReport;
  status: number;
}

const runKnip = (
  files: Record<string, string>,
  options: KnipOptions,
  overrides: KnipConfiguration = {}
): KnipRunResult => {
  const dir = mkdtempSync(path.join(tmpdir(), "photon-knip-"));

  writeFileSync(
    path.join(dir, "knip.ts"),
    `import { knip } from ${JSON.stringify(knipPreset)};\nexport default knip(${JSON.stringify(options)}, ${JSON.stringify(overrides)});\n`
  );

  for (const [name, source] of Object.entries(files)) {
    const target = path.join(dir, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, source);
  }

  const run = spawnSync(knipCli, ["--reporter", "json"], {
    cwd: dir,
    encoding: "utf-8",
  });

  if (run.status !== 0 && run.status !== 1) {
    throw run.error ?? new Error(run.stderr || run.stdout);
  }

  // SAFETY: the pinned Knip CLI emits this JSON report shape under --reporter json.
  const report = JSON.parse(run.stdout) as JsonReport;

  return { report, status: run.status };
};

describe(knip, () => {
  it("keeps the built Vite+ and Knip entrypoints decoupled", () => {
    ensureBuiltArtifacts();

    const knipBundle = readFileSync(builtKnip, "utf-8");
    const indexBundle = readFileSync(builtIndex, "utf-8");
    const knipTypes = readFileSync(builtKnipTypes, "utf-8");
    const indexTypes = readFileSync(builtIndexTypes, "utf-8");

    const knipImports = [
      ...knipBundle.matchAll(/from\s+["'](?<spec>[^"']+)["']/g),
    ].map((match) => match.groups?.spec ?? "");

    expect(knipImports.every((spec) => spec.startsWith("node:"))).toBe(true);
    expect(knipBundle).not.toMatch(/vite-plus|ultracite/);
    expect(indexBundle).not.toMatch(/\bknip\b/);
    expect(knipTypes).not.toMatch(/vite-plus|ultracite|oxlint|oxfmt/);
    expect(indexTypes).not.toMatch(/\bknip\b/);
  });

  it("sets includeEntryExports from the project type and merges overrides symmetrically", () => {
    expect(knip({ type: "lib" }).includeEntryExports).toBe(false);
    expect(knip({ type: "service" }).includeEntryExports).toBe(true);
    expect(knip({ type: "cli" }).includeEntryExports).toBe(true);
    expect(knip({ type: "web" }).includeEntryExports).toBe(true);
    expect(knip({ type: "service" }).ignoreExportsUsedInFile).toBe(true);

    const merged = knip(
      {
        ignorePatterns: ["vendor", "!keep.ts"],
        packages: {
          "./packages/cli/": "cli",
          "packages/**": "lib",
          "packages/?dk": "lib",
          "packages/exact-lib": "lib",
        },
        type: "service",
      },
      {
        entry: ["rolldown.config.mjs"],
        ignore: "legacy/**",
        ignoreIssues: { "**/gen/**": ["unlisted"] },
        workspaces: {
          "apps/fanout-webhook": { ignoreBinaries: ["kubectl"] },
          "packages/*": { ignoreDependencies: ["shared-ignored"] },
          "packages/cli": { ignoreBinaries: ["sh"] },
          "packages/group/sdk": { ignoreDependencies: ["@bufbuild/protobuf"] },
          "packages/sdk": { ignoreDependencies: ["zod"] },
          "packages/strict-lib": {
            ignoreDependencies: ["foo"],
            includeEntryExports: true,
          },
          "packages/v?": { ignoreBinaries: ["env"] },
          "packages/{api,web}/*": { ignoreBinaries: ["node"] },
        },
      }
    );

    expect(merged.entry).toBeUndefined();
    expect(merged.ignore).toStrictEqual([
      "**/vendor{,/**}",
      "!**/keep.ts{,/**}",
      "legacy/**",
    ]);
    expect(merged.ignoreIssues?.["**/gen/**"]).toContain("files");
    expect(merged.ignoreIssues?.["**/gen/**"]).toContain("unlisted");
    expect(merged.workspaces).toStrictEqual({
      ".": { entry: ["rolldown.config.mjs"] },
      "apps/fanout-webhook": { ignoreBinaries: ["kubectl"] },
      "packages/*": {
        ignoreDependencies: ["shared-ignored"],
        includeEntryExports: false,
      },
      "packages/**": { includeEntryExports: false },
      "packages/?dk": {
        ignoreDependencies: ["shared-ignored"],
        includeEntryExports: false,
      },
      "packages/cli": {
        ignoreBinaries: ["sh"],
        ignoreDependencies: ["shared-ignored"],
        includeEntryExports: true,
      },
      "packages/exact-lib": {
        ignoreDependencies: ["shared-ignored"],
        includeEntryExports: false,
      },
      "packages/group/sdk": {
        ignoreDependencies: ["@bufbuild/protobuf"],
        includeEntryExports: false,
      },
      "packages/sdk": {
        ignoreDependencies: ["zod"],
        includeEntryExports: false,
      },
      "packages/strict-lib": {
        ignoreDependencies: ["foo"],
        includeEntryExports: true,
      },
      "packages/v?": {
        ignoreBinaries: ["env"],
        ignoreDependencies: ["shared-ignored"],
        includeEntryExports: false,
      },
      "packages/{api,web}/*": {
        ignoreBinaries: ["node"],
        includeEntryExports: false,
      },
    });
  });

  it("handles Photon service conventions and recursive Drizzle schema globs without evaluating drizzle.config.ts", () => {
    const baseFiles = {
      "drizzle.config.ts":
        'throw new Error("DATABASE_URL is required");\n// schema: "./src/ignored-comment.ts"\nexport default { schema: "./src/**/schema.ts" };\n',
      "drizzle.offline.config.ts":
        "export default { dialect: 'postgresql', schema: ['./src/db/tables'] };\n",
      "oxfmt.config.ts": "export default { semi: true };\n",
      "oxlint.config.ts": "export default {};\n",
      "package.json": JSON.stringify({
        name: "svc-fixture",
        private: true,
        type: "module",
      }),
      "scripts/migrate.ts": "export const cliFlag = '--dry-run';\n",
      "src/app.ts": [
        "export const internalHelper = (): number => 1;",
        "export const runApp = (): number => internalHelper();",
        "",
      ].join("\n"),
      "src/db/tables/outbox.ts": "export const outboxTable = { id: 1 };\n",
      "src/events-index.ts": 'import { runApp } from "./app.ts";\nrunApp();',
      "src/gen/message_pb.ts":
        "export const UnusedGeneratedSchema = {};\nexport type UnusedGeneratedType = string;\n",
      "src/index.ts":
        'import { runApp } from "./app.ts";\nimport "./gen/message_pb.ts";\nrunApp();\n',
      "src/users/schema.ts": "export const usersTable = { id: 1 };\n",
      "test/app.e2e.ts": 'import { runApp } from "../src/app.ts";\nrunApp();\n',
      "test/app.test.ts":
        'import { runApp } from "../src/app.ts";\nrunApp();\n',
    };

    const clean = runKnip(baseFiles, { type: "service" });

    expect(clean.status).toBe(0);
    expect(clean.report.issues).toStrictEqual([]);

    const deadFile = runKnip(
      { ...baseFiles, "src/orphan.ts": "export const x = 1;\n" },
      { type: "service" }
    );

    expect(deadFile.status).toBe(1);
    expect(deadFile.report.issues).toStrictEqual([
      expect.objectContaining({
        file: "src/orphan.ts",
        files: expect.arrayContaining([expect.anything()]),
      }),
    ]);

    const deadExport = runKnip(
      {
        ...baseFiles,
        "src/index.ts":
          'import { runApp } from "./app.ts";\nexport const deadEntryExport = 1;\nrunApp();\n',
      },
      { type: "service" }
    );

    expect(deadExport.status).toBe(1);
    expect(deadExport.report.issues).toStrictEqual([
      expect.objectContaining({
        exports: [expect.objectContaining({ name: "deadEntryExport" })],
        file: "src/index.ts",
      }),
    ]);

    const deadDep = runKnip(
      {
        ...baseFiles,
        "package.json": JSON.stringify({
          dependencies: { "unused-pkg": "1.0.0" },
          name: "svc-fixture",
          private: true,
          type: "module",
        }),
      },
      { type: "service" }
    );

    expect(deadDep.status).toBe(1);
    expect(deadDep.report.issues).toStrictEqual([
      expect.objectContaining({
        dependencies: [expect.objectContaining({ name: "unused-pkg" })],
        file: "package.json",
      }),
    ]);
  });

  it("preserves wildcard and exact workspace settings and honors top-level drizzle opt-out", () => {
    const files = {
      "apps/api/drizzle.config.ts":
        'export default { schema: "./src/only-drizzle.ts" };\n',
      "apps/api/package.json": JSON.stringify({
        name: "@fixture/api",
        private: true,
        type: "module",
      }),
      "apps/api/src/index.ts":
        'import { shared } from "@fixture/sdk";\nexport const deadApiExport = shared();\n',
      "apps/api/src/only-drizzle.ts": "export const table = 1;\n",
      "apps/api/vendor/ignored.ts": "export const vendorDead = 1;\n",
      "package.json": JSON.stringify({
        name: "monorepo-fixture",
        private: true,
        type: "module",
      }),
      "packages/cdk/package.json": JSON.stringify({
        dependencies: { zod: "1.0.0" },
        exports: { ".": "./src/index.ts" },
        name: "@fixture/cdk",
        type: "module",
      }),
      "packages/cdk/src/index.ts":
        "export const cdkPublic = (): number => 3;\n",
      "packages/group/sdk/package.json": JSON.stringify({
        dependencies: { "ignored-dep": "1.0.0" },
        exports: { ".": "./src/index.ts" },
        name: "@fixture/group-sdk",
        type: "module",
      }),
      "packages/group/sdk/src/index.ts":
        "export const groupPublic = (): number => 4;\n",
      "packages/sdk/package.json": JSON.stringify({
        dependencies: { zod: "1.0.0" },
        exports: { ".": "./src/index.ts" },
        name: "@fixture/sdk",
        type: "module",
      }),
      "packages/sdk/src/index.ts":
        "export const shared = (): number => 1;\nexport const publicSdkExport = (): number => 2;\n",
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/**\n",
    };

    const res = runKnip(
      files,
      {
        ignorePatterns: ["vendor"],
        packages: { "packages/**": "lib", "packages/?dk": "lib" },
        type: "service",
      },
      {
        drizzle: false,
        workspaces: {
          "packages/group/sdk": { ignoreDependencies: ["ignored-dep"] },
          "packages/sdk": { ignoreDependencies: ["zod"] },
        },
      }
    );

    expect(res.status).toBe(1);
    expect(res.report.issues).toStrictEqual([
      expect.objectContaining({
        file: "apps/api/drizzle.config.ts",
        files: expect.arrayContaining([expect.anything()]),
      }),
      expect.objectContaining({
        file: "apps/api/src/only-drizzle.ts",
        files: expect.arrayContaining([expect.anything()]),
      }),
      expect.objectContaining({
        dependencies: [expect.objectContaining({ name: "zod" })],
        file: "packages/cdk/package.json",
      }),
      expect.objectContaining({
        exports: [expect.objectContaining({ name: "deadApiExport" })],
        file: "apps/api/src/index.ts",
      }),
    ]);

    const depthOrder = knip({
      packages: { "packages/*/*": "lib", "packages/**": "service" },
      type: "lib",
    });

    expect(depthOrder.workspaces).toStrictEqual({
      "packages/**": { includeEntryExports: true },
      "packages/*/*": { includeEntryExports: false },
    });
  });
});
