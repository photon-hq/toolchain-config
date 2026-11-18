import type { OxfmtConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

const photon: OxfmtConfig = {
  ...ultracite,
  ignorePatterns: [...ultracite.ignorePatterns, "**/src/gen"],
  // Biome sorts imports without blank lines between groups; Ultracite's default adds them.
  sortImports: { ...ultracite.sortImports, newlinesBetween: false },
};

export default photon;
