const { core, event, mpv, overlay, menu, file, utils, console } = iina;

const THUMB_SIZE = 480; // max thumbnail dimension in px; sharp even when the stack is large

let bookmarks = [];
let storePath = null;
let fileChapters = []; // the video's own chapters, kept so bookmarks are added alongside them
let stackOpen = false; // the Shift+B thumbnail stack
let stackPeek = false; // opened automatically with the video; closes itself unless hovered
let overlayListening = false;

// FNV-1a: turns a file path/URL into a short, filesystem-safe key.
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function formatTime(sec) {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

function render() {
  if (!bookmarks.length) stackOpen = false;
  overlay.postMessage("stack", {
    open: stackOpen,
    peek: stackPeek,
    items: stackOpen
      ? bookmarks.map((b) => ({ id: b.id, time: b.time, thumb: b.thumb, label: formatTime(b.time) }))
      : [],
  });
}

// IINA ignores overlay listeners until the overlay page has loaded, so register on first use.
function listenToOverlay() {
  if (overlayListening) return;
  overlay.setClickable(true); // only elements marked data-clickable take clicks
  overlay.onMessage("seek", ({ time }) => core.seekTo(time));
  overlay.onMessage("remove", ({ id }) => removeBookmark(id));
  overlay.onMessage("stack-closed", () => (stackOpen = stackPeek = false));
  overlayListening = true;
}

function openStack(peek) {
  listenToOverlay();
  stackOpen = true;
  stackPeek = peek;
  overlay.show();
  render();
  flashStrip();
}

function toggleStack() {
  if (!bookmarks.length) {
    core.osd("No bookmarks yet · press B to add one");
  } else if (stackOpen) {
    stackOpen = stackPeek = false;
    render();
  } else {
    openStack(false);
  }
}

function countLabel() {
  return bookmarks.length === 1 ? "1 bookmark" : `${bookmarks.length} bookmarks`;
}

// Briefly show the bookmark strip over the video (see overlay.html).
function flashStrip(highlight) {
  const duration = core.status.duration;
  if (!bookmarks.length || !duration) return;
  overlay.show(); // the page is transparent apart from the strip, which fades itself out
  overlay.postMessage("show", {
    times: bookmarks.map((b) => b.time),
    duration,
    position: core.status.position || 0,
    label: countLabel(),
    highlight,
  });
}

function save() {
  if (storePath) file.write(storePath, JSON.stringify(bookmarks));
}

// Expose bookmarks to mpv as chapters, so IINA draws them as ticks on the seek bar.
// IINA only reads chapters when a file loads, so new ticks show up the next time it opens.
const START_CHAPTER = "Start";
const isOwnChapter = (c) => /^Bookmark \d/.test(c.title) || (c.title === START_CHAPTER && c.time === 0);

function syncChapters() {
  const marks = bookmarks.map((b) => ({ title: `Bookmark ${formatTime(b.time)}`, time: b.time }));
  const chapters = fileChapters.concat(marks).sort((a, b) => a.time - b.time);
  // IINA never draws a tick for the first chapter, so make sure one starts at 0.
  if (chapters.length && chapters[0].time > 0) chapters.unshift({ title: START_CHAPTER, time: 0 });
  try {
    mpv.set("chapter-list", chapters);
  } catch (e) {
    console.log(`Bookmarks: could not set chapters: ${e}`);
  }
}

function load(url) {
  storePath = url ? `@data/${hash(url)}.json` : null;
  bookmarks = [];
  if (storePath && file.exists(storePath)) {
    try {
      bookmarks = JSON.parse(file.read(storePath)) || [];
    } catch (e) {
      console.log(`Bookmarks: could not parse ${storePath}: ${e}`);
    }
  }
  // After a plugin reload, mpv still holds the chapters we added last time; drop them.
  fileChapters = (mpv.getNative("chapter-list") || []).filter((c) => !isOwnChapter(c));
  if (bookmarks.length) syncChapters();
  stackOpen = stackPeek = false;
  render();
}

// Grab the current frame with mpv, shrink it with sips and return it as a data URI.
async function captureThumbnail() {
  const shot = utils.resolvePath("@tmp/bookmark-shot.jpg");
  const thumb = utils.resolvePath("@tmp/bookmark-thumb.jpg");
  try {
    mpv.command("screenshot-to-file", [shot, "video"]);
    const resized = await utils.exec("/usr/bin/sips", [
      "-Z", String(THUMB_SIZE), "-s", "format", "jpeg", "-s", "formatOptions", "60",
      shot, "--out", thumb,
    ]);
    if (resized.status !== 0) return null;
    const encoded = await utils.exec("/usr/bin/base64", ["-i", thumb]);
    if (encoded.status !== 0) return null;
    return "data:image/jpeg;base64," + encoded.stdout.replace(/\s/g, "");
  } catch (e) {
    console.log(`Bookmarks: thumbnail failed: ${e}`);
    return null;
  }
}

async function addBookmark() {
  const path = storePath;
  const time = core.status.position;
  if (!path || time == null) return;

  const thumb = await captureThumbnail();
  if (path !== storePath) return; // video changed while capturing

  bookmarks.push({ id: Date.now(), time, thumb });
  bookmarks.sort((a, b) => a.time - b.time);
  save();
  syncChapters();
  render();
  flashStrip(time);
  overlay.postMessage("added", { thumb, label: `Bookmarked ${formatTime(time)}` });
}

function removeBookmark(id) {
  bookmarks = bookmarks.filter((b) => b.id !== id);
  save();
  syncChapters();
  render();
  flashStrip();
}

menu.addItem(menu.item("Add Bookmark", addBookmark, { keyBinding: "b" }));
menu.addItem(menu.item("Show Bookmarks", toggleStack, { keyBinding: "Shift+b" }));

function setUpWindow() {
  overlay.loadFile("overlay.html");
  overlayListening = false; // loadFile clears overlay listeners
}

// The key matches IINA's core.status.url ("file://" + path for local files).
function loadPlaying() {
  const path = mpv.getString("path");
  load(path && (path.includes("://") ? path : `file://${path}`));
}

event.on("iina.window-loaded", setUpWindow);

// Show a video's bookmarks for a few seconds once it starts playing.
// The delay keeps IINA's own file-open messages from covering ours.
event.on("iina.file-loaded", () => {
  if (!bookmarks.length) return;
  setTimeout(() => {
    if (bookmarks.length && !stackOpen) openStack(true);
  }, 1000);
});

// Load during mpv's preload step, before IINA reads the chapter list for the seek bar.
mpv.addHook("on_preloaded", 50, loadPlaying);

// "Reload All Plugins" reruns this script in a player whose window and video are already
// open, so the events above won't fire again. Catch up on both here.
if (core.window.loaded) setUpWindow();
if (mpv.getString("path")) loadPlaying();

// A reload also empties IINA's Plugin menu, which holds the B / Shift+B shortcuts, and IINA
// doesn't rebuild it until the app is refocused. setTimeout runs after the reload has finished.
setTimeout(() => menu.forceUpdate(), 0);
