#!/bin/bash
set -euo pipefail

MIN_NODE=22
NODE_DIST=https://nodejs.org/dist/latest-v24.x
NODE_SIGNER='Developer ID Installer: Node.js Foundation (HX7739G8FX)'
PACKAGE=github:suavesav/yolo
TMP=

fail() {
  echo "$1" >&2
  exit 1
}

confirm() {
  local answer=
  [ "$YES" = 1 ] && return 0
  [ -t 0 ] || return 1
  read -r -p "$1 [y/N] " answer || return 1
  [[ "$answer" =~ ^[Yy]([Ee][Ss])?$ ]]
}

have_git() {
  local dir
  dir="$(xcode-select -p 2>/dev/null)" && [ -x "$dir/usr/bin/git" ]
}

install_git() {
  local dir
  dir="$(xcode-select -p 2>/dev/null || true)"
  if [ -n "$dir" ] && [ "$dir" != /Library/Developer/CommandLineTools ]; then
    fail "The selected developer tools at $dir have no git. Run \`sudo xcode-select --reset\`, then this again."
  fi
  echo 'Installing the Xcode command line tools, which include git. Click Install in the window that opens.'
  xcode-select --install || fail 'The command line tools installer did not open. Run `xcode-select --install`, then this again.'
  echo 'Waiting for it to finish. Control-C stops waiting.'
  until have_git; do sleep 5; done
}

ensure_git() {
  have_git || install_git
  git --version >/dev/null || fail 'git does not run; the reason is above. Settle that, then run this again.'
}

node_major() {
  local version
  version="$(node --version 2>/dev/null)" || return 1
  version="${version#v}"
  echo "${version%%.*}"
}

have_node() {
  local major
  major="$(node_major)" && [ "$major" -ge "$MIN_NODE" ] && command -v npx >/dev/null
}

ensure_node() {
  local at sums line sum name question
  have_node && return 0
  at="$(command -v node || true)"
  if [ -n "$at" ] && { [ "$at" != /usr/local/bin/node ] || [ -L "$at" ]; }; then
    fail "yolo needs Node $MIN_NODE or newer with npx. Update the Node at $at the way it was installed, then run this again."
  fi
  question='Install Node from nodejs.org?'
  [ -z "$at" ] || question="Replace the Node at $at with a current one from nodejs.org?"
  confirm "$question It asks for your Mac password." \
    || fail "yolo needs Node $MIN_NODE or newer. Install it from https://nodejs.org, then run this again."

  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  sums="$(curl -fsSL "$NODE_DIST/SHASUMS256.txt")" || fail 'Could not reach nodejs.org.'
  line="$(grep -E '^[0-9a-f]{64}  node-v[0-9.]+\.pkg$' <<<"$sums")" || fail 'nodejs.org lists no macOS installer.'
  sum="${line%% *}"
  name="${line##* }"
  echo "Downloading $name"
  curl -fL --progress-bar -o "$TMP/$name" "$NODE_DIST/$name" || fail "Could not download $name."
  (cd "$TMP" && shasum -a 256 -c - >/dev/null 2>&1 <<<"$sum  $name") || fail "$name does not match its checksum. Nothing was installed."
  pkgutil --check-signature "$TMP/$name" 2>/dev/null | grep -F "$NODE_SIGNER" >/dev/null \
    || fail "$name is not signed by the Node.js Foundation. Nothing was installed."
  sudo installer -pkg "$TMP/$name" -target / || fail 'Node was not installed.'
  rm -rf "$TMP"

  PATH="$PATH:/usr/local/bin"
  hash -r
  have_node || fail 'Node was installed but does not run. Open a new terminal and run this again.'
}

main() {
  local arg
  YES=0
  for arg in "$@"; do
    case "$arg" in
      --yes | -y) YES=1 ;;
      --help | -h)
        echo 'usage: install.sh [dir] [--agent claude|codex] [--yes]'
        echo "Installs git and Node when they are missing, then runs npx $PACKAGE with the same arguments."
        exit 0
        ;;
    esac
  done
  [ "$(uname -s)" = Darwin ] || fail 'yolo needs a Mac: the host and Xcode run on macOS'
  [ "$(id -u)" != 0 ] || fail 'Run this without sudo. It asks for your password if it needs it.'
  if [ ! -t 0 ] && [ -t 1 ]; then exec 0<&1; fi

  ensure_git
  ensure_node
  exec npx --yes "$PACKAGE" "$@"
}

{ main "$@"; }
