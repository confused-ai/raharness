#!/bin/sh
# Installs or updates raharness on macOS, Linux, and Windows with WSL.
#
#   curl -fsSL https://github.com/__REPOSITORY__/releases/latest/download/install.sh | sh
#
# RAHARNESS_VERSION=v1.2.3    installs that version instead of the latest
# RAHARNESS_HOME, RAHARNESS_BIN    other folders for the program and the command
# RAHARNESS_APPS    another folder for the app with the icon, on macOS
set -eu

repository="__REPOSITORY__"
home="${RAHARNESS_HOME:-$HOME/.local/share/raharness}"
bin="${RAHARNESS_BIN:-$HOME/.local/bin}"
apps="${RAHARNESS_APPS:-$HOME/Applications}"
version="${RAHARNESS_VERSION:-latest}"

fail() {
  echo "raharness was not installed: $1" >&2
  exit 1
}

# The app opens the command in Terminal and shows notifications with our icon.
# raharness also works without it.
add_app() {
  app="$apps/Raharness.app"
  new="$home/Raharness.app"
  # An older version had a link there, which may lead nowhere now.
  if [ -e "$app" ] && [ ! -e "$app/Contents/Resources/program" ] && [ ! -L "$app/Contents/Resources/program" ]; then
    echo "$app was left as it is, because this installer did not make it."
    return
  fi
  echo "$bin/raharness" >"$new/Contents/Resources/program"
  # From macOS 26 on the system rounds icons itself.
  if [ "$(sw_vers -productVersion | cut -d . -f 1)" -ge 26 ]; then
    cp "$new/Contents/Resources/raharness-square.icns" "$new/Contents/Resources/raharness.icns"
  fi
  # Last, as a change after it would break the signature.
  if codesign --force --sign - "$new" 2>/dev/null && mkdir -p "$apps" && rm -rf "$app" && mv "$new" "$app"; then
    touch "$app" # So that the Finder reads the icon again.
    echo "Added the app $app"
  else
    echo "The app could not be added to $apps. The command works without it."
  fi
}

# In a function, so that a download that breaks off runs nothing.
main() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "there is no build for $(uname -s). On Windows, use install.ps1." ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) arch=arm64 ;;
    x86_64 | amd64) arch=x64 ;;
    *) fail "there is no build for $(uname -m) processors." ;;
  esac
  # A shell under Rosetta says x86_64 on a Mac with an Apple chip.
  if [ "$os" = darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then
    arch=arm64
  fi
  libc=""
  if [ "$os" = linux ] && ls /lib/ld-musl-* >/dev/null 2>&1; then
    libc="-musl"
    if ! ls /usr/lib/libstdc++.so.6 >/dev/null 2>&1; then
      fail "it needs libstdc++. Install that first: apk add libstdc++"
    fi
  fi
  archive="raharness-$os-$arch$libc.tar.gz"

  if [ -n "${RAHARNESS_DOWNLOADS:-}" ]; then
    from="$RAHARNESS_DOWNLOADS" # Another address, for tests and mirrors.
  elif [ "$version" = latest ]; then
    from="https://github.com/$repository/releases/latest/download"
  else
    from="https://github.com/$repository/releases/download/$version"
  fi

  # Next to its final place, so that moving it there is one step.
  mkdir -p "$(dirname "$home")" "$bin"
  if [ -e "$home" ] && [ ! -e "$home/raharness" ]; then
    fail "$home exists, but is not an installation of raharness."
  fi
  if [ -e "$bin/raharness" ] && [ ! -L "$bin/raharness" ]; then
    fail "$bin/raharness exists, and this installer did not make it."
  fi
  work="$(mktemp -d "$home.new.XXXXXX")"
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' INT TERM

  echo "Downloading $archive ..."
  curl -fsSL "$from/$archive" -o "$work/$archive" || fail "$from/$archive could not be downloaded."
  curl -fsSL "$from/SHA256SUMS" -o "$work/SHA256SUMS" || fail "$from/SHA256SUMS could not be downloaded."
  expected="$(awk -v name="$archive" '$2 == name { print $1 }' "$work/SHA256SUMS")"
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$work/$archive" | cut -d ' ' -f 1)"
  else
    actual="$(shasum -a 256 "$work/$archive" | cut -d ' ' -f 1)"
  fi
  if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
    fail "the checksum of the download is wrong. Try again."
  fi

  tar -xzf "$work/$archive" -C "$work"
  "$work/raharness/raharness" --version >/dev/null || fail "the program does not start on this computer."
  if [ -e "$home" ]; then mv "$home" "$work/old"; fi
  mv "$work/raharness" "$home"
  ln -sf "$home/raharness" "$bin/raharness"

  echo "Installed raharness $("$bin/raharness" --version) as $bin/raharness"
  if [ -d "$home/Raharness.app" ]; then add_app; fi
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) echo "Add it to your PATH, in ~/.zshrc or ~/.bashrc:  export PATH=\"$bin:\$PATH\"" ;;
  esac
  if [ "$os" = linux ] && ! command -v bwrap >/dev/null 2>&1; then
    echo "Shell commands need bubblewrap. Install it with your package manager, for example: sudo apt install bubblewrap"
  fi
  if [ ! -e "$HOME/.raharness/.env" ]; then
    echo "Next, add your own API key: raharness setup"
  fi
}

main
