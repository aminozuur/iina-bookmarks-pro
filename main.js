const { core, event, mpv, overlay, menu, file, utils, console } = iina;

const THUMB_SIZE = 480; // max thumbnail dimension in px; sharp even when the stack is large
const PREVIEW_SIZE = 320; // hover-preview frames are smaller to keep storage low
const PREVIEW_FRAMES = 10;
const PREVIEW_STEP = 0.5; // seconds of video between preview frames, so a preview covers 5s
const FREEZE_SIZE = 1920; // the still shown over the video while preview frames are captured

let bookmarks = [];
let storePath = null;
let fileChapters = []; // the video's own chapters, kept so bookmarks are added alongside them
let stackOpen = false; // the Shift+B thumbnail stack
let stackPeek = false; // opened automatically with the video; closes itself unless hovered
let overlayListening = false;
let capturing = false; // a bookmark's frames are being captured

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Save the frame mpv is showing, at full size, and return the file's path.
function grab(name) {
  const shot = utils.resolvePath(`@tmp/${name}.jpg`);
  mpv.command("screenshot-to-file", [shot, "video"]);
  return shot;
}

// Shrink a grabbed frame with sips and return it as a data URI.
// `name` keeps temp files apart, so several frames can be shrunk at once.
async function shrink(shot, size, name) {
  const small = utils.resolvePath(`@tmp/${name}-small.jpg`);
  try {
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

// Seek exactly and wait until mpv has decoded the frame there. IINA has no seek-done
// event for plugins, so poll mpv's own state.
async function seekExact(time) {
  mpv.command("seek", [String(time), "absolute+exact"]);
  for (let waited = 0; waited < 3000; waited += 20) {
    await sleep(20);
    if (!mpv.getFlag("seeking") && Math.abs(mpv.getNumber("time-pos") - time) < 0.1) return true;
  }
  return false;
}

// Grab the frames for the 5 seconds after `time` by stepping through them, then return
// to `time`. The caller pauses playback and covers the video while this runs.
async function grabAhead(time) {
  const duration = core.status.duration || Infinity;
  const shots = [];
  for (let i = 1; i < PREVIEW_FRAMES; i++) {
    const t = time + i * PREVIEW_STEP;
    if (t > duration - 0.1 || !(await seekExact(t))) break;
    shots.push(grab(`preview-${i}`));
  }
  await seekExact(time);
  return shots;
}

async function addBookmark() {
  const path = storePath;
  const time = core.status.position;
  if (!path || time == null || capturing) return;
  capturing = true;
  const wasPaused = core.status.paused;

  try {
    mpv.set("pause", true);
    const shot = grab("bookmark");
    let shots = [shot];

    // Cover the video with the current frame, so stepping ahead for the preview is invisible.
    try {
      overlay.show();
      overlay.postMessage("freeze", { image: await shrink(shot, FREEZE_SIZE, "freeze") });
      await sleep(50);
      shots = shots.concat(await grabAhead(time));
    } finally {
      overlay.postMessage("freeze", { image: null });
      if (!wasPaused) mpv.set("pause", false);
    }

    const [thumb, ...frames] = await Promise.all([
      shrink(shot, THUMB_SIZE, "thumb"),
      ...shots.map((s, i) => shrink(s, PREVIEW_SIZE, `frame-${i}`)),
    ]);
    if (path !== storePath) return; // video changed while capturing

    bookmarks.push({ id: Date.now(), time, thumb, frames: frames.filter(Boolean) });
    bookmarks.sort((a, b) => a.time - b.time);
    save();
    syncChapters();
    render();
    flashStrip(time);
    overlay.postMessage("added", { thumb, label: `Bookmarked ${formatTime(time)}` });
  } finally {
    capturing = false;
  }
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
