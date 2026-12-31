#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

KEY="$(node host/mac-key.mjs)"
node scripts/gen-xcodeproj.mjs >/dev/null
BUNDLE_ID="$(node scripts/config.mjs bundleId)"

TMP="$(mktemp -t yolo-devices)"
LOG="$(mktemp -t yolo-build)"
trap 'rm -f "$LOG" "$TMP"' EXIT

xcrun devicectl list devices --json-output "$TMP" >/dev/null

UDID="$(DEVICE="${DEVICE:-}" node -e '
const devices = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).result?.devices ?? [];
const want = process.env.DEVICE.toLowerCase();
const rows = devices
  .filter(d => d.hardwareProperties?.platform === "iOS" && d.hardwareProperties?.reality !== "simulated" && d.connectionProperties?.pairingState === "paired")
  .map(d => ({
    udid: d.hardwareProperties?.udid ?? d.identifier,
    name: d.deviceProperties?.name ?? "?",
    state: d.connectionProperties?.tunnelState ?? "?",
  }));
let hits = want
  ? rows.filter(r => r.name.toLowerCase().includes(want) || r.udid.toLowerCase() === want)
  : rows;
const connected = hits.filter(r => r.state === "connected");
if (hits.length > 1 && connected.length) hits = connected;
if (hits.length === 1) { console.log(hits[0].udid); process.exit(0); }
const why = want ? `${hits.length} paired iPhones match DEVICE="${process.env.DEVICE}"`
                 : `${hits.length} paired iPhones; set DEVICE=<name or udid>`;
console.error(why);
for (const r of hits.length ? hits : rows) console.error(`  ${r.name}  ${r.udid}  ${r.state}`);
process.exit(1);
' "$TMP")"

PROFILE_MIN_DAYS="${PROFILE_MIN_DAYS:-6}"
for f in "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"/*.mobileprovision; do
  [ -f "$f" ] || continue
  days="$(host/profile-days.sh "$f" "$BUNDLE_ID" || true)"
  if [ -n "$days" ] && [ "$days" -lt "$PROFILE_MIN_DAYS" ]; then
    rm "$f"
    echo "dropped cached profile (${days}d left)"
  fi
done

if ! xcodebuild -project Shell/Shell.xcodeproj -scheme Shell -configuration Debug \
    -destination "id=$UDID" -derivedDataPath build \
    -allowProvisioningUpdates -allowProvisioningDeviceRegistration build >"$LOG" 2>&1; then
  grep -E 'error:' "$LOG" || cat "$LOG"
  exit 1
fi
tail -3 "$LOG"

APP=build/Build/Products/Debug-iphoneos/Yolo.app
if [ "$(plutil -extract YoloKey raw "$APP/Info.plist" 2>/dev/null || true)" != "$KEY" ]; then
  echo "the built app does not hold this Mac's key; not installed"
  exit 1
fi

xcrun devicectl device install app --device "$UDID" "$APP"
cp "$APP/embedded.mobileprovision" build/installed.mobileprovision
echo "$KEY" >build/installed-key
if [ "${LAUNCH:-1}" = 0 ]; then
  echo "installed"
  exit 0
fi
if out="$(xcrun devicectl device process launch --device "$UDID" "$BUNDLE_ID" 2>&1)"; then
  echo "$out"
else
  echo "$out"
  if grep -qi 'explicitly trusted' <<<"$out"; then
    echo "installed; developer not trusted. On the phone: Settings > General > VPN & Device Management, trust the developer, then open Yolo"
    exit 3
  fi
  echo "installed; launch refused (phone locked?)"
fi
