#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

PROFILE=build/installed.mobileprovision
DEFERRED=build/reinstall-deferred
INSTALLED_KEY=build/installed-key
export PROFILE_MIN_DAYS=6

key_current() {
  local key
  key="$(node host/mac-key.mjs --read 2>/dev/null || true)"
  [ -z "$key" ] || [ "$(cat "$INSTALLED_KEY" 2>/dev/null || true)" = "$key" ]
}

if [ -f "$PROFILE" ]; then
  days="$(host/profile-days.sh "$PROFILE" || true)"
  if [ -n "$days" ] && [ "$days" -ge "$PROFILE_MIN_DAYS" ] && key_current; then
    rm -f "$DEFERRED"
    exit 0
  fi
fi

defer() {
  if [ ! -f "$DEFERRED" ] || [ "$(cat "$DEFERRED")" != "$1" ]; then
    echo "$(date '+%F %T') $1; waiting"
    mkdir -p build
    echo "$1" >"$DEFERRED"
  fi
  exit 0
}

console="$(ioreg -d1 -n Root 2>/dev/null || true)"
if [[ "$console" == *'"CGSSessionScreenIsLocked"=Yes'* ]]; then
  defer "screen locked"
fi

deploy="$(curl -s -m 3 "http://127.0.0.1:${PORT:-4790}/api/deploy" 2>/dev/null || true)"
if [[ "$deploy" == *'"install":{"state":"running"'* ]]; then
  defer "host install running"
fi
rm -f "$DEFERRED"

echo "$(date '+%F %T') reinstalling (DEVICE=${DEVICE:-unset})"
if LAUNCH=0 perl -e 'alarm 1800; exec @ARGV' host/install.sh; then
  echo "$(date '+%F %T') reinstalled"
else
  echo "$(date '+%F %T') reinstall failed; next try in 30 minutes"
  exit 1
fi
