#!/data/data/com.termux/files/usr/bin/bash
# NexaVision Termux Syncthing bootstrap — makes a device folder that auto-syncs to the rack.
# Run in Termux on an Android device that already has Tailscale + storage permission:
#     curl -sL https://nexavisiongroup.com/sync | bash
# It installs Syncthing, points it at the rack over Tailscale, shares a "NexaDrive"
# folder on the device (/storage/emulated/0/NexaDrive) two-way with the rack, sets it
# to auto-start on boot, and prints THIS device's Syncthing ID to send to Claude so the
# rack side can be matched. No GMS / Play Store / root needed.
set -e

# --- rack (receiving) side, filled in by NexaVision ---
RACK_ID="36BXI5M-ACFSMLI-LJBGGJA-I4U4Z64-LHCXIKF-CHDJSTD-NRHO3HL-YCPUKAA"
RACK_ADDR="tcp://100.73.215.67:22000"   # rack Tailscale IP + Syncthing port
FOLDER_ID="autel-drive"
FOLDER_LABEL="NexaDrive"
SHARE="/storage/emulated/0/NexaDrive"    # the folder on THIS device that syncs

PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
HOME="${HOME:-/data/data/com.termux/files/home}"
STHOME="$HOME/.config/syncthing"

say(){ printf '\033[36m[nexa-sync]\033[0m %s\n' "$*"; }
die(){ printf '\033[31m[nexa-sync] %s\033[0m\n' "$*"; exit 1; }

say "installing syncthing + tools (can take a minute)…"
apt update >/dev/null 2>&1 || true
yes | pkg install -y syncthing jq curl termux-api >/dev/null 2>&1 || \
  pkg install -y syncthing jq curl >/dev/null 2>&1 || die "pkg install failed"

# Make sure the shared folder and the Termux->shared-storage link exist.
termux-setup-storage 2>/dev/null || true
mkdir -p "$SHARE" 2>/dev/null || die "cannot create $SHARE — grant Termux storage permission (open the Termux app, run: termux-setup-storage, tap Allow), then re-run."

# First run: generate identity + default config if not present.
mkdir -p "$STHOME"
if [ ! -f "$STHOME/config.xml" ]; then
  say "generating this device's Syncthing identity…"
  syncthing generate --home="$STHOME" >/dev/null 2>&1 || die "syncthing generate failed"
fi

# Start the daemon (background) and wait for its REST API.
pkill -f "syncthing serve" 2>/dev/null || true
sleep 1
termux-wake-lock 2>/dev/null || true
nohup syncthing serve --home="$STHOME" --no-browser >"$HOME/.syncthing-nexa.log" 2>&1 &
APIKEY="$(grep -oE '<apikey>[^<]+</apikey>' "$STHOME/config.xml" | head -1 | sed -E 's/<[^>]+>//g')"
[ -n "$APIKEY" ] || die "could not read Syncthing API key"
G="http://127.0.0.1:8384"
say "waiting for Syncthing to come up…"
for i in $(seq 1 30); do
  curl -s --max-time 3 -H "X-API-Key: $APIKEY" "$G/rest/system/ping" 2>/dev/null | grep -q pong && break
  sleep 1
done
MYID="$(curl -s -H "X-API-Key: $APIKEY" "$G/rest/system/status" | tr ',' '\n' | grep -oE '"myID":"[^"]+"' | cut -d'"' -f4)"
[ -n "$MYID" ] || die "Syncthing did not start — see $HOME/.syncthing-nexa.log"

say "adding the rack as a device…"
curl -s -X PUT -H "X-API-Key: $APIKEY" -H "Content-Type: application/json" \
  "$G/rest/config/devices/$RACK_ID" \
  -d "{\"deviceID\":\"$RACK_ID\",\"name\":\"Rack-Machine\",\"addresses\":[\"$RACK_ADDR\",\"dynamic\"]}" >/dev/null

say "sharing the NexaDrive folder with the rack…"
curl -s -X PUT -H "X-API-Key: $APIKEY" -H "Content-Type: application/json" \
  "$G/rest/config/folders/$FOLDER_ID" \
  -d "{\"id\":\"$FOLDER_ID\",\"label\":\"$FOLDER_LABEL\",\"path\":\"$SHARE\",\"type\":\"sendreceive\",\"fsWatcherEnabled\":true,\"devices\":[{\"deviceID\":\"$MYID\"},{\"deviceID\":\"$RACK_ID\"}]}" >/dev/null

# Auto-start on boot (needs the Termux:Boot app installed to actually fire).
BOOT="$HOME/.termux/boot"
mkdir -p "$BOOT" 2>/dev/null || true
cat > "$BOOT/10-syncthing.sh" <<BOOTEOF
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock 2>/dev/null || true
syncthing serve --home="$STHOME" --no-browser >"$HOME/.syncthing-nexa.log" 2>&1 &
BOOTEOF
chmod +x "$BOOT/10-syncthing.sh" 2>/dev/null || true

echo
echo "========================================================"
say "Syncthing is UP and sharing: $SHARE"
echo "   THIS device's Syncthing ID:"
echo "   $MYID"
echo
echo "   TELL CLAUDE this ID so the rack can accept the folder."
echo "   After that, anything you save into the NexaDrive folder on this"
echo "   device appears on the rack automatically (and vice-versa)."
echo "========================================================"
