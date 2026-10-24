const { core, event, mpv, overlay, menu, file, utils, console } = iina;

const THUMB_SIZE = 480; // max thumbnail dimension in px; sharp even when the stack is large
const PREVIEW_SIZE = 320; // hover-preview frames are smaller to keep storage low
const PREVIEW_FRAMES = 10;
const PREVIEW_STEP = 0.5; // seconds of video between preview frames, so a preview covers 5s

let bookmarks = [];
let storePath = null;
let fileChapters = []; // the video's own chapters, kept so bookmarks are added alongside them
let stackOpen = false; // the Shift+B thumbnail stack
let stackPeek = false; // opened automatically with the video; closes itself unless hovered
let overlayListening = false;
let capturingPreview = false;
let previewDirty = false; // preview frames captured but not yet saved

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
      ? bookmarks.map((b) => ({
          id: b.id,
          time: b.time,
          thumb: b.thumb,
          frames: (b.frames || []).filter(Boolean),
          label: formatTime(b.time),
        }))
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
  if (previewDirty) save(); // keep frames captured for the previous video
  previewDirty = false;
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
// `name` keeps temp files apart, so a thumbnail and a preview frame can be captured at once.
async function captureFrame(size, name) {
  const shot = utils.resolvePath(`@tmp/${name}-shot.jpg`);
  const small = utils.resolvePath(`@tmp/${name}.jpg`);
  try {
    mpv.command("screenshot-to-file", [shot, "video"]);
    const resized = await utils.exec("/usr/bin/sips", [
      "-Z", String(size), "-s", "format", "jpeg", "-s", "formatOptions", "60",
      shot, "--out", small,
    ]);
    if (resized.status !== 0) return null;
    const encoded = await utils.exec("/usr/bin/base64", ["-i", small]);
    if (encoded.status !== 0) return null;
    return "data:image/jpeg;base64," + encoded.stdout.replace(/\s/g, "");
  } catch (e) {
    console.log(`Bookmarks: frame capture failed: ${e}`);
    return null;
  }
}

// While the video plays through the 5 seconds after a bookmark, grab one small frame per
// half second. Hovering the bookmark in the stack plays them back (see overlay.html).
// This also fills in previews for older bookmarks whenever playback passes them.
async function capturePreviewFrame() {
  if (capturingPreview || !storePath || core.status.paused) return;
  const pos = core.status.position;
  if (pos == null) return;
  const b = bookmarks.find((b) => pos >= b.time && pos < b.time + PREVIEW_FRAMES * PREVIEW_STEP);
  const slot = b ? Math.floor((pos - b.time) / PREVIEW_STEP) : -1;
  if (!b || (b.frames && b.frames[slot])) {
    // outside any preview window: write what was captured in one go, not frame by frame
    if (previewDirty) {
      previewDirty = false;
      save();
      render();
    }
    return;
  }

  capturingPreview = true;
  const path = storePath;
  const frame = await captureFrame(PREVIEW_SIZE, "preview");
  capturingPreview = false;
  if (!frame || path !== storePath || !bookmarks.includes(b)) return;
  b.frames = b.frames || [];
  b.frames[slot] = frame;
  previewDirty = true;
}

async function addBookmark() {
  const path = storePath;
  const time = core.status.position;
  if (!path || time == null) return;

  const thumb = await captureFrame(THUMB_SIZE, "thumb");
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

// Checked twice per frame step, so no half-second slot is skipped.
setInterval(capturePreviewFrame, (PREVIEW_STEP * 1000) / 2);

// "Reload All Plugins" reruns this script in a player whose window and video are already
// open, so the events above won't fire again. Catch up on both here.
if (core.window.loaded) setUpWindow();
if (mpv.getString("path")) loadPlaying();

// A reload also empties IINA's Plugin menu, which holds the B / Shift+B shortcuts, and IINA
// doesn't rebuild it until the app is refocused. setTimeout runs after the reload has finished.
setTimeout(() => menu.forceUpdate(), 0);
