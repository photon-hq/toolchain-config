import { fileURLToPath } from "node:url";
import type {
  ExternalPluginEntry,
  OxlintConfig,
  OxlintEnv,
  OxlintOverride,
} from "oxlint";
import ultraciteCore from "ultracite/oxlint/core";
import ultraciteReact from "ultracite/oxlint/react";
import ultraciteVitest from "ultracite/oxlint/vitest";

export type ProjectType = "cli" | "lib" | "service" | "web";

export interface PhotonOptions {
  /** What the repository, or its root package, builds. */
  type: ProjectType;
  /** Types for monorepo packages that differ from `type`, by directory: `{ "packages/schema": "lib" }`. */
  packages?: Record<string, ProjectType>;
  /** Globs to ignore on top of the shared list. */
  ignorePatterns?: string[];
  /** Replace a named block, or drop it with `false`. `photonBlocks()` lists the names. */
  blocks?: Record<string, OxlintConfig | false>;
  /** Type-aware rules, which need `oxlint-tsgolint` and a TS 7 compatible tsconfig. Defaults to `true`. */
  typeAware?: boolean;
}

const resolvePlugin = (
  name: string,
  specifier: string
): ExternalPluginEntry => ({
  name,
  // Absolute, because Oxlint resolves a bare specifier from the consumer's config, where these aren't installed.
  specifier: fileURLToPath(import.meta.resolve(specifier)),
});

const regexpPlugin = resolvePlugin("regexp", "eslint-plugin-regexp");
const nodePlugin = resolvePlugin("n", "eslint-plugin-n");
const commentsPlugin = resolvePlugin(
  "eslint-comments",
  "@eslint-community/eslint-plugin-eslint-comments"
);
const antfuPlugin = resolvePlugin("antfu", "eslint-plugin-antfu");

/** Every JS plugin the blocks load. Oxlint reads them from `extends`; the root lists them again for tools such as Knip. */
export const jsPlugins: ExternalPluginEntry[] = [
  regexpPlugin,
  nodePlugin,
  commentsPlugin,
  antfuPlugin,
];

const sourceExtensions = "{ts,tsx,mts,cts,js,jsx,mjs,cjs}";

export const globs: Record<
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
export const ignorePatterns: string[] = [
  ...ultraciteCore.ignorePatterns,
  "**/src/gen",
];

const envFor = (type: ProjectType): OxlintEnv =>
  type === "web"
    ? { browser: true, es2024: true }
    : { es2024: true, node: true };

const typeBlock = (type: ProjectType, dir: string): OxlintConfig => {
  const scoped = (patterns: string[]): string[] =>
    dir === "." ? patterns : patterns.map((p) => `${dir}/${p}`);
  const files = scoped(["**"]);
  const overrides: OxlintOverride[] = [{ env: envFor(type), files }];
  if (type === "service") {
    overrides.push(
      {
        files,
        rules: {
          // ConnectRPC handlers, Restate services and error types are classes.
          "max-classes-per-file": "off",
        },
      },
      {
        files: scoped(globs.entrypoints),
        rules: { "unicorn/no-process-exit": "off" },
      }
    );
  }
  if (type !== "service" && dir !== ".") {
    // A service root turns this off for every file, so a package of another type turns it back on.
    overrides.push({ files, rules: { "max-classes-per-file": "error" } });
  }
  if (type === "web") {
    overrides.push({
      files,
      plugins: ultraciteReact.plugins,
      rules: ultraciteReact.rules,
    });
  }
  return { overrides };
};

const staticBlocks: Record<string, OxlintConfig> = {
  "ultracite/core": ultraciteCore,
  "ultracite/vitest": ultraciteVitest,
  "photon/base": {
    rules: {
      // Restate handlers and migrations await in order on purpose (1,094 biome-ignore comments say so).
      "no-await-in-loop": "off",
      // `if (value)` on an optional string means "set and not empty" in our env, header and query checks.
      "typescript/strict-boolean-expressions": [
        "error",
        { allowNullableString: true },
      ],
      // Style only, no autofix: adding `u` can make an existing pattern invalid.
      "require-unicode-regexp": "off",
      "unicorn/no-await-expression-member": "off",
    },
  },
  "photon/regexp": {
    jsPlugins: [regexpPlugin],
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
  "photon/node": {
    jsPlugins: [nodePlugin],
    rules: { "n/no-deprecated-api": "error" },
  },
  "photon/comments": {
    jsPlugins: [commentsPlugin],
    rules: {
      "eslint-comments/no-aggregating-enable": "error",
      "eslint-comments/no-duplicate-disable": "error",
      "eslint-comments/no-unused-enable": "error",
    },
  },
  "photon/imports": {
    jsPlugins: [antfuPlugin],
    rules: {
      "antfu/no-import-dist": "error",
      "antfu/no-import-node-modules-by-path": "error",
    },
  },
  "photon/max-lines": {
    rules: {
      "max-lines": [
        "error",
        { max: 500, skipBlankLines: true, skipComments: true },
      ],
    },
  },
};

const roleBlocks: Record<string, OxlintConfig> = {
  "photon/role/tests": {
    overrides: [
      {
        files: globs.tests,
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
        // Oxlint ignores a plugin's rules in an override that doesn't enable the plugin.
        plugins: ["vitest"],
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
    ],
  },
  "photon/role/scripts": {
    overrides: [
      {
        env: { node: true },
        files: globs.scripts,
        rules: { "unicorn/no-process-exit": "off" },
      },
    ],
  },
  "photon/role/config": {
    overrides: [
      {
        files: globs.config,
        // Config files import untyped plugin packages.
        rules: {
          "typescript/no-unsafe-assignment": "off",
          "typescript/no-unsafe-call": "off",
          "typescript/no-unsafe-member-access": "off",
        },
      },
    ],
  },
  "photon/role/generated": {
    overrides: [{ files: globs.generated, rules: { "max-lines": "off" } }],
  },
};

/** The named blocks `photon()` extends, in order. Later blocks win. */
export const photonBlocks = (
  options: PhotonOptions
): Record<string, OxlintConfig> => {
  const named: Record<string, OxlintConfig> = {
    ...staticBlocks,
    [`photon/type/${options.type}`]: typeBlock(options.type, "."),
  };
  for (const [dir, type] of Object.entries(options.packages ?? {})) {
    named[`photon/type/${type}@${dir}`] = typeBlock(type, dir);
  }
  Object.assign(named, roleBlocks);
  const unknown = Object.keys(options.blocks ?? {}).find(
    (name) => !(name in named)
  );
  if (unknown !== undefined) {
    throw new Error(
      `Unknown block "${unknown}". Known blocks: ${Object.keys(named).join(", ")}`
    );
  }
  const blocks: Record<string, OxlintConfig> = {};
  for (const [name, block] of Object.entries(named)) {
    const replacement = options.blocks?.[name];
    if (replacement !== false) {
      blocks[name] = replacement ?? block;
    }
  }
  return blocks;
};

/**
 * A complete root config. Oxlint doesn't inherit `env`, `globals`, `settings`,
 * `ignorePatterns` or `options` through `extends`, so they are set here.
 */
export const photon = (options: PhotonOptions): OxlintConfig => ({
  env: envFor(options.type),
  extends: Object.values(photonBlocks(options)),
  ignorePatterns: [...ignorePatterns, ...(options.ignorePatterns ?? [])],
  jsPlugins,
  options: { typeAware: options.typeAware ?? true },
});
