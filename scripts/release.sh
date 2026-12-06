#!/usr/bin/env bash
# Releases the Apps: sets the version in both Apps, commits, tags app-v<version>
# and pushes. CI builds every platform from the tag and publishes the GitHub
# Release. The rules are in RELEASING.md.
# Usage: scripts/release.sh <version> [--yes]      e.g. scripts/release.sh 0.2.1
set -euo pipefail
cd "$(dirname "$0")/.."

version=${1:?usage: release.sh <version> [--yes]}
yes=${2:-}
tag=app-v$version
fail() { echo "release: $*" >&2; exit 1; }

[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "version must look like 1.2.3"
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || fail "not on main"
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail "there are uncommitted changes"
git fetch -q origin main --tags
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "main is not the same as origin/main; pull or push first"
git rev-parse -q --verify "refs/tags/$tag" >/dev/null && fail "tag $tag already exists"

# Checked before anything is changed: a version half written would block the next run.
grep -q "^const appVersion = " mobile/lib/src/version.dart || fail "mobile/lib/src/version.dart has no appVersion line to write the version to"
current=$(node -p "require('./node-app/package.json').version")
[ "$(printf '%s\n%s\n' "$current" "$version" | sort -V | tail -1)" = "$version" ] && [ "$current" != "$version" ] \
  || fail "$version is not higher than the current $current"
# iOS build number: App Store Connect refuses a build number it already has, so it
# is the number of commits up to the release commit made below, which only grows
# along main. CI gives each Android build its own (github.run_number).
build=$(( $(git rev-list --count HEAD) + 1 ))
previous=$(sed -n 's/^version: *[^+]*+\([0-9]*\).*/\1/p' mobile/pubspec.yaml)
[ "$build" -gt "${previous:-0}" ] || fail "build number $build is not higher than the current ${previous:-0}"

(cd node-app && npm version "$version" --no-git-tag-version --allow-same-version >/dev/null)
sed -i.bak "s/^version: .*/version: $version+$build/" mobile/pubspec.yaml && rm mobile/pubspec.yaml.bak
# The phone App reads its own version from this constant (it tells the user when the phone and the computer differ).
sed -i.bak "s/^const appVersion = .*/const appVersion = '$version';/" mobile/lib/src/version.dart && rm mobile/lib/src/version.dart.bak
grep -q "^const appVersion = '$version';" mobile/lib/src/version.dart || fail "mobile/lib/src/version.dart did not take the version"

git add node-app/package.json node-app/package-lock.json mobile/pubspec.yaml mobile/lib/src/version.dart
git commit -q -m "chore: release App $version"
git tag "$tag"
echo "Committed and tagged $tag ($current → $version, build $build)."

if [ "$yes" != --yes ]; then
  read -r -p "Push main and $tag now? CI will publish the release. [y/N] " answer
  [[ "$answer" =~ ^[yY]$ ]] || { echo "Not pushed. To publish: git push origin main $tag"; exit 0; }
fi
git push origin main "$tag"
echo "Pushed. Progress: https://github.com/zhchxiao123/coderfleet/actions/workflows/app.yml"
