import { composer } from "@oxlint-flat-config/composer/vite-plus";
import type { Composer } from "@oxlint-flat-config/composer/vite-plus";
import photonFmt from "@photon-hq/oxfmt-config";
import { photonConfigs } from "@photon-hq/oxlint-config";
import type { PhotonOptions } from "@photon-hq/oxlint-config";
import type { UserConfig } from "oxlint-flat-config/vite-plus";
import { mergeConfig } from "vite-plus";
import type { UserConfig as ViteUserConfig } from "vite-plus";

export type { PhotonOptions, ProjectType } from "@photon-hq/oxlint-config";

/**
 * Photon's whole Vite+ config: `export default photon({ type: "lib" })` in vite.config.ts.
 * `config` goes on top: its `lint` objects come after Photon's, and its other fields are
 * deep-merged with Vite's `mergeConfig`, so its values win and arrays are concatenated.
 * Chain `.override(name, patch)` or `.remove(name)` to change one of Photon's lint objects by name.
 */
export const photon = (
  options: PhotonOptions,
  { lint, ...config }: UserConfig = {}
): Composer<ViteUserConfig> =>
  // Vite+ awaits a thenable default export, so vite.config.ts needs no `await`.
  composer({
    ...mergeConfig(
      {
        fmt: photonFmt,
        staged: { "*": "vp check --fix" },
        test: options.type === "web" ? {} : { environment: "node" },
      },
      config
    ),
    lint: [photonConfigs(options), lint ?? []],
  });
