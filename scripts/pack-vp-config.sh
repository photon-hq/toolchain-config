#!/usr/bin/env bash
set -euo pipefail

package=packages/vp-config
version="$RELEASE_VERSION$RELEASE_SUFFIX"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT

cp -R "$package/dist" "$package/plugins" "$temp/"
jq --arg version "$version" '.version = $version' "$package/package.json" > "$temp/package.json"
pnpm --dir "$temp" pack --pack-destination "$PACK_DESTINATION"

archive="$PACK_DESTINATION/photon-hq-vp-config-$version.tgz"
tar -xOzf "$archive" package/package.json | jq -e --arg version "$version" '
  .name == "@photon-hq/vp-config" and .version == $version and .publishConfig.registry == "https://npm.pkg.github.com"
'
if [[ "$RELEASE_CHANNEL" == production && "$version" == 0.1.0 ]]; then
  sha256sum --check <<< "ed61c2889353fdc52fecb688eafdebe6dcf2c7a9c21467c72ec40c77a2cff45a  $archive"
fi
