#!/bin/sh
# Prints the version after the newest one that has a tag.
#
#   scripts/next-version.sh patch|minor|major
set -eu

newest="$(git tag --list 'v*' --sort=-v:refname | grep -v -- - | head -n 1)"
newest="${newest#v}"
newest="${newest:-0.0.0}"
major="${newest%%.*}"
rest="${newest#*.}"
minor="${rest%%.*}"
patch="${rest#*.}"

case "${1:-}" in
  major) echo "$((major + 1)).0.0" ;;
  minor) echo "$major.$((minor + 1)).0" ;;
  patch) echo "$major.$minor.$((patch + 1))" ;;
  *) echo "Use: patch, minor or major" >&2; exit 1 ;;
esac
