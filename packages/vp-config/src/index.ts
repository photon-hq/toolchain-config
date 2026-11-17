import photonFmt from "@photon-hq/oxfmt-config";
import { photon as photonLint } from "@photon-hq/oxlint-config";
import type { PhotonOptions } from "@photon-hq/oxlint-config";
import type { UserConfig } from "oxlint-flat-config/vite-plus";

export { composer } from "@oxlint-flat-config/composer/vite-plus";
export { defineConfig } from "oxlint-flat-config/vite-plus";
export type { PhotonOptions, ProjectType } from "@photon-hq/oxlint-config";

/** The `lint`, `fmt`, `staged` and `test` blocks of a root vite.config.ts, with `lint` as flat config. Pass them to this package's `defineConfig` or `composer`. */
export const photon = (options: PhotonOptions): UserConfig => ({
  fmt: photonFmt,
  lint: photonLint(options),
  staged: { "*": "vp check --fix" },
  test: options.type === "web" ? {} : { environment: "node" },
});
