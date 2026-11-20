import { fileURLToPath } from "node:url";
import { composer } from "@oxlint-flat-config/composer";
import type { Composer } from "@oxlint-flat-config/composer";
import type { ExternalPluginEntry, OxlintConfig, OxlintEnv } from "oxlint";
import { globalIgnores } from "oxlint-flat-config";
import type { ConfigInput, FlatConfigItem } from "oxlint-flat-config";
import ultraciteCore from "ultracite/oxlint/core";
import ultraciteReact from "ultracite/oxlint/react";
import ultraciteVitest from "ultracite/oxlint/vitest";

export type ProjectType = "cli" | "lib" | "service" | "web";

export interface PhotonOptions {
  /** What the repository, or its root package, builds. */
  type: ProjectType;
  /** Types for monorepo packages that differ from `type`, by directory: `{ "packages/schema": "lib" }`. */
  packages?: Record<string, ProjectType>;
  /** Globs to ignore on top of the shared list. Like Oxlint's `ignorePatterns`, `vendor` matches at any depth. */
  ignorePatterns?: string[];
  /** Type-aware rules, which need a TS 7 compatible tsconfig. Defaults to `true`. */
  typeAware?: boolean;
}

const resolvePlugin = (
  name: string,
  specifier: string
): ExternalPluginEntry => ({
  name,
  // Absolute, because Oxlint resolves a bare specifier from the consumer's config, where these aren't installed.
  specifier: fileURLToPath(
    specifier.startsWith(".")
      ? new URL(specifier, import.meta.url)
      : import.meta.resolve(specifier)
  ),
});

const regexpPlugin = resolvePlugin("regexp", "eslint-plugin-regexp");
const nodePlugin = resolvePlugin("n", "eslint-plugin-n");

const commentsPlugin = resolvePlugin(
  "eslint-comments",
  "@eslint-community/eslint-plugin-eslint-comments"
);

const antfuPlugin = resolvePlugin("antfu", "eslint-plugin-antfu");

const sourceExtensions = "{ts,tsx,mts,cts,js,jsx,mjs,cjs}";

const globs: Record<
  "config" | "entrypoints" | "generated" | "scripts" | "tests" | "vitest",
  string[]
> = {
  config: [`**/*.config.${sourceExtensions}`, `**/.*rc.${sourceExtensions}`],
  entrypoints: [`**/src/{index,main,server}.${sourceExtensions}`],
  generated: [
    "**/gen/**",
    "**/generated/**",
    "**/__generated__/**",
    "**/*.gen.*",
    "**/*.generated.*",
  ],
  scripts: ["**/scripts/**", "**/bin/**"],
  tests: [
    `**/*.{test,spec,test-d,spec-d}.${sourceExtensions}`,
    "**/{test,tests,__tests__,__mocks__,fixtures,test-kit}/**",
  ],
  // The files Ultracite's vitest preset applies to.
  vitest: [
    `**/*.{test,spec,test-d,spec-d}.${sourceExtensions}`,
    `**/__tests__/**/*.${sourceExtensions}`,
  ],
};

/** Ultracite's list, plus `src/gen`, where Photon's buf output lives. */
const ignorePatterns: string[] = [
  ...ultraciteCore.ignorePatterns,
  "**/src/gen",
];

const envFor = (type: ProjectType): OxlintEnv =>
  type === "web"
    ? { browser: true, es2024: true }
    : { es2024: true, node: true };

/**
 * An Oxlint preset as flat config: its rules, then one object per override, named `<name>/<n>`.
 * `plugins` is dropped because flat config enables every built-in plugin. `env` and
 * `ignorePatterns` are dropped because Oxlint never applied them through `extends`.
 */
const fromOxlint = (
  name: string,
  { overrides = [], rules }: OxlintConfig
): FlatConfigItem[] => [
  ...(rules === undefined ? [] : [{ name, rules }]),
  ...overrides.map((override, index) => ({
    files: override.files,
    name: `${name}/${index + 1}`,
    rules: override.rules ?? {},
  })),
];

const reactOff = Object.fromEntries(
  Object.keys(ultraciteReact.rules ?? {}).map((rule) => [rule, "off" as const])
);

const typeConfigs = (
  type: ProjectType,
  dir?: string,
  root?: ProjectType
): FlatConfigItem[] => {
  const scope = dir === undefined ? {} : { basePath: dir };

  const name =
    dir === undefined ? `photon/type/${type}` : `photon/type/${type}@${dir}`;

  const configs: FlatConfigItem[] = [
    {
      ...scope,
      env: envFor(type),
      name,
      rules: {
        // ConnectRPC handlers, Restate services and error types are classes. A package of another type under a service root turns it back on.
        ...(type === "service" && { "max-classes-per-file": "off" }),
        ...(type !== "service" &&
          dir !== undefined && { "max-classes-per-file": "error" }),
        // A CLI exits with a status code on purpose. A package of another type under a cli root turns it back on.
        ...(type === "cli" && { "unicorn/no-process-exit": "off" }),
        ...(type !== "cli" &&
          dir !== undefined && { "unicorn/no-process-exit": "error" }),
        "photon-jsdoc/require-public-description":
          type === "lib" ? "off" : "error",
        ...(type === "web" && ultraciteReact.rules),
        // A package of another type under a web root turns the React rules back off.
        ...(root === "web" && type !== "web" && reactOff),
      },
    },
  ];

  if (type === "service") {
    configs.push({
      ...scope,
      files: globs.entrypoints,
      name: `${name}/entrypoints`,
      rules: { "unicorn/no-process-exit": "off" },
    });
  }

  return configs;
};

const sharedConfigs: FlatConfigItem[] = [
  ...fromOxlint("ultracite/core", ultraciteCore),
  ...fromOxlint("ultracite/vitest", ultraciteVitest),
  {
    jsPlugins: [resolvePlugin("photon-jsdoc", "../dist/photon-jsdoc.mjs")],
    name: "photon/base",
    rules: {
      // Restate handlers and migrations await in order on purpose (1,094 suppression comments in the pilots say so).
      "no-await-in-loop": "off",
      // Libraries mark public API exports with bare `@public`; services, CLIs and web apps explain why an unused export stays.
      "photon-jsdoc/require-public-description": "off",
      // `if (value)` on an optional string means "set and not empty" in our env, header and query checks.
      "typescript/strict-boolean-expressions": [
        "error",
        { allowNullableString: true },
      ],
      // Style only, no autofix: adding `u` can make an existing pattern invalid.
      "require-unicode-regexp": "off",
      "unicorn/no-await-expression-member": "off",
      // Ultracite turns it off, but a library or handler that exits takes the whole process down. Service entrypoints, scripts and CLIs turn it back off.
      "unicorn/no-process-exit": "error",
    },
  },
  {
    jsPlugins: [regexpPlugin],
    name: "photon/regexp",
    rules: {
      "regexp/no-contradiction-with-assertion": "error",
      "regexp/no-dupe-disjunctions": "error",
      "regexp/no-empty-alternative": "error",
      "regexp/no-empty-capturing-group": "error",
      "regexp/no-empty-group": "error",
      "regexp/no-empty-lookarounds-assertion": "error",
      "regexp/no-escape-backspace": "error",
      "regexp/no-lazy-ends": "error",
      "regexp/no-misleading-capturing-group": "error",
      "regexp/no-misleading-unicode-character": "error",
      "regexp/no-missing-g-flag": "error",
      "regexp/no-optional-assertion": "error",
      "regexp/no-potentially-useless-backreference": "error",
      "regexp/no-super-linear-backtracking": "error",
      "regexp/no-unused-capturing-group": "error",
      "regexp/no-useless-assertions": "error",
      "regexp/no-useless-dollar-replacements": "error",
      "regexp/optimal-quantifier-concatenation": "error",
      "regexp/strict": "error",
    },
  },
  {
    jsPlugins: [nodePlugin],
    name: "photon/node",
    rules: { "n/no-deprecated-api": "error" },
  },
  {
    jsPlugins: [commentsPlugin],
    name: "photon/comments",
    rules: {
      "eslint-comments/no-aggregating-enable": "error",
      "eslint-comments/no-duplicate-disable": "error",
      "eslint-comments/no-unused-enable": "error",
    },
  },
  {
    jsPlugins: [antfuPlugin],
    name: "photon/imports",
    rules: {
      "antfu/no-import-dist": "error",
      "antfu/no-import-node-modules-by-path": "error",
    },
  },
  {
    jsPlugins: [
      resolvePlugin("anti-slop", "../plugins/anti-slop.generated.mjs"),
    ],
    name: "photon/anti-slop",
    rules: {
      "anti-slop/no-chained-type-assertions": "error",
      "anti-slop/no-conditional-empty-object-spread": "error",
      "anti-slop/no-known-value-widening": "error",
      "anti-slop/no-object-parameters": "error",
      "anti-slop/no-reduce-accumulator-copy": "error",
      "anti-slop/no-reflect-apply": "error",
      "anti-slop/no-reflect-get": "error",
      "anti-slop/no-runtime-typeof": "error",
      "anti-slop/no-unknown-parameters": "error",
      "anti-slop/no-unknown-returns": "error",
      "anti-slop/no-unknown-type-aliases": "error",
      "anti-slop/no-unsafe-dictionary-type": "error",
      "anti-slop/no-widen-then-assert": "error",
      "anti-slop/require-readable-spacing": "error",
      "anti-slop/require-safety-comment-for-type-assertion": "error",
    },
  },
  {
    jsPlugins: [
      resolvePlugin("landmines-testing", "@interfere/landmines/testing"),
      resolvePlugin("landmines-structure", "@interfere/landmines/structure"),
    ],
    name: "photon/landmines",
    rules: {
      "landmines-testing/no-fixed-sleep": "error",
      "landmines-testing/no-flake-masking": "error",
      "landmines-testing/no-test-doubles": "error",
      "landmines-testing/no-unsignaled-poll": "error",
      "landmines-testing/strict-msw": "error",
      "landmines-structure/colocated-tests": "error",
      "landmines-structure/package-exports": "error",
      "landmines-structure/test-file-names": "error",
    },
  },
  {
    name: "photon/max-lines",
    rules: {
      "max-lines": [
        "error",
        { max: 500, skipBlankLines: true, skipComments: true },
      ],
    },
  },
];

const roleConfigs: FlatConfigItem[] = [
  {
    files: globs.tests,
    name: "photon/role/tests",
    rules: {
      "max-lines": "off",
      // Mocks and fixtures are loosely typed on purpose, and a wrong test fails when it runs.
      "promise/avoid-new": "off",
      "require-await": "off",
      "typescript/no-confusing-void-expression": "off",
      "typescript/no-unsafe-argument": "off",
      "typescript/no-unsafe-assignment": "off",
      "typescript/no-unsafe-call": "off",
      "typescript/no-unsafe-member-access": "off",
      "typescript/no-unsafe-return": "off",
      "typescript/no-unsafe-type-assertion": "off",
      "typescript/promise-function-async": "off",
      "typescript/strict-boolean-expressions": "off",
      "typescript/strict-void-return": "off",
      // `expect(mock.method).toHaveBeenCalled()` is the usual false positive.
      "typescript/unbound-method": "off",
      "unicorn/consistent-function-scoping": "off",
      "unicorn/no-useless-undefined": "off",
    },
  },
  {
    files: globs.vitest,
    name: "photon/role/vitest",
    rules: {
      "vitest/consistent-test-it": "off",
      "vitest/max-expects": "off",
      // Suggests `toBeFalsy()` for `toBe(false)`, a weaker assertion.
      "vitest/prefer-to-be-falsy": "off",
      "vitest/prefer-to-be-truthy": "off",
      "vitest/prefer-expect-resolves": "off",
      // `toStrictEqual` fails on class instances and undefined keys that `toEqual` accepts on purpose.
      "vitest/prefer-strict-equal": "off",
      "vitest/require-mock-type-parameters": "off",
      "vitest/require-top-level-describe": "off",
    },
  },
  {
    env: { node: true },
    files: globs.scripts,
    name: "photon/role/scripts",
    rules: { "unicorn/no-process-exit": "off" },
  },
  {
    files: globs.config,
    name: "photon/role/config",
    // Config files import untyped plugin packages.
    rules: {
      "typescript/no-unsafe-assignment": "off",
      "typescript/no-unsafe-call": "off",
      "typescript/no-unsafe-member-access": "off",
    },
  },
  {
    files: globs.generated,
    name: "photon/role/generated",
    rules: { "max-lines": "off" },
  },
];

/** Photon's config as named flat config objects, in order. `photonConfigs(options).map((c) => c.name)` lists the names. */
export const photonConfigs = (options: PhotonOptions): FlatConfigItem[] => [
  globalIgnores(
    [
      ...ignorePatterns,
      // Flat config anchors a pattern without `/` to the config's directory, Oxlint matched it at any depth.
      ...(options.ignorePatterns ?? []).map((pattern) => {
        const negated = pattern.startsWith("!");
        const glob = negated ? pattern.slice(1) : pattern;

        return `${negated ? "!" : ""}${glob.includes("/") ? glob : `**/${glob}`}`;
      }),
    ],
    "photon/ignores"
  ),
  {
    name: "photon/options",
    options: {
      typeAware: options.typeAware ?? true,
      reportUnusedDisableDirectives: "error",
    },
  },
  ...sharedConfigs,
  ...typeConfigs(options.type),
  // Outer packages first, so a nested package's own type wins inside it.
  ...Object.entries(options.packages ?? {})
    .toSorted(([a], [b]) => a.split("/").length - b.split("/").length)
    .flatMap(([dir, type]) => typeConfigs(type, dir, options.type)),
  ...roleConfigs,
];

/** Standalone Oxlint config for this repository and its test fixtures. */
export const photon = (
  options: PhotonOptions,
  ...configs: ConfigInput[]
): Composer =>
  // The composer is a thenable. Oxlint resolves a thenable default export, so oxlint.config.ts needs no `await`.
  composer(photonConfigs(options), ...configs);
