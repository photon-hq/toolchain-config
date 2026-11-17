import { defineConfig, photon } from "@photon-hq/oxlint-config";
import type { OxlintConfig } from "oxlint";

const config: OxlintConfig = defineConfig(photon({ type: "lib" }));

export default config;
