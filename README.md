# CD Wallet

Just your Spotify library on Android: search it, tap, play. No feed, podcasts or recommendations.

**[petermnhull.github.io/cd-wallet](https://petermnhull.github.io/cd-wallet/)** has screenshots and full install steps.

## Build

Needs Spotify Premium, the Spotify app on your phone, and a [Spotify developer app](https://developer.spotify.com/dashboard)
with redirect URI `shelf://callback`, package `com.peterhull.shelf` and your debug SHA-1:

```
keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android
```

1. Add `spotify.clientId=<your Client ID>` to `local.properties`.
2. Put `spotify-app-remote-release-0.8.0.aar` from [Spotify's Android SDK](https://github.com/spotify/android-sdk/releases) in `app/libs/`.
3. `./gradlew installRelease`, or open in Android Studio and press ▶.

For screenshots, `adb shell am start -n com.peterhull.shelf/.MainActivity --ez demo true` shows a made-up library (`false` to turn off).

## On a computer in the browser

`web/` is the same library in a browser tab. Spotify's Web Playback SDK makes the tab itself the player, so no Spotify app is needed.

1. In your Spotify developer app's settings, add the redirect URI `http://127.0.0.1:8888/` and tick **Web Playback SDK**.
2. With `spotify.clientId` in `local.properties`, run `web/serve.sh`. It opens `http://127.0.0.1:8888/` in your browser (Chrome works best).
3. Optional: in Chrome, choose ⋮ › Cast, save and share › Install page as app… to get a Dock icon and its own window. Once installed, it opens even when `serve.sh` isn't running.

Music stops when the tab or window closes. Keys: `/` search, space play/pause, ← → pages, Esc back.

## Licence

[AGPL-3.0](LICENSE). Not affiliated with Spotify.
