# toolchain-configs

Photon's shared lint and format configs. They replace Biome with Oxlint and Oxfmt.

| Package | What it gives you |
| --- | --- |
| `@photon-hq/oxlint-config` | `photon(options)`: Ultracite 8.2.1's Oxlint preset (core and vitest), pinned, with Photon's project types, file roles and extra plugins, as named flat config objects. Also `defineConfig`, `composer` and the `photon-biome-ignore-codemod` CLI. |
| `@photon-hq/oxfmt-config` | Ultracite's Oxfmt preset with Biome-style import sorting. |
| `@photon-hq/vp-config` | The `lint`, `fmt`, `staged` and `test` blocks for a Vite+ `vite.config.ts`. |

The packages install from GitHub Packages, so the consumer needs `@photon-hq:registry=https://npm.pkg.github.com` in its `.npmrc`. They are not published yet.

## Use

A service with plain Oxlint and Oxfmt:

```ts
// oxlint.config.ts
import { defineConfig, photon } from "@photon-hq/oxlint-config";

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
import { defineConfig, photon } from "@photon-hq/vp-config";

export default defineConfig(
  photon({ type: "lib", packages: { "apps/api": "service" } })
);
```

A React app: `photon({ type: "web" })`. It adds Ultracite's React rules and the browser environment.

## Change the config

`photon()` returns an array of [oxlint-flat-config](https://github.com/liangmiQwQ/oxlint-flat-config) objects, each with a `name`. To change one, pass the array to `composer` and change the object by name. `override` merges `rules` key by key, and `remove` drops the object:

```ts
// oxlint.config.ts
import { composer, photon } from "@photon-hq/oxlint-config";

export default await composer(photon({ type: "service" }))
  .override("photon/base", { rules: { "no-await-in-loop": "error" } })
  .remove("photon/max-lines")
  .append({ files: ["tools/**"], rules: { "no-console": "off" } });
```

On Vite+, import `composer` from `@photon-hq/vp-config` instead. It takes the whole config and changes its `lint` block:

```ts
// vite.config.ts
import { composer, photon } from "@photon-hq/vp-config";

export default await composer(photon({ type: "service" })).remove(
  "photon/max-lines"
);
```

`photon(options).map((config) => config.name)` lists the names. For `{ type: "service", packages: { "packages/schema": "lib" } }` they are:

```
photon/ignores, photon/options, ultracite/core, ultracite/core/1, ultracite/core/2,
ultracite/vitest/1, photon/base, photon/regexp, photon/node, photon/comments,
photon/imports, photon/max-lines, photon/type/service, photon/type/service/entrypoints,
photon/type/lib@packages/schema, photon/role/tests, photon/role/vitest,
photon/role/scripts, photon/role/config, photon/role/generated
```

The [composer docs](https://github.com/liangmiQwQ/oxlint-flat-config/blob/main/docs/composer.md) list the other steps (`replace`, `insertBefore`, `insertAfter`, `overrideRules`, `removeRules`).

shortcut: `oxlint-flat-config` 0.4.0 and `@oxlint-flat-config/composer` 0.3.1 have one maintainer. Both are MIT and pinned exactly, so nothing changes here until we bump them. If the project goes stale, vendor them into this package: the composer is about 270 lines and the flat config builder about 780.

## Options

- `type`: `service`, `lib`, `cli` or `web`. `service` allows several classes per file, and `process.exit` in `src/index`, `src/main` and `src/server`.
- `packages`: a type per monorepo directory, when it differs from `type`.
- `ignorePatterns`: globs to ignore on top of the shared list. A pattern without `/`, like `vendor`, matches at any depth.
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
