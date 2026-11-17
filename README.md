# toolchain-configs

Photon's shared lint and format configs. They replace Biome with Oxlint and Oxfmt.

| Package | What it gives you |
| --- | --- |
| `@photon-hq/oxlint-config` | `photon(options)`: Ultracite 8.2.1's Oxlint preset (core and vitest), pinned, with Photon's project types, file roles and extra plugins. Also the `photon-biome-ignore-codemod` CLI. |
| `@photon-hq/oxfmt-config` | Ultracite's Oxfmt preset with Biome-style import sorting. |
| `@photon-hq/vp-config` | The `lint`, `fmt`, `staged` and `test` blocks for a Vite+ `vite.config.ts`. |

The packages install from GitHub Packages, so the consumer needs `@photon-hq:registry=https://npm.pkg.github.com` in its `.npmrc`. They are not published yet.

## Use

A service with plain Oxlint and Oxfmt:

```ts
// oxlint.config.ts
import { photon } from "@photon-hq/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig(photon({ type: "service" }));
```

```ts
// oxfmt.config.ts
import photon from "@photon-hq/oxfmt-config";
import { defineConfig } from "oxfmt";

export default defineConfig({ ...photon });
```

A library monorepo on Vite+, with one service package:

```ts
// vite.config.ts
import { photon } from "@photon-hq/vp-config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  ...photon({ type: "lib", packages: { "apps/api": "service" } }),
});
```

A React app: `photon({ type: "web" })`. It adds Ultracite's React rules and the browser environment.

## Options

- `type`: `service`, `lib`, `cli` or `web`. `service` allows several classes per file, and `process.exit` in `src/index`, `src/main` and `src/server`.
- `packages`: a type per monorepo directory, when it differs from `type`.
- `ignorePatterns`: globs to ignore on top of the shared list.
- `blocks`: replace a named block, or drop it with `false`. `photonBlocks(options)` lists the names, for example `photon/max-lines` and `photon/role/tests`.
- `typeAware`: type-aware rules, on by default.

## Type-aware lint and type check

Photon uses tsgo, the TypeScript 7 native compiler, wherever we choose the tool:

| Path | Backend |
| --- | --- |
| `oxlint` with `@photon-hq/oxlint-config` | `oxlint-tsgolint` 7.0.2007, built on tsgo. It is a required peer, so pnpm and npm install it and link `node_modules/.bin/tsgolint`, which Oxlint runs. |
| `vp lint` and `vp check` with `@photon-hq/vp-config` | Vite+'s default, which `vp-config` leaves alone. vite-plus 1.7.0 points Oxlint at its bundled `tsrs-lint` (`tsrs` 7.1.0-beta.tsrs2) instead of `oxlint-tsgolint`. |
| Type check | `tsc --noEmit` from `typescript` 7. Its `tsc` is the tsgo binary; the `tsgo` command name only exists in the older `@typescript/native-preview` builds. |

## Move off Biome

`photon-biome-ignore-codemod` rewrites `biome-ignore` comments in git-tracked files to `oxlint-disable` comments and keeps the reason. Then it runs Oxlint and drops the directives that suppress nothing, for example for rules this preset turns off.

```sh
pnpm exec photon-biome-ignore-codemod --check      # report only
pnpm exec photon-biome-ignore-codemod              # rewrite and prune
pnpm exec photon-biome-ignore-codemod --oxlint "vp lint"
```

## Develop

`pnpm install`, then `pnpm check` builds, lints, formats, type-checks and tests.
