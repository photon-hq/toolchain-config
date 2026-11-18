# toolchain-configs

Photon's shared lint and format configs. They replace Biome with Oxlint and Oxfmt.

| Package | What it gives you |
| --- | --- |
| `@photon-hq/oxlint-config` | `photon(options)`: Ultracite 8.2.1's Oxlint preset (core and vitest), pinned, with Photon's project types, file roles and extra plugins, as named flat config objects. |
| `@photon-hq/oxfmt-config` | Ultracite's Oxfmt preset with Biome-style import sorting. |
| `@photon-hq/vp-config` | `photon(options)`: the whole Vite+ config, with the same lint objects, the Oxfmt preset, `staged` and `test`. |

The packages install from GitHub Packages, so the consumer needs `@photon-hq:registry=https://npm.pkg.github.com` in its `.npmrc`. They are not published yet.

## Use

```ts
// oxlint.config.ts
import { photon } from "@photon-hq/oxlint-config";

export default photon({ type: "service" });
```

On Vite+, `vite.config.ts` gets the whole config, `lint`, `fmt`, `staged` and `test`, from one call:

```ts
// vite.config.ts
import { photon } from "@photon-hq/vp-config";

export default photon({ type: "lib", packages: { "apps/api": "service" } });
```

Oxfmt without Vite+:

```ts
// oxfmt.config.ts
import photon from "@photon-hq/oxfmt-config";
import { defineConfig } from "oxfmt";

export default defineConfig({ ...photon });
```

A React app: `photon({ type: "web" })`. It adds Ultracite's React rules and the browser environment.

## Change the config

Pass your own [flat config](https://github.com/liangmiQwQ/oxlint-flat-config) objects after the options. They come after Photon's, so they win:

```ts
// oxlint.config.ts
import { photon } from "@photon-hq/oxlint-config";

export default photon(
  { type: "service" },
  { name: "repo/tools", files: ["tools/**"], rules: { "no-console": "off" } }
);
```

To change or drop one of Photon's objects, chain a step by its name. `override` merges `rules` key by key, and `remove` drops the object:

```ts
// oxlint.config.ts
import { photon } from "@photon-hq/oxlint-config";

export default photon({ type: "service" })
  .override("photon/base", { rules: { "no-await-in-loop": "error" } })
  .remove("photon/max-lines");
```

`photon()` returns a [composer](https://github.com/liangmiQwQ/oxlint-flat-config/blob/main/docs/composer.md), which also has `replace`, `append`, `prepend`, `insertBefore`, `insertAfter`, `overrideRules` and `removeRules`. The composer is a thenable, and Oxlint and Vite+ both resolve a thenable default export, so the config file needs no `await`.

On Vite+, the second argument is your own Vite+ config:

```ts
// vite.config.ts
import { photon } from "@photon-hq/vp-config";

export default photon(
  { type: "service" },
  {
    fmt: { printWidth: 100 },
    lint: {
      name: "repo/tools",
      files: ["tools/**"],
      rules: { "no-console": "off" },
    },
    test: { include: ["src/**/*.test.ts"] },
  }
).remove("photon/max-lines");
```

Your `lint` objects come after Photon's. Every other field is deep-merged with Vite's `mergeConfig`: your values win, and arrays are concatenated. The chained steps change the `lint` objects.

`photonConfigs(options)` from `@photon-hq/oxlint-config` returns Photon's objects as an array, so `photonConfigs(options).map((config) => config.name)` lists the names. For `{ type: "service", packages: { "packages/schema": "lib" } }` they are:

```
photon/ignores, photon/options, ultracite/core, ultracite/core/1, ultracite/core/2,
ultracite/vitest/1, photon/base, photon/regexp, photon/node, photon/comments,
photon/imports, photon/max-lines, photon/type/service, photon/type/service/entrypoints,
photon/type/lib@packages/schema, photon/role/tests, photon/role/vitest,
photon/role/scripts, photon/role/config, photon/role/generated
```

shortcut: `oxlint-flat-config` 0.4.0 and `@oxlint-flat-config/composer` 0.3.1 have one maintainer. Both are MIT and pinned exactly, so nothing changes here until we bump them. If the project goes stale, vendor them into this package: the composer is about 270 lines and the flat config builder about 780.

shortcut: Oxlint 1.94 resolves the thenable only because its loader returns the default export from an `async` function. Its docs ask for a plain object. The preset tests export `photon(...)` without `await`, so an Oxlint bump that drops this fails them.

## Options

- `type`: `service`, `lib`, `cli` or `web`. `service` allows several classes per file, and `process.exit` in `src/index`, `src/main` and `src/server`. `cli` allows `process.exit` anywhere. Every type allows it in `scripts/` and `bin/`.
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

`packages/biome-ignore-codemod` rewrites `biome-ignore` comments in git-tracked files to `oxlint-disable` comments and keeps the reason. Then it runs Oxlint and drops the directives that suppress nothing, for example for rules this preset turns off. It is a private workspace package and is not published, so run it from a checkout of this repository. Run it in the repository you migrate, through `pnpm exec` so it finds that repository's `oxlint`. Node 22.18 or later runs the TypeScript source directly.

```sh
CODEMOD=~/toolchain-configs/packages/biome-ignore-codemod/src/codemod.ts
pnpm exec node $CODEMOD --check      # report only
pnpm exec node $CODEMOD              # rewrite and prune
pnpm exec node $CODEMOD --oxlint "vp lint"
```

It leaves a suppression as it is, and counts it as "left for review" in its summary, when it can't convert it safely:

- The comment names a Biome rule that the rule map lacks. The summary lists the rule under `not converted`. The whole comment stays, including its known rules, so review it by hand.
- The suppression is not a lint rule (for example `biome-ignore format:`), or it is a block comment that doesn't close on its line.
- The new `oxlint-disable-next-line` can't go directly above the code: an existing `oxlint-disable-next-line` or `eslint-disable-next-line` is in the way, or a comment ends on the code line.
- The file doesn't parse. The summary lists it under `not parsed` with the parse error, and the codemod leaves the whole file unchanged. Files other than JavaScript and TypeScript, such as `.vue`, `.svelte` and `.astro`, are listed there too.

It rewrites only files git tracks, and it skips tracked files that are deleted from the working tree. A range end (`biome-ignore-end`) for a rule that a `biome-ignore-all` turns off becomes no directive, so the rule stays off for the whole file. It reads comments from [oxc-parser](https://www.npmjs.com/package/oxc-parser), so text in a string, template literal or regex literal is never taken for a comment. It picks the parser from the file extension: `.ts`, `.mts` and `.cts` as TypeScript, `.tsx` as TSX, `.jsx` as JSX, and `.js`, `.mjs` and `.cjs` as JavaScript without JSX. If Oxlint returns no JSON report, the codemod restores every file it wrote and exits 1, so the same command can run again.

## Develop

`pnpm install`, then `pnpm check` builds, lints, formats, type-checks and tests.
