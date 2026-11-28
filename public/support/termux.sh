#!/data/data/com.termux/files/usr/bin/bash
# NexaVision Termux remote-support bootstrap.
# Run on an Android device (Autel IM608, Moto G, phones...) that has Termux + Tailscale:
#     pkg install -y openssh curl && curl -sL https://nexavisiongroup.com/support/termux.sh | bash
# It installs the SSH server, authorizes NexaVision's key, starts sshd on 8022,
# sets it to auto-start on boot (if Termux:Boot is present), and prints the
# Tailscale address to connect to.
set -e

KEY='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICPyphoXFZrIWrMaBtXUbOK1WABeiBjHRZdL/U8ZskM0 databackup-rack@Rack-Machine'
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
HOME="${HOME:-/data/data/com.termux/files/home}"

say(){ printf '\033[36m[nexa]\033[0m %s\n' "$*"; }

say "installing openssh + tools (this can take a minute)…"
yes | pkg install -y openssh curl iproute2 termux-services >/dev/null 2>&1 || \
  pkg install -y openssh curl iproute2 >/dev/null 2>&1 || true

say "authorizing NexaVision key…"
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
touch "$HOME/.ssh/authorized_keys"
grep -qF "$KEY" "$HOME/.ssh/authorized_keys" 2>/dev/null || echo "$KEY" >> "$HOME/.ssh/authorized_keys"
chmod 600 "$HOME/.ssh/authorized_keys"

say "starting sshd (port 8022)…"
pkill sshd 2>/dev/null || true
sleep 1
sshd

# Auto-start on boot via Termux:Boot (no-op if that app isn't installed).
BOOT="$HOME/.termux/boot"
mkdir -p "$BOOT" 2>/dev/null || true
cat > "$BOOT/00-sshd.sh" <<'BOOTEOF'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock 2>/dev/null || true
sshd
BOOTEOF
chmod +x "$BOOT/00-sshd.sh" 2>/dev/null || true

# Keep the CPU awake so the tunnel/sshd survive doze (best effort).
termux-wake-lock 2>/dev/null || true

# Find the Tailscale (100.x CGNAT) address.
TSIP="$( { ip -4 addr 2>/dev/null; ifconfig 2>/dev/null; } | grep -oE '100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+' | head -n1 )"

echo
echo "========================================================"
say "SSH server is UP."
if [ -n "$TSIP" ]; then
  echo "   Tailscale address:  $TSIP"
  echo "   TELL CLAUDE:  ssh -p 8022 $TSIP"
else
  echo "   Could not auto-detect the Tailscale IP."
  echo "   Open the Tailscale app on this device and read the 100.x.y.z address,"
  echo "   then tell Claude:  ssh -p 8022 <that-address>"
fi
echo "   sshd running: $(pgrep -x sshd >/dev/null && echo yes || echo NO)"
echo "========================================================"
