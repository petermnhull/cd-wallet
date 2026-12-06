// The user's saved songs, albums and playlists, cached in IndexedDB between launches. A port of Library.kt.

export const KINDS = ["Song", "Album", "Artist", "Playlist"];
export const LABELS = { Song: "Songs", Album: "Albums", Artist: "Artists", Playlist: "Playlists" };

const KEY_LIMITED_UNTIL = "cdw.rateLimitedUntil";
const KEY_ARTIST_PHOTOS = "cdw.artistPhotos";
const MAX_WAIT_SECONDS = 60;
const ARTIST_PHOTOS_PER_SYNC = 25;
const ARTIST_PHOTO_SPACING_MS = 300;

export function normalize(s) {
  return s.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

export function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Adds the search keys an item needs in memory; they aren't stored. */
function prepare(item) {
  return { ...item, normTitle: normalize(item.title), searchKey: normalize(`${item.title} ${item.subtitle}`) };
}

/** Every query word must appear somewhere; title-prefix matches rank first. */
export function search(items, query, limit) {
  const q = normalize(query).trim();
  if (!q || limit <= 0) return [];
  const words = q.split(/\s+/);
  const rank = (it) => (it.normTitle.startsWith(q) ? 0 : it.normTitle.includes(q) ? 1 : 2);
  return items
    .filter((item) => words.every((w) => item.searchKey.includes(w)))
    .sort(
      (a, b) =>
        rank(a) - rank(b) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.title.length - b.title.length,
    )
    .slice(0, limit);
}

/** Spotify asked us not to call it again before untilMillis. */
export class RateLimited extends Error {
  constructor(untilMillis) {
    super("Spotify rate limit");
    this.untilMillis = untilMillis;
  }
}

export class Library {
  items = [];
  lastSyncMillis = 0;
  #trackCache = new Map();
  /** Artist id to photo URL ("" when Spotify has none), kept across syncs since each costs a request. */
  #artistPhotos = readJson(KEY_ARTIST_PHOTOS, {});

  constructor(auth) {
    this.auth = auth;
  }

  async load() {
    const saved = await idb("readonly", (store) => store.get("library")).catch(() => null);
    this.items = (saved?.items ?? []).map(prepare);
    this.lastSyncMillis = saved?.at ?? 0;
  }

  /** When Spotify's last long rate limit ends, or 0 if there wasn't one. */
  get rateLimitedUntil() {
    return Number(localStorage.getItem(KEY_LIMITED_UNTIL)) || 0;
  }

  async sync(onProgress) {
    const out = [];
    const artists = new Map();
    const albums = new Map();
    await this.#fetchPages("https://api.spotify.com/v1/me/playlists?limit=50", (p) => {
      out.push(item(p.uri, "Playlist", p.name, p.owner?.display_name ?? "", pickImage(p.images)));
      onProgress(out.length);
    });
    await this.#fetchPages("https://api.spotify.com/v1/me/albums?limit=50", (row) => {
      const a = row.album;
      if (!a) return;
      albums.set(a.uri, album(a, true));
      tally(artists, a, (t) => {
        t.albums++;
        t.cover ??= pickImage(a.images);
      });
      onProgress(out.length);
    });
    await this.#fetchPages("https://api.spotify.com/v1/me/tracks?limit=50", (row) => {
      const t = row.track;
      if (!t || t.is_local) return;
      out.push(item(t.uri, "Song", t.name, artistNames(t), pickImage(t.album?.images), { artists: uris(t) }));
      tally(artists, t, (a) => {
        a.songs++;
        a.cover ??= pickImage(t.album?.images);
      });
      // Link the song's album to everyone on the song, so features show up on their artist page too.
      const uri = t.album?.uri;
      if (uri) {
        const existing = albums.get(uri) ?? album(t.album, false);
        albums.set(uri, { ...existing, artists: [...new Set([...existing.artists, ...uris(t)])] });
      }
      onProgress(out.length);
    });
    out.push(...albums.values());
    // Artists come from your saved songs and albums, so this stays within your library.
    await this.#fetchArtistPhotos([...artists.keys()].map(idOf));
    for (const [uri, t] of artists) {
      // An artist without a photo yet shows one of their covers instead.
      const photo = this.#artistPhotos[idOf(uri)] || null;
      out.push(item(uri, "Artist", t.name, t.summary(), photo ?? t.cover));
    }
    const at = Date.now();
    await idb("readwrite", (store) => store.put({ at, items: out }, "library"));
    this.items = out.map(prepare);
    this.lastSyncMillis = at;
  }

  /** An album's track list, for showing what's coming up; fetched on demand and kept in memory. */
  async albumTracks(albumUri) {
    const cached = this.#trackCache.get(albumUri);
    if (cached) return cached;
    if (this.rateLimitedUntil > Date.now()) throw new RateLimited(this.rateLimitedUntil);
    const out = [];
    await this.#fetchPages(`https://api.spotify.com/v1/albums/${idOf(albumUri)}/tracks?limit=50&market=from_token`, (t) =>
      out.push({ uri: t.uri, title: t.name }),
    );
    this.#trackCache.set(albumUri, out);
    return out;
  }

  async clear() {
    await idb("readwrite", (store) => store.delete("library")).catch(() => {});
    this.#artistPhotos = {};
    localStorage.removeItem(KEY_ARTIST_PHOTOS);
    this.items = [];
    this.lastSyncMillis = 0;
  }

  async #get(url) {
    return fetch(url, { headers: { Authorization: `Bearer ${await this.auth.accessToken()}` } });
  }

  async #fetchPages(firstUrl, onItem) {
    let url = firstUrl;
    while (url) {
      const res = await this.#get(url);
      if (res.status === 429) {
        await this.#waitOrGiveUp(retryAfter(res));
        continue;
      }
      if (res.status !== 200) throw new Error(`Spotify returned ${res.status} for ${url.split("?")[0]}`);
      const page = await res.json();
      for (const row of page.items ?? []) if (row) onItem(row);
      url = page.next;
    }
  }

  /**
   * Spotify only allows one artist per request now, and a burst of hundreds gets the app rate limited
   * for hours. So each sync fetches a few missing photos, spaced out, and stops at the first 429.
   */
  async #fetchArtistPhotos(ids) {
    const missing = ids.filter((id) => !(id in this.#artistPhotos)).slice(0, ARTIST_PHOTOS_PER_SYNC);
    for (const id of missing) {
      const res = await this.#get(`https://api.spotify.com/v1/artists/${id}`);
      if (res.status === 429) {
        const seconds = retryAfter(res) ?? 0;
        if (seconds > MAX_WAIT_SECONDS) localStorage.setItem(KEY_LIMITED_UNTIL, String(Date.now() + seconds * 1000));
        return;
      }
      if (res.status === 404) this.#savePhoto(id, "");
      if (res.status !== 200) return;
      this.#savePhoto(id, pickImage((await res.json()).images) ?? "");
      await sleep(ARTIST_PHOTO_SPACING_MS);
    }
  }

  #savePhoto(id, url) {
    this.#artistPhotos[id] = url;
    localStorage.setItem(KEY_ARTIST_PHOTOS, JSON.stringify(this.#artistPhotos));
  }

  /** Short waits are normal while paging; a long one (Spotify can ask for a day) ends the sync instead of hanging it. */
  async #waitOrGiveUp(retryAfterSeconds) {
    const seconds = retryAfterSeconds ?? 2;
    if (seconds > MAX_WAIT_SECONDS) {
      const until = Date.now() + seconds * 1000;
      localStorage.setItem(KEY_LIMITED_UNTIL, String(until));
      throw new RateLimited(until);
    }
    await sleep(seconds * 1000);
  }
}

class ArtistTally {
  songs = 0;
  albums = 0;
  cover = null;

  constructor(name) {
    this.name = name;
  }

  summary() {
    const count = (n, word) => (n === 0 ? null : `${n} ${word}${n === 1 ? "" : "s"}`);
    return [count(this.songs, "song"), count(this.albums, "album")].filter(Boolean).join(" · ");
  }
}

function item(uri, kind, title, subtitle, image, extra = {}) {
  return { uri, kind, title, subtitle, image, artists: [], year: "", saved: true, ...extra };
}

/** Albums that only contain saved songs are kept for artist pages but hidden from the Albums tab. */
function album(a, saved) {
  return item(a.uri, "Album", a.name, artistNames(a), pickImage(a.images), {
    artists: uris(a),
    year: (a.release_date ?? "").slice(0, 4),
    saved,
  });
}

function artistNames(o) {
  return (o.artists ?? []).map((a) => a?.name).filter(Boolean).join(", ");
}

function uris(o) {
  return (o.artists ?? []).map((a) => a?.uri).filter(Boolean);
}

function tally(into, o, bump) {
  for (const a of o.artists ?? []) {
    if (!a?.uri) continue;
    if (!into.has(a.uri)) into.set(a.uri, new ArtistTally(a.name ?? ""));
    bump(into.get(a.uri));
  }
}

/** Smallest image that still looks sharp at thumbnail size. */
function pickImage(images) {
  if (!images?.length) return null;
  const sized = images.filter((i) => (i?.width ?? 0) >= 100 && i.width <= 400).sort((a, b) => a.width - b.width);
  return (sized[0] ?? images[0])?.url || null;
}

function idOf(uri) {
  return uri.slice(uri.lastIndexOf(":") + 1);
}

function retryAfter(res) {
  const n = Number(res.headers.get("Retry-After"));
  return res.headers.has("Retry-After") && Number.isFinite(n) ? n : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

/** One request against a single key-value store; the library is too big for localStorage. */
function idb(mode, request) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("cd-wallet", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const req = request(db.transaction("kv", mode).objectStore("kv"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.transaction.oncomplete = () => db.close();
    };
  });
}
