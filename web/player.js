// Plays through Spotify's Web Playback SDK: this tab becomes a Spotify Connect device, so no Spotify app is needed.

const SDK_URL = "https://sdk.scdn.co/spotify-player.js";
// The play endpoint takes a list of songs; a very long one is refused, and nobody hears 100 songs in one go.
const MAX_URIS = 100;

let sdkReady = null;

function loadSdk() {
  sdkReady ??= new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = resolve;
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.onerror = () => {
      sdkReady = null;
      reject(new Error("Couldn't load Spotify's player. Are you offline?"));
    };
    document.head.append(script);
  });
  return sdkReady;
}

export class Player extends EventTarget {
  /** { uri, title, artist, albumUri, album, art, paused } or null. */
  nowPlaying = null;
  error = null;
  #sdk = null;
  #deviceId = null;
  #pending = null;

  constructor(auth) {
    super();
    this.auth = auth;
    // Media keys and Control Centre, where the browser routes them to this page.
    const session = navigator.mediaSession;
    session?.setActionHandler("play", () => this.#sdk?.resume());
    session?.setActionHandler("pause", () => this.#sdk?.pause());
    session?.setActionHandler("previoustrack", () => this.previous());
    session?.setActionHandler("nexttrack", () => this.next());
  }

  async connect() {
    if (this.#sdk) return;
    try {
      await loadSdk();
    } catch (e) {
      this.#setError(e.message);
      return;
    }
    if (this.#sdk) return;
    const sdk = new Spotify.Player({
      name: "CD Wallet",
      getOAuthToken: (cb) => this.auth.accessToken().then(cb, (e) => this.#setError(e.message)),
      volume: 1,
    });
    sdk.addListener("ready", ({ device_id }) => {
      this.#deviceId = device_id;
      this.#setError(null);
      if (this.#pending) {
        this.#start(this.#pending);
        this.#pending = null;
      }
    });
    sdk.addListener("not_ready", () => (this.#deviceId = null));
    sdk.addListener("player_state_changed", (state) => this.#onState(state));
    sdk.addListener("initialization_error", ({ message }) => this.#setError(`This browser can't play Spotify: ${message}`));
    sdk.addListener("authentication_error", ({ message }) =>
      this.#setError(`Spotify refused the connection: ${message}. Try logging out and in again.`),
    );
    sdk.addListener("account_error", () => this.#setError("Playing needs Spotify Premium."));
    sdk.addListener("playback_error", ({ message }) => this.#setError(`Couldn't play that: ${message}`));
    this.#sdk = sdk;
    const connected = await sdk.connect();
    if (!connected) this.#setError("Spotify's player couldn't connect. Try reloading.");
    // Spotify doesn't always say why its player never starts, so don't wait in silence.
    setTimeout(() => {
      if (!this.#deviceId && !this.error) {
        this.#setError("Spotify's player didn't start. Check Web Playback SDK is ticked in your Spotify app's settings, then log out and in again.");
      }
    }, 15000);
  }

  disconnect() {
    this.#sdk?.disconnect();
    this.#sdk = null;
    this.#deviceId = null;
    this.nowPlaying = null;
    this.#changed();
  }

  /** Albums and playlists play as themselves; a song plays on its own. Call from a click. */
  play(uri) {
    this.#request(uri.startsWith("spotify:track:") ? { uris: [uri] } : { context_uri: uri });
  }

  /** Plays these songs in order. Call from a click. */
  playAll(uris) {
    if (uris.length) this.#request({ uris: uris.slice(0, MAX_URIS) });
  }

  togglePause() {
    this.#sdk?.togglePlay();
  }

  next() {
    this.#sdk?.nextTrack();
  }

  previous() {
    this.#sdk?.previousTrack();
  }

  #request(body) {
    // Browsers only allow audio after a click, so this has to happen before anything awaits.
    this.#sdk?.activateElement();
    if (this.#deviceId) {
      this.#start(body);
    } else {
      this.#pending = body;
      if (!this.error) this.#setError("Starting Spotify's player…");
      this.connect();
    }
  }

  async #start(body, retried = false) {
    try {
      const res = await fetch(`https://api.spotify.com/v1/me/player/play?device_id=${this.#deviceId}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${await this.auth.accessToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      // Spotify sometimes hasn't heard of a brand new device yet; it has a second later.
      if (res.status === 404 && !retried) {
        setTimeout(() => this.#start(body, true), 1000);
        return;
      }
      this.#setError(res.ok ? null : `Spotify wouldn't play that (${res.status}).`);
    } catch (e) {
      this.#setError(`Couldn't reach Spotify: ${e.message}`);
    }
  }

  #onState(state) {
    const track = state?.track_window?.current_track;
    // No state means playback moved to another device.
    this.nowPlaying = track
      ? {
          uri: track.uri,
          title: track.name,
          artist: track.artists.map((a) => a.name).join(", "),
          albumUri: track.album?.uri ?? "",
          album: track.album?.name ?? "",
          art: smallestImage(track.album?.images),
          paused: state.paused,
        }
      : null;
    // The screen first: the media controls below are extras and mustn't hold it up.
    this.#changed();
    const np = this.nowPlaying;
    if (navigator.mediaSession) {
      navigator.mediaSession.metadata = np
        ? new MediaMetadata({
            title: np.title,
            artist: np.artist,
            album: np.album,
            artwork: (track.album?.images ?? []).map((i) => ({ src: i.url, sizes: `${i.width}x${i.height}` })),
          })
        : null;
      navigator.mediaSession.playbackState = np ? (np.paused ? "paused" : "playing") : "none";
    }
  }

  #setError(message) {
    if (message) console.warn("CD Wallet player:", message);
    this.error = message;
    this.#changed();
  }

  #changed() {
    this.dispatchEvent(new Event("change"));
  }
}

function smallestImage(images) {
  if (!images?.length) return null;
  return [...images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0)).find((i) => (i.width ?? 0) >= 64)?.url ?? images[0].url;
}
