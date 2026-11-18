#!/usr/bin/env bash
set -euo pipefail

upstream=${1:?Pass a local dmmulroy/anti-slop checkout}
revision=13909c9e07590f5a85d93c62712259fe14a883f7
root=$(cd "$(dirname "$0")/.." && pwd)
dest="$root/packages/vp-config/plugins"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
git -C "$upstream" archive "$revision" src LICENSE | tar -x -C "$temp"
cd "$temp"

node --input-type=module - "$root" > src/anti-slop.generated.ts <<'JS'
import { pathToFileURL } from "node:url";
const { photonConfigs } = await import(pathToFileURL(process.argv[2] + "/packages/vp-config/src/lint.ts"));
const { rules } = photonConfigs({ type: "lib" }).find(config => config.name === "photon/anti-slop");
const entries = [];
console.log('import { eslintCompatPlugin } from "@oxlint/plugins";');
for (const key of Object.keys(rules)) {
  const [, id] = key.split("/");
  const binding = id.replace(/-([a-z])/g, (_, c) => c.toUpperCase()) + "Rule";
  console.log(`import { ${binding} } from "./rules/${id}.ts";`);
  entries.push(`"${id}": ${binding}`);
}
console.log(`export default eslintCompatPlugin({ meta: { name: "anti-slop" }, rules: { ${entries.join(", ")} } });`);
JS

"$root/node_modules/.bin/tsdown" src/anti-slop.generated.ts --format esm --platform node \
  --target es2022 --deps.never-bundle @oxlint/plugins --no-dts --out-dir "$dest" --no-clean
cp LICENSE "$dest/LICENSE"
cp src/vendor/eslint-stylistic/LICENSE "$dest/LICENSE-eslint-stylistic"
