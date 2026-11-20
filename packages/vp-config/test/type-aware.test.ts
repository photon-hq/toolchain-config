import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), "photon-consumer-"));
const adapter = path.join(root, "packages/vp-config/src/lint.ts");

const run = (command: string, args: string[], cwd = dir) => {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf-8",
    timeout: 120_000,
  });

  if (result.error || (result.status !== 0 && result.status !== 1)) {
    throw result.error ?? new Error(result.stderr || result.stdout);
  }

  return result;
};

const write = (name: string, contents: string) => {
  mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  writeFileSync(path.join(dir, name), contents);
};

beforeAll(() => {
  const packed = run(
    "pnpm",
    ["--dir", "packages/vp-config", "pack", "--pack-destination", dir],
    root
  );

  if (packed.status !== 0) {
    throw new Error(packed.stderr || packed.stdout);
  }

  write(
    "package.json",
    JSON.stringify({
      private: true,
      type: "module",
      dependencies: {
        "@photon-hq/vp-config": "file:./photon-hq-vp-config-0.1.0.tgz",
        "vite-plus": "1.7.0",
      },
    })
  );

  const installed = run("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--package-lock=false",
  ]);

  if (installed.status !== 0) {
    throw new Error(installed.stderr || installed.stdout);
  }

  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        target: "ES2024",
        module: "NodeNext",
        strict: true,
        noEmit: true,
      },
      include: ["src", "packages"],
    })
  );
}, 120_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Diagnostic {
  code: string;
  filename: string;
  severity: string;
  message: string;
}

const report = (backend: string, files: Record<string, string>) => {
  const options = JSON.stringify({
    type: "service",
    packages: {
      "packages/schema": "lib",
      "packages/cli": "cli",
      "packages/web": "web",
    },
  });

  const vite = backend === "Vite+";
  rmSync(path.join(dir, vite ? "oxlint.config.ts" : "vite.config.ts"), {
    force: true,
  });
  write(
    vite ? "vite.config.ts" : "oxlint.config.ts",
    `import { photon } from ${JSON.stringify(vite ? "@photon-hq/vp-config" : adapter)};\nexport default photon(${options});\n`
  );

  for (const [name, contents] of Object.entries(files)) {
    write(name, contents);
  }

  const result =
    backend === "Vite+"
      ? run(path.join(dir, "node_modules/.bin/vp"), [
          "lint",
          "--format=json",
          ...Object.keys(files),
        ])
      : run(path.join(root, "node_modules/.bin/oxlint"), [
          "--format=json",
          ...Object.keys(files),
        ]);

  // SAFETY: both pinned lint CLIs emit this JSON report for clean files and rule violations.
  return {
    status: result.status,
    diagnostics: (JSON.parse(result.stdout) as { diagnostics: Diagnostic[] })
      .diagnostics,
  };
};

const declarations = `declare function load(): Promise<void>;
declare function onEvent(callback: () => void): void;
declare const worker: { value: number; method(): number };
`;

describe.each(["Vite+", "standalone"])("%s type-aware consumer", (backend) => {
  it("rejects stale directives but retains valid syntax and type-aware suppressions", () => {
    const files: Record<string, string> = {};
    const stale: string[] = [];
    const valid: string[] = [];

    for (const prefix of ["oxlint", "eslint"] as const) {
      for (const form of ["next-line", "line", "block"]) {
        for (const typed of [false, true]) {
          const rule = typed
            ? "typescript/no-floating-promises"
            : "no-debugger";

          const statement = typed ? "load();" : "debugger;";

          for (const used of [false, true]) {
            const scope = {
              "oxlint-false": "src",
              "oxlint-true": "packages/schema/src",
              "eslint-false": "packages/cli/src",
              "eslint-true": "packages/web/src",
            }[`${prefix}-${typed}`];

            const name = `${scope}/${prefix}-${form}-${typed}-${used}.ts`;
            const code = used ? statement : "export const value = 1;";
            const reason = " -- intentional regression fixture";

            const directive = {
              block: `/* ${prefix}-disable ${rule}${reason} */\n${code}\n/* ${prefix}-enable ${rule} */`,
              line: `${code} // ${prefix}-disable-line ${rule}${reason}`,
              "next-line": `// ${prefix}-disable-next-line ${rule}${reason}\n${code}`,
            }[form];

            files[name] = `${typed ? declarations : ""}${directive}\n`;
            (used ? valid : stale).push(name);
          }
        }
      }
    }

    files["src/exception.test.ts"] =
      `${declarations}// oxlint-disable-next-line typescript/unbound-method -- already exempt in tests\nexport const detached = worker.method;\n`;
    stale.push("src/exception.test.ts");
    files["src/debugger.ts"] = "debugger;\n";
    const { status, diagnostics } = report(backend, files);

    const unused = diagnostics.filter(
      (d) =>
        d.message.startsWith("Unused oxlint-disable directive") ||
        d.message.startsWith("Unused eslint-disable directive")
    );

    expect(status).toBe(1);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        filename: "src/debugger.ts",
        code: "eslint(no-debugger)",
        severity: "error",
      })
    );
    expect(unused.map((d) => d.filename).toSorted()).toEqual(stale.toSorted());
    expect(unused.every((d) => d.severity === "error")).toBe(true);
    expect(
      diagnostics.filter(
        (d) =>
          valid.includes(d.filename) &&
          ["eslint(no-debugger)", "typescript(no-floating-promises)"].includes(
            d.code
          )
      )
    ).toEqual([]);
  });

  it("catches promises and detached methods while preserving test exceptions", () => {
    const bad = `${declarations}load();\nonEvent(async () => { await load(); });\nexport const detached = worker.method;\n`;
    const good = `${declarations}await load();\nonEvent(() => { void load(); });\nexport const bound = () => worker.method();\n`;

    const { status, diagnostics } = report(backend, {
      "src/bad.ts": bad,
      "src/good.ts": good,
      "src/bad.test.ts": bad,
      "packages/schema/src/bad.ts": bad,
    });

    const rules = (filename: string) =>
      diagnostics.filter((d) => d.filename === filename).map((d) => d.code);

    for (const filename of ["src/bad.ts", "packages/schema/src/bad.ts"]) {
      expect(rules(filename)).toEqual(
        expect.arrayContaining([
          "typescript(no-floating-promises)",
          "typescript(no-misused-promises)",
          "typescript(unbound-method)",
        ])
      );
    }

    expect(status).toBe(1);
    expect(rules("src/good.ts")).not.toContain(
      "typescript(no-floating-promises)"
    );
    expect(rules("src/good.ts")).not.toContain(
      "typescript(no-misused-promises)"
    );
    expect(rules("src/good.ts")).not.toContain("typescript(unbound-method)");
    expect(rules("src/bad.test.ts")).toContain(
      "typescript(no-floating-promises)"
    );
    expect(rules("src/bad.test.ts")).toContain(
      "typescript(no-misused-promises)"
    );
    expect(rules("src/bad.test.ts")).not.toContain(
      "typescript(unbound-method)"
    );
    expect(
      diagnostics
        .filter((d) =>
          [
            "typescript(no-floating-promises)",
            "typescript(no-misused-promises)",
            "typescript(unbound-method)",
          ].includes(d.code)
        )
        .every((d) => d.severity === "error")
    ).toBe(true);
  });
});
