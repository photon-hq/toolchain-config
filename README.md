# toolchain-config

`@photon-hq/vp-config` is the only shared config package. It configures Vite+ with Ultracite 8.2.1's Oxlint rules, Photon's project types and file roles, and Ultracite's Oxfmt preset with Biome-style import sorting. The lint and format presets are internal modules, not separate installs or subpath exports.

## Use

The package is not published yet. To try it locally, run `pnpm install --frozen-lockfile`, `pnpm build`, then `pnpm --filter @photon-hq/vp-config pack --pack-destination /tmp` in this checkout. In your project:

```sh
pnpm add -D /tmp/photon-hq-vp-config-0.1.0.tgz vite-plus@1.7.0
```

One call supplies `lint`, `fmt`, `staged` and `test`:

```ts
// vite.config.ts
import { photon } from "@photon-hq/vp-config";

export default photon({ type: "lib", packages: { "apps/api": "service" } });
```

Run `pnpm exec vp lint` and `pnpm exec vp fmt --check` from the project root. No separate lint or format config file is needed.

A React app: `photon({ type: "web" })`. It adds Ultracite's React rules and the browser environment.

## Change the config

Pass your own Vite+ config as the second argument:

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
)
  .override("photon/base", { rules: { "no-await-in-loop": "error" } })
  .remove("photon/max-lines");
```

Your `lint` objects come after Photon's. Every other field is deep-merged with Vite's `mergeConfig`: your values win, and arrays are concatenated. The [composer](https://github.com/liangmiQwQ/oxlint-flat-config/blob/main/docs/composer.md) operates on the named lint objects: `override` merges rules by key, and `remove` drops an object. Vite+ awaits the composer, so the config file needs no `await`.

For `{ type: "service", packages: { "packages/schema": "lib" } }`, the lint objects are:

```
photon/ignores, photon/options, ultracite/core, ultracite/core/1, ultracite/core/2,
ultracite/vitest/1, photon/base, photon/regexp, photon/node, photon/comments,
photon/imports, photon/anti-slop, photon/landmines, photon/max-lines, photon/type/service, photon/type/service/entrypoints,
photon/type/lib@packages/schema, photon/role/tests, photon/role/vitest,
photon/role/scripts, photon/role/config, photon/role/generated
```

shortcut: `oxlint-flat-config` 0.4.0 and `@oxlint-flat-config/composer` 0.3.1 have one maintainer. Both are MIT and pinned exactly, so nothing changes here until we bump them. If the project goes stale, vendor them into this package: the composer is about 270 lines and the flat config builder about 780.

`photon/landmines` enables eight [Landmines](https://github.com/interfere-inc/landmines#rules) rules as errors for every project type:

- `landmines-testing`: `no-fixed-sleep`, `no-flake-masking`, `no-test-doubles`, `no-unsignaled-poll`, and `strict-msw`.
- `landmines-structure`: `colocated-tests`, `package-exports`, and `test-file-names`.

The rules decide which files to check; they are not limited to test files. For example, retry settings in Vitest config and unrestricted source exports in a package manifest can both produce diagnostics. The preset does not load the Landmines style or types plugins.

`photon/anti-slop` enables the [15 generic rules listed in the preset](packages/vp-config/src/lint.ts). The plugin omits `no-array-filter-map`, `no-module-mocking`, `no-shape-in-symbol-names`, and all Effect rules. For example, both `{ ...(ok ? { value } : {}) }` and `{ ...(ok ? {} : { value }) }` are errors. There is no autofix: setting `value` to `undefined` still creates an own property.

`photon-jsdoc/require-public-description` is an error in `service`, `cli` and `web` packages, and off in `lib` packages (including `packages` directory overrides). Any JSDoc block with `@public` must explain why the export is public on description lines above `@public`, keeping the `@public` line itself empty for `jsdoc/empty-tags`:

```ts
/**
 * Consumed by stacked PR #2.
 * @public
 */
export const helper = () => {};
```

## Options

- `type`: `service`, `lib`, `cli` or `web`. `service` allows several classes per file, and `process.exit` in `src/index`, `src/main` and `src/server`. `cli` allows `process.exit` anywhere. Every type allows it in `scripts/` and `bin/`. `lib` allows bare `/** @public */` without a description.
- `packages`: a type per monorepo directory, when it differs from `type`.
- `ignorePatterns`: globs to ignore on top of the shared list. A pattern without `/`, like `vendor`, matches at any depth.
- `typeAware`: type-aware rules, on by default.

## Type-aware lint and type check

Photon uses tsgo, the TypeScript 7 native compiler, wherever we choose the tool:

| Path | Backend |
| --- | --- |
| This repository's self-lint (`pnpm lint`) | Standalone Oxlint with `oxlint-tsgolint` 7.0.2007, built on tsgo. |
| `vp lint` and `vp check` with `@photon-hq/vp-config` | Vite+'s default, which `vp-config` leaves alone. vite-plus 1.7.0 points Oxlint at its bundled `tsrs-lint` (`tsrs` 7.1.0-beta.tsrs2) instead of `oxlint-tsgolint`. |
| Type check | `tsc --noEmit` from `typescript` 7. Its `tsc` is the tsgo binary; the `tsgo` command name only exists in the older `@typescript/native-preview` builds. |

## Move off Biome

Unused `oxlint-disable` and supported `eslint-disable` directives are errors, including block, same-line and next-line forms. An upgrade can fail lint when a rule no longer reports a problem or a file role already turns it off. Remove only the obsolete directive (or obsolete rule from a multi-rule directive); keep valid suppressions and their reasons. Check with the same type-aware mode as CI: syntax-only lint can make a needed type-aware suppression look unused. Do not disable type-aware lint or compiler checks to get a passing migration.

`packages/biome-ignore-codemod` rewrites `biome-ignore` comments in git-tracked files to `oxlint-disable` comments and keeps the reason. Then it runs Oxlint and drops the directives that suppress nothing, for example for rules this preset turns off. It is a private workspace package and is not published, so run it from a checkout of this repository. Run it in the repository you migrate, through `pnpm exec` so it finds that repository's `oxlint`. Node 22.18 or later runs the TypeScript source directly.

```sh
CODEMOD=~/toolchain-config/packages/biome-ignore-codemod/src/codemod.ts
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

The type-aware regression suite packs the public entry and installs it with Vite+ 1.7.0 once in an isolated temporary consumer. It checks real diagnostics through `vp lint` and the internal standalone Oxlint adapter, including clean controls, test exceptions and unused suppressions. Run it alone after building with `pnpm exec vitest run packages/vp-config/test/type-aware.test.ts`.

The private anti-slop bundle is built from [dmmulroy/anti-slop at `13909c9`](https://github.com/dmmulroy/anti-slop/tree/13909c9e07590f5a85d93c62712259fe14a883f7); it includes the upstream readable-spacing adaptation of ESLint Stylistic's padding rule. To reproduce it, run `bash scripts/vendor-anti-slop.sh /path/to/anti-slop` with that commit available locally. The script uses the repository's locked bundler and copies both MIT notices. Consumers need neither the installer nor the upstream checkout.
