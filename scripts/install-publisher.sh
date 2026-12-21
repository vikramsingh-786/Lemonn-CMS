#!/bin/bash
# Sets up the Mac publisher (scripts/publisher.ts) to start with this Mac and keep running
# (launchd). Run from the repository: bash scripts/install-publisher.sh
# Uninstall: launchctl bootout gui/$(id -u)/in.lemonn.publisher; rm ~/Library/LaunchAgents/in.lemonn.publisher.plist
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node || true)"
LABEL="in.lemonn.publisher"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
ENV_FILE="$HOME/.config/lemonn-publisher.env"
LOG="$HOME/Library/Logs/lemonn-publisher.log"

if [ -z "$NODE" ]; then echo "Node isn't installed (node 24 needed)."; exit 1; fi
MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
if [ "$MAJOR" -lt 23 ]; then echo "Node $MAJOR found; the publisher needs Node 24 (nvm install 24)."; exit 1; fi

mkdir -p "$HOME/.config" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<'ENV'
# Lemonn CMS publisher: fill these in, then run scripts/install-publisher.sh again.
CMS_URL=https://lemonn-cms.vercel.app
PUBLISHER_TOKEN=
WORDPRESS_USERNAME=
WORDPRESS_APP_PASSWORD=
ENV
  chmod 600 "$ENV_FILE"
  echo "Created $ENV_FILE: fill in PUBLISHER_TOKEN and the WordPress login, then run this again."
  exit 0
fi
chmod 600 "$ENV_FILE"

echo "Checking the CMS and WordPress from this Mac..."
"$NODE" --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$REPO/scripts/publisher.ts" --check

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>--disable-warning=MODULE_TYPELESS_PACKAGE_JSON</string>
    <string>$REPO/scripts/publisher.ts</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Publisher installed: it starts with this Mac. Log: $LOG (tail -f it to watch)."
