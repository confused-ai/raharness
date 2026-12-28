#!/bin/sh
# Writes the notes of a release: how to install it, and what changed.
#
#   scripts/release-notes.sh v1.2.3 owner/repository
set -eu

tag="$1"
address="https://github.com/$2"
# By number, as the commit of an earlier version is only on its tag.
before="$(git tag --list 'v*' --sort=v:refname | grep -v -- - | awk -v tag="$tag" '$0 == tag { print last } { last = $0 }')"

cat <<NOTES
**macOS, Linux and WSL**

\`\`\`sh
curl -fsSL $address/releases/latest/download/install.sh | sh
\`\`\`

**Windows (PowerShell)**

\`\`\`powershell
irm $address/releases/latest/download/install.ps1 | iex
\`\`\`

The same command updates an older version.
NOTES

# The first release has nothing to compare with.
[ -n "$before" ] || exit 0

# Lists the commits of one kind, such as "feat: ..." or "fix(cli): ...".
list() {
  lines="$(git log --no-merges --format=%s "$before..$tag" | sed -nE "s/^$2(\([^)]*\))?!?: /- /p")"
  if [ -n "$lines" ]; then printf '\n## %s\n\n%s\n' "$1" "$lines"; fi
}
list "New" feat
list "Fixed" fix
list "Faster" perf
printf '\n[Everything that changed](%s/compare/%s...%s)\n' "$address" "$before" "$tag"
