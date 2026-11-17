import type { OxfmtConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

/**
 * Photon's house style: Ultracite's preset (double quotes, semicolons,
 * `trailingComma: "es5"`, printWidth 80). Oxfmt has no `extends`, so spread
 * it into your config.
 */
const photon: OxfmtConfig = {
  ...ultracite,
  ignorePatterns: [...ultracite.ignorePatterns, "**/src/gen"],
  // Biome sorts imports without blank lines between groups; Ultracite's default adds them.
  sortImports: { ...ultracite.sortImports, newlinesBetween: false },
};

export default photon;
