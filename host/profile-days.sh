#!/usr/bin/env bash
set -euo pipefail

plist="$(security cms -D -i "$1" 2>/dev/null)"
if [ -n "${2:-}" ]; then
  appid="$(plutil -extract Entitlements.application-identifier raw -o - - <<<"$plist")"
  [ "${appid#*.}" = "$2" ] || exit 0
fi
expires="$(plutil -extract ExpirationDate raw -o - - <<<"$plist")"
echo $(( ( $(TZ=UTC date -j -f '%Y-%m-%dT%H:%M:%SZ' "$expires" +%s) - $(date +%s) ) / 86400 ))
