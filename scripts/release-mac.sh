#!/bin/sh
# Finishes a release on this Mac: builds and tests the programs for Macs, adds them
# to the draft that GitHub made, and publishes it.
#
#   scripts/release-mac.sh v1.2.3
#
# GitHub has too few Macs, and programs for Macs need a signature, which only a Mac
# can make. Do not make this Mac a runner of GitHub instead: anyone could run
# programs on it with a pull request.
set -eu

tag="${1:?Use: scripts/release-mac.sh v1.2.3}"
[ "$(uname)" = Darwin ] || { echo "This needs a Mac." >&2; exit 1; }

here="$(cd "$(dirname "$0")/.." && pwd)"
repository="$(git -C "$here" remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git$##')"
# Someone with several accounts can choose one for this folder.
user="$(git -C "$here" config --get credential.https://github.com.username || true)"
GH_TOKEN="${GH_TOKEN:-$(gh auth token --hostname github.com ${user:+--user "$user"})}"
export GH_TOKEN

if [ "$(gh release view "$tag" --repo "$repository" --json isDraft --jq .isDraft)" != true ]; then
  echo "$tag is already published." >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# A copy of its own, so that nothing unfinished in this folder gets into a release.
git clone -q --depth 1 --branch "$tag" "https://github.com/$repository.git" "$work/source"
cd "$work/source"

# The tests must not find the account of the user.
in_test() { env -u GH_TOKEN "$@"; }
bun install --frozen-lockfile
bun run build darwin-arm64 darwin-x64
in_test RAHARNESS_ARCHIVE=dist/raharness-darwin-arm64.tar.gz bun test --timeout 30000 test/installed.test.ts
# The installer gives the program for Intel only to Macs with Intel, so this one
# says that it is one. Rosetta then runs the program, and must say that it knows AVX,
# as all Macs with Intel do that we support. Bun prints a warning otherwise.
mkdir "$work/intel"
printf '#!/bin/sh\n[ "$*" = -m ] && echo x86_64 || exec /usr/bin/uname "$@"\n' > "$work/intel/uname"
printf '#!/bin/sh\necho 0\n' > "$work/intel/sysctl"
chmod +x "$work/intel/"*
in_test ROSETTA_ADVERTISE_AVX=1 PATH="$work/intel:$PATH" RAHARNESS_ARCHIVE=dist/raharness-darwin-x64.tar.gz bun test --timeout 30000 test/installed.test.ts
# GitHub ran these on Linux only.
in_test bun test --timeout 30000

cd dist
gh release download "$tag" --repo "$repository" --pattern SHA256SUMS
# Without those of an earlier try.
grep -v 'darwin' SHA256SUMS > "$work/SHA256SUMS"
shasum -a 256 raharness-darwin-*.tar.gz >> "$work/SHA256SUMS"
gh release upload "$tag" --repo "$repository" --clobber raharness-darwin-*.tar.gz "$work/SHA256SUMS"
case "$tag" in *-*) latest=false ;; *) latest=true ;; esac
gh release edit "$tag" --repo "$repository" --draft=false --latest="$latest"

# What users do: the public command, in a home folder with nothing in it.
mkdir "$work/home"
curl -fsSL "https://github.com/$repository/releases/download/$tag/install.sh" |
  env -u GH_TOKEN HOME="$work/home" RAHARNESS_VERSION="$tag" sh
[ "v$(HOME="$work/home" "$work/home/.local/bin/raharness" --version)" = "$tag" ]
echo "$tag is published, and its install command works on this Mac."
