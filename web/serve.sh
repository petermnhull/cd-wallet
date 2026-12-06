#!/bin/sh
# Serves the browser version on http://127.0.0.1:8888/, the redirect URI registered with Spotify,
# taking the Client ID from local.properties like the Android build does.
set -e
cd "$(dirname "$0")"
id=$(sed -n 's/^spotify\.clientId=//p' ../local.properties 2>/dev/null)
if [ -z "$id" ]; then
  echo "Add spotify.clientId=<your Client ID> to local.properties first (see README)." >&2
  exit 1
fi
printf 'export const CLIENT_ID = "%s";\n' "$id" > config.js
url=http://127.0.0.1:8888/
echo "CD Wallet on $url (Ctrl-C to stop)"
# Chrome when it is installed: the Web Playback SDK is most reliable there.
(sleep 1 && { open -a "Google Chrome" "$url" 2>/dev/null || open "$url"; }) &
exec python3 -m http.server 8888 --bind 127.0.0.1
