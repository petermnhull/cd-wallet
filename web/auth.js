// Authorization-code + PKCE login, as in Auth.kt. No client secret needed.

const SCOPES = [
  "user-library-read",
  "playlist-read-private",
  "playlist-read-collaborative",
  // The Web Playback SDK, which makes this tab a Spotify player, and starting playback on it.
  "streaming",
  "user-read-email",
  "user-read-private",
  "user-read-playback-state",
  "user-modify-playback-state",
].join(" ");

const KEY_ACCESS = "cdw.access";
const KEY_REFRESH = "cdw.refresh";
const KEY_EXPIRES_AT = "cdw.expiresAt";
const KEY_VERIFIER = "cdw.verifier";
const KEY_STATE = "cdw.state";

export class Auth {
  #chain = Promise.resolve();

  constructor(clientId, redirectUri) {
    this.clientId = clientId;
    this.redirectUri = redirectUri;
  }

  get isLoggedIn() {
    return localStorage.getItem(KEY_REFRESH) != null;
  }

  async startLogin() {
    const verifier = randomString(64);
    const state = randomString(16);
    localStorage.setItem(KEY_VERIFIER, verifier);
    localStorage.setItem(KEY_STATE, state);
    const challenge = base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    const url = new URL("https://accounts.spotify.com/authorize");
    url.search = new URLSearchParams({
      client_id: this.clientId,
      response_type: "code",
      redirect_uri: this.redirectUri,
      code_challenge_method: "S256",
      code_challenge: challenge,
      state,
      scope: SCOPES,
    });
    location.assign(url);
  }

  async handleRedirect(params) {
    const error = params.get("error");
    if (error) throw new Error(`Login failed: ${error}`);
    const code = params.get("code");
    if (!code) throw new Error("Login failed: no code returned");
    if (params.get("state") !== localStorage.getItem(KEY_STATE)) {
      throw new Error("Login failed: state mismatch, try again");
    }
    const verifier = localStorage.getItem(KEY_VERIFIER);
    if (!verifier) throw new Error("Login failed: try again");
    await this.#locked(() =>
      this.#requestToken({
        grant_type: "authorization_code",
        code,
        redirect_uri: this.redirectUri,
        client_id: this.clientId,
        code_verifier: verifier,
      }),
    );
    localStorage.removeItem(KEY_VERIFIER);
    localStorage.removeItem(KEY_STATE);
  }

  accessToken() {
    return this.#locked(async () => {
      const cached = localStorage.getItem(KEY_ACCESS);
      if (cached && Date.now() < Number(localStorage.getItem(KEY_EXPIRES_AT))) return cached;
      const refresh = localStorage.getItem(KEY_REFRESH);
      if (!refresh) throw new Error("Not logged in");
      await this.#requestToken({ grant_type: "refresh_token", refresh_token: refresh, client_id: this.clientId });
      const access = localStorage.getItem(KEY_ACCESS);
      if (!access) throw new Error("Not logged in");
      return access;
    });
  }

  logout() {
    for (const key of [KEY_ACCESS, KEY_REFRESH, KEY_EXPIRES_AT, KEY_VERIFIER, KEY_STATE]) localStorage.removeItem(key);
  }

  /** One token request at a time, like the Kotlin mutex. */
  #locked(fn) {
    const run = this.#chain.then(fn, fn);
    this.#chain = run.catch(() => {});
    return run;
  }

  async #requestToken(form) {
    const res = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
    });
    const body = await res.text();
    if (res.status !== 200) {
      // A rejected refresh token means the user has to log in again.
      if (res.status === 400 && form.grant_type === "refresh_token") this.logout();
      throw new Error(`Token request failed (${res.status}): ${body}`);
    }
    const json = JSON.parse(body);
    localStorage.setItem(KEY_ACCESS, json.access_token);
    localStorage.setItem(KEY_EXPIRES_AT, String(Date.now() + (json.expires_in - 60) * 1000));
    if (json.refresh_token) localStorage.setItem(KEY_REFRESH, json.refresh_token);
  }
}

function randomString(bytes) {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function base64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
