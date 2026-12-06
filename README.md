# CD Wallet

Just your Spotify library on Android or a Mac: search it, tap, play. No feed, podcasts or recommendations.

**[petermnhull.github.io/cd-wallet](https://petermnhull.github.io/cd-wallet/)** has screenshots and the same install steps.

## Install

Both need Spotify Premium and an app on the [Spotify developer dashboard](https://developer.spotify.com/dashboard)
with your Spotify email under User Management. One developer app can serve both: give it both redirect URIs and tick everything both lists ask for.

### Android

1. Install [Android Studio](https://developer.android.com/studio) and put `spotify-app-remote-release-0.8.0.aar`
   from [Spotify's Android SDK](https://github.com/spotify/android-sdk/releases) in `app/libs/`.
2. In the developer app, add redirect URI `shelf://callback`, tick **Web API** and **Android**, and add package
   `com.peterhull.shelf` with your debug SHA-1:
   ```
   keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android
   ```
3. Add `spotify.clientId=<your Client ID>` to `local.properties`.
4. `./gradlew installRelease`, or open in Android Studio and press ▶.
5. In the Spotify app, turn off Autoplay so playback stops at the end of an album, and allow CD Wallet's notifications for the lock-screen player.

For screenshots, `adb shell am start -n com.peterhull.shelf/.MainActivity --ez demo true` shows a made-up library (`false` to turn off).

### Mac

`web/` runs in Chrome on any computer; these steps are for a Mac.

1. Install [Chrome](https://www.google.com/chrome/).
2. In the developer app, add redirect URI `http://127.0.0.1:8888/` and tick **Web API** and **Web Playback SDK**.
3. Add `spotify.clientId=<your Client ID>` to `local.properties`.
4. `web/serve.sh`, which opens CD Wallet in Chrome.
5. In Chrome, choose ⋮ → Cast, save and share → Install page as app. CD Wallet gets a Dock icon and opens without `serve.sh` from then on.

The window plays the music itself through Spotify's Web Playback SDK, so the Spotify app can stay closed. Music stops when the window closes.
Keys: `/` search, space play/pause, ← → pages, Esc back.

## Licence

[AGPL-3.0](LICENSE). Not affiliated with Spotify.
