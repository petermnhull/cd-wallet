// The browser version of CD Wallet: the same finite, paged library as Ui.kt, for a Mac.
import { Auth } from "./auth.js";
import { KINDS, LABELS, Library, RateLimited, compareStrings, normalize, search } from "./library.js";
import { Player } from "./player.js";

const PAGE_SIZE = 10;
const MAX_PAGES = 10;
const STALE_MS = 12 * 60 * 60 * 1000;

// Spotify only accepts the exact redirect URI it was given, and localStorage is per host.
if (location.hostname === "localhost") location.replace(location.href.replace("localhost", "127.0.0.1"));

const { CLIENT_ID } = await import("./config.js").catch(() => ({}));
const auth = new Auth(CLIENT_ID, `${location.origin}/`);
const library = new Library(auth);
const player = new Player(auth);

const ui = {
  loggedIn: auth.isLoggedIn,
  kind: "Album",
  query: "",
  page: 0,
  artistUri: null,
  artistPage: 0,
  showAlbum: false,
  albumPage: 0,
  menuOpen: false,
  status: null,
  syncing: false,
};
/** The album open in the track list: { uri, title, artist, tracks (null while loading), error }. */
let shownAlbum = null;
let lastPlayingIndex = -1;
/** What the rows on screen are, so a click can find its item. */
let rows = [];

const $ = (id) => document.getElementById(id);
const els = {
  login: $("login"),
  loginStatus: $("login-status"),
  library: $("library"),
  tabs: $("tabs"),
  menuButton: $("menu-button"),
  menu: $("menu"),
  searchBox: $("search-box"),
  search: $("search"),
  clear: $("clear"),
  header: $("header"),
  list: $("list"),
  now: $("now"),
};

// ---- Actions ----------------------------------------------------------------------------------

async function sync() {
  if (ui.syncing) return;
  const limitedUntil = library.rateLimitedUntil;
  if (limitedUntil > Date.now()) {
    setStatus(rateLimitMessage(limitedUntil));
    return;
  }
  ui.syncing = true;
  setStatus("Syncing…");
  try {
    await library.sync((n) => setStatus(`Syncing… ${n} items`));
    setStatus(null);
  } catch (e) {
    if (e instanceof RateLimited) setStatus(rateLimitMessage(e.untilMillis));
    else setStatus(`Sync failed: ${e.message}`);
    ui.loggedIn = auth.isLoggedIn;
  } finally {
    ui.syncing = false;
    render();
  }
}

function setStatus(status) {
  ui.status = status;
  render();
}

const rateLimitMessage = (until) => `Sync paused by Spotify until ${formatTime(until)}`;

function formatTime(millis) {
  const date = new Date(millis);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, { weekday: today ? undefined : "long", hour: "numeric", minute: "2-digit" });
}

async function logout() {
  player.disconnect();
  auth.logout();
  await library.clear();
  Object.assign(ui, { loggedIn: false, menuOpen: false, artistUri: null, showAlbum: false, status: null });
  render();
}

/** Shuffled saved songs by this artist, rather than the artist's whole catalogue. */
function playArtistSongs(artist) {
  const songs = library.items.filter((it) => it.kind === "Song" && it.artists.includes(artist.uri));
  player.playAll(shuffle(songs.map((s) => s.uri)));
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function goBack() {
  if (ui.showAlbum) ui.showAlbum = false;
  else if (ui.artistUri) ui.artistUri = null;
  else return false;
  render();
  return true;
}

const isPlaying = (track, np) => np != null && (track.uri === np.uri || normalize(track.title) === normalize(np.title));

/**
 * Keeps the open track list on the playing album. It sticks while its songs keep playing, so a skip
 * that briefly reports no album, or a relinked copy from another release, doesn't make the list jump.
 */
async function followAlbum() {
  const np = player.nowPlaying;
  if (!ui.showAlbum || !np?.albumUri) return;
  const s = shownAlbum;
  if (s?.tracks && (s.uri === np.albumUri || s.tracks.some((t) => isPlaying(t, np)))) return;
  if (s?.uri === np.albumUri) return; // Already loading.
  shownAlbum = { uri: np.albumUri, title: np.album, artist: np.artist, tracks: null };
  render();
  let tracks = [];
  let error = null;
  try {
    tracks = await library.albumTracks(np.albumUri);
  } catch (e) {
    error = e instanceof RateLimited ? `Spotify asked CD Wallet to wait until ${formatTime(e.untilMillis)}` : e.message;
  }
  // A newer album may have taken over while this one loaded.
  if (shownAlbum?.uri !== np.albumUri) return;
  shownAlbum = { ...shownAlbum, tracks, error };
  lastPlayingIndex = -1;
  render();
  followAlbum();
}

// ---- Rendering ----------------------------------------------------------------------------------

const ICONS = {
  back: "M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z",
  left: "M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z",
  right: "M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z",
  play: "M8 5v14l11-7z",
  pause: "M6 19h4V5H6v14zm8-14v14h4V5h-4z",
  previous: "M6 6h2v12H6zm3.5 6 8.5 6V6z",
  next: "M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z",
};

const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Only touches the DOM when the markup changed, so images don't flicker on every player event. */
function setHtml(el, html) {
  if (el.dataset.html === html) return;
  el.innerHTML = html;
  el.dataset.html = html;
}

function counts() {
  const out = Object.fromEntries(KINDS.map((k) => [k, 0]));
  for (const it of library.items) if (it.saved) out[it.kind]++;
  return out;
}

function render() {
  const np = player.nowPlaying;
  els.login.hidden = ui.loggedIn;
  els.library.hidden = !ui.loggedIn;
  document.title = np && !np.paused ? `${np.title} · ${np.artist}` : "CD Wallet";
  if (!ui.loggedIn) {
    els.loginStatus.textContent = CLIENT_ID ? (ui.status ?? "") : "Start CD Wallet with web/serve.sh, which reads your Client ID.";
    return;
  }

  setHtml(
    els.tabs,
    KINDS.map(
      (k) => `<button role="tab" data-kind="${k}" aria-selected="${k === ui.kind}">${LABELS[k]}</button>`,
    ).join(""),
  );
  renderMenu();

  const artist = ui.artistUri ? library.items.find((it) => it.kind === "Artist" && it.uri === ui.artistUri) : null;
  const artistAlbums = artist
    ? library.items
        .filter((it) => it.kind === "Album" && it.artists.includes(artist.uri))
        .sort((a, b) => compareStrings(b.year, a.year))
    : null;
  const album = ui.showAlbum
    ? (shownAlbum ?? (np?.albumUri ? { uri: np.albumUri, title: np.album, artist: np.artist, tracks: null } : null))
    : null;

  // The bar under the tabs: the album or artist being looked at, or the search field.
  els.searchBox.hidden = !!(album || artist);
  els.header.hidden = !(album || artist);
  els.clear.hidden = !ui.query;
  els.search.placeholder = `Search ${LABELS[ui.kind].toLowerCase()}`;
  if (album) {
    setHtml(
      els.header,
      `<button class="icon" data-action="back" aria-label="Back">${icon("back")}</button>
       <div class="text"><div class="title">${esc(album.title)}</div><div class="sub">${esc(album.artist)}</div></div>`,
    );
  } else if (artist) {
    const n = artistAlbums.length;
    setHtml(
      els.header,
      `<button class="icon" data-action="back" aria-label="Back">${icon("back")}</button>
       ${thumb(artist.image, true)}
       <div class="text"><div class="title">${esc(artist.title)}</div><div class="sub">${n === 1 ? "1 album" : `${n} albums`}</div></div>
       <button class="icon tonal" data-action="play-artist" aria-label="Play ${esc(artist.title)}">${icon("play")}</button>`,
    );
  }

  const ofKind = library.items.filter((it) => it.kind === ui.kind && it.saved);
  // Albums file under their artist, like a shelf of CDs; everything else by title.
  if (ui.kind === "Album") {
    ofKind.sort((a, b) => compareStrings(normalize(a.subtitle), normalize(b.subtitle)) || compareStrings(a.normTitle, b.normTitle));
  } else {
    ofKind.sort((a, b) => compareStrings(a.normTitle, b.normTitle));
  }
  // With no query, browse the whole tab; a search keeps to its best matches.
  const results = ui.query.trim() ? search(ofKind, ui.query, PAGE_SIZE * MAX_PAGES) : ofKind;

  if (album) renderTracks(album, np);
  else if (artistAlbums) {
    if (artistAlbums.length === 0) message("No albums in your library");
    else renderRows(artistAlbums.slice(0, PAGE_SIZE * MAX_PAGES), "artistPage", (it) => it.year);
  } else if (ofKind.length === 0) {
    const c = counts();
    rows = [];
    setHtml(
      els.list,
      `<div class="message">
         <p>${KINDS.map((k) => `${c[k]} ${LABELS[k].toLowerCase()}`).join(" · ")}</p>
         <p>${ui.syncing ? esc(ui.status) : `<button class="text-button" data-action="sync">Sync library</button>`}
            <button class="text-button" data-action="logout">Log out</button></p>
       </div>`,
    );
  } else if (results.length === 0) message("No matches");
  else renderRows(results, "page", (it) => it.subtitle);

  renderNowPlaying(np);
}

function message(text) {
  rows = [];
  setHtml(els.list, `<div class="message"><p>${esc(text).replace(/\n/g, "<br>")}</p></div>`);
}

function thumb(url, round) {
  const cls = `thumb${round ? " round" : ""}`;
  return url ? `<img class="${cls}" src="${esc(url)}" alt="" loading="lazy">` : `<span class="${cls}"></span>`;
}

/** Exactly PAGE_SIZE row slots fill the space above the pager, however tall the window is. */
function renderRows(items, pageKey, subtitle) {
  const pages = Math.ceil(items.length / PAGE_SIZE);
  ui[pageKey] = Math.min(Math.max(ui[pageKey], 0), pages - 1);
  const start = ui[pageKey] * PAGE_SIZE;
  rows = items.slice(start, start + PAGE_SIZE);
  setHtml(
    els.list,
    `<div class="rows">${rows
      .map((it, i) => {
        const sub = subtitle(it);
        return `<button class="row" data-row="${i}">
          ${thumb(it.image, it.kind === "Artist")}
          <span class="text"><span class="title">${esc(it.title)}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ""}</span>
        </button>`;
      })
      .join("")}</div>${pager(ui[pageKey], pages, pageKey)}`,
  );
}

/** The playing album's songs, just to look at: the transport buttons stay the only controls. */
function renderTracks(album, np) {
  const list = album.tracks;
  if (list == null) return setHtml(els.list, "");
  if (list.length === 0) return message(["Couldn't load this album's songs", album.error].filter(Boolean).join("\n\n"));
  rows = [];
  const playingIndex = list.findIndex((t) => isPlaying(t, np));
  // Follow the playing song onto its page as the album plays through.
  if (playingIndex >= 0 && playingIndex !== lastPlayingIndex) ui.albumPage = Math.floor(playingIndex / PAGE_SIZE);
  lastPlayingIndex = playingIndex;
  const pages = Math.ceil(list.length / PAGE_SIZE);
  ui.albumPage = Math.min(Math.max(ui.albumPage, 0), pages - 1);
  const start = ui.albumPage * PAGE_SIZE;
  setHtml(
    els.list,
    `<ol class="rows tracks" start="${start + 1}">${list
      .slice(start, start + PAGE_SIZE)
      .map(
        (t, i) =>
          `<li class="track${isPlaying(t, np) ? " playing" : ""}"><span class="n">${start + i + 1}</span><span class="title">${esc(t.title)}</span></li>`,
      )
      .join("")}</ol>${pager(ui.albumPage, pages, "albumPage")}`,
  );
}

function pager(page, pages, key) {
  return `<nav class="pager" aria-label="Pages">
    <button class="icon" data-page="${key}" data-to="${page - 1}" aria-label="Previous page" ${page > 0 ? "" : "disabled"}>${icon("left")}</button>
    <span>${page + 1} / ${pages}</span>
    <button class="icon" data-page="${key}" data-to="${page + 1}" aria-label="Next page" ${page < pages - 1 ? "" : "disabled"}>${icon("right")}</button>
  </nav>`;
}

function renderMenu() {
  els.menu.hidden = !ui.menuOpen;
  els.menuButton.setAttribute("aria-expanded", ui.menuOpen);
  if (!ui.menuOpen) return;
  const c = counts();
  // Fixed width, and sync news replaces the Sync row's own text, so nothing resizes while it's open.
  setHtml(
    els.menu,
    `<p class="counts">${KINDS.map((k) => `${c[k]} ${LABELS[k].toLowerCase()}`).join("<br>")}</p>
     <button role="menuitem" data-action="sync" ${ui.syncing ? "disabled" : ""}>${esc(ui.status ?? "Sync library")}</button>
     ${player.error ? `<p class="note">${esc(player.error)}</p>` : ""}
     <button role="menuitem" data-action="logout">Log out</button>`,
  );
}

/** The bar is always there, empty until something plays, so starting music doesn't move anything. */
function renderNowPlaying(np) {
  const transport = (paused, enabled) => {
    const off = enabled ? "" : " disabled";
    return `<button class="icon" data-action="previous" aria-label="Previous"${off}>${icon("previous")}</button>
       <button class="icon" data-action="toggle" aria-label="${paused ? "Play" : "Pause"}"${off}>${icon(paused ? "play" : "pause")}</button>
       <button class="icon" data-action="next" aria-label="Next"${off}>${icon("next")}</button>`;
  };
  if (!np) {
    // Why playing failed, or is still starting, goes where the artist would be.
    const note = player.error ?? "Choose an album, song or playlist";
    return setHtml(
      els.now,
      `<div class="stitch"></div>
       <div class="bar idle">
         <span class="art"></span>
         <div class="text"><div class="title">Nothing playing</div><div class="sub" title="${esc(note)}">${esc(note)}</div></div>
         ${transport(true, false)}
       </div>`,
    );
  }
  setHtml(
    els.now,
    `<div class="stitch"></div>
     <div class="bar" data-action="album" title="Show this album's songs">
       ${np.art ? `<img class="art" src="${esc(np.art)}" alt="">` : `<span class="art"></span>`}
       <div class="text"><div class="title">${esc(np.title)}</div><div class="sub">${esc(np.artist)}</div></div>
       ${transport(np.paused, true)}
     </div>`,
  );
}

// ---- Events -------------------------------------------------------------------------------------

$("connect").addEventListener("click", () => {
  if (CLIENT_ID) auth.startLogin();
});

els.tabs.addEventListener("click", (e) => {
  const kind = e.target.closest("[data-kind]")?.dataset.kind;
  if (!kind) return;
  Object.assign(ui, { kind, page: 0, artistUri: null, showAlbum: false });
  render();
});

els.search.addEventListener("input", () => {
  ui.query = els.search.value;
  ui.page = 0;
  render();
});

els.search.addEventListener("keydown", (e) => {
  if (e.key === "Enter") els.search.blur();
});

els.clear.addEventListener("click", () => {
  els.search.value = ui.query = "";
  ui.page = 0;
  els.search.focus();
  render();
});

els.menuButton.addEventListener("click", (e) => {
  e.stopPropagation();
  ui.menuOpen = !ui.menuOpen;
  render();
});

document.addEventListener("click", (e) => {
  if (ui.menuOpen && !els.menu.contains(e.target)) {
    ui.menuOpen = false;
    render();
  }
});

document.addEventListener("click", (e) => {
  const row = e.target.closest("[data-row]");
  if (row) {
    const item = rows[Number(row.dataset.row)];
    if (!item) return;
    if (item.kind === "Artist") {
      ui.artistUri = item.uri;
      ui.artistPage = 0;
      render();
    } else player.play(item.uri);
    return;
  }
  const pageButton = e.target.closest("[data-page]");
  if (pageButton) {
    ui[pageButton.dataset.page] = Number(pageButton.dataset.to);
    render();
    return;
  }
  const action = e.target.closest("[data-action]")?.dataset.action;
  switch (action) {
    case "back":
      return goBack();
    case "play-artist": {
      const artist = library.items.find((it) => it.uri === ui.artistUri);
      return artist && playArtistSongs(artist);
    }
    case "sync":
      return sync();
    case "logout":
      return logout();
    case "previous":
      return player.previous();
    case "toggle":
      return player.togglePause();
    case "next":
      return player.next();
    case "album":
      ui.showAlbum = !ui.showAlbum;
      if (!ui.showAlbum) shownAlbum = null;
      render();
      return followAlbum();
  }
});

document.addEventListener("keydown", (e) => {
  const typing = e.target === els.search;
  if (e.key === "Escape") {
    if (ui.menuOpen) {
      ui.menuOpen = false;
      render();
    } else if (typing && ui.query) els.clear.click();
    else if (typing) els.search.blur();
    else goBack();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey || !ui.loggedIn) return;
  if (e.key === "/" && !els.searchBox.hidden) {
    e.preventDefault();
    els.search.focus();
  } else if (e.key === " " && !e.target.closest("button")) {
    e.preventDefault();
    player.togglePause();
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const pageButton = els.list.querySelectorAll("[data-page]")[e.key === "ArrowLeft" ? 0 : 1];
    if (pageButton && !pageButton.disabled) pageButton.click();
  }
});

player.addEventListener("change", () => {
  render();
  followAlbum();
});

// ---- Start --------------------------------------------------------------------------------------

const params = new URLSearchParams(location.search);
if (params.has("code") || params.has("error")) {
  history.replaceState(null, "", location.pathname);
  try {
    await auth.handleRedirect(params);
    ui.loggedIn = true;
  } catch (e) {
    ui.status = e.message;
  }
}

await library.load();
render();
if (ui.loggedIn) {
  player.connect();
  if (library.items.length === 0 || Date.now() - library.lastSyncMillis > STALE_MS) sync();
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
