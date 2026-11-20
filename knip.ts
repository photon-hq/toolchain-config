import { knip } from "./packages/vp-config/src/knip.ts";
import type { KnipConfiguration } from "./packages/vp-config/src/knip.ts";

// Oxlint JS plugins in packages/vp-config/src/lint.ts are resolved through
// import.meta.resolve(specifier) rather than static imports, and root
// oxlint.config.ts imports that source file directly across workspace bounds.
const resolvedOxlintPlugins = [
  "@eslint-community/eslint-plugin-eslint-comments",
  "eslint-plugin-antfu",
  "eslint-plugin-n",
  "eslint-plugin-regexp",
];

// isolatedDeclarations needs the type of a default export.
const config: KnipConfiguration = knip(
  {
    packages: { "packages/biome-ignore-codemod": "cli" },
    type: "lib",
  },
  {
    workspaces: {
      ".": {
        ignoreDependencies: resolvedOxlintPlugins,
      },
      "packages/vp-config": {
        ignoreDependencies: [...resolvedOxlintPlugins, "@interfere/landmines"],
      },
    },
  }
);

export default config;
