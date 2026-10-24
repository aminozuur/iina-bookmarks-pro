const { core, event, mpv, overlay, menu, file, utils, console } = iina;

// Change the shortcuts here; menus and on-screen hints follow. Format: mpv key names.
const ADD_KEY = "b";
const SHOW_KEY = "n"; // sits right next to B

const THUMB_SIZE = 480; // max thumbnail dimension in px; sharp even when the stack is large
const CLIP_WIDTH = 320; // hover-preview clips are small to keep storage low
const CLIP_SECONDS = 5;

// Hover previews are short clips cut by ffmpeg straight from the video file, so playback is
// never touched. ffmpeg isn't part of macOS or IINA; without it bookmarks just have a still.
const FFMPEG = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/local/bin/ffmpeg"]
  .find((p) => utils.fileInPath(p));
// Prefer x264 (smallest files); fall back to Apple's hardware encoder for builds without it.
const ENCODERS = [
  ["-c:v", "libx264", "-crf", "28", "-preset", "veryfast"],
  ["-c:v", "h264_videotoolbox", "-b:v", "500k"],
];

let bookmarks = [];
let storePath = null;
let fileChapters = []; // the video's own chapters, kept so bookmarks are added alongside them
let stackOpen = false; // the thumbnail stack (SHOW_KEY)
let stackPeek = false; // opened automatically with the video; closes itself unless hovered
let videoFile = null; // local path of the playing video, for ffmpeg; null for streams
let overlayListening = false;
let makingClips = false;
let windowFocused = true; // a new window opens focused; "iina.window-main.changed" keeps it current

// FNV-1a: turns a file path/URL into a short, filesystem-safe key.
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

// "Shift+b" -> ["SHIFT", "B"], for showing a shortcut to the user.
function keyParts(key) {
  const names = { Meta: "CMD", Alt: "OPTION", Ctrl: "CTRL" };
  return key.split("+").map((k) => names[k] || k.toUpperCase());
}
const keyLabel = (key) => keyParts(key).join(" + ");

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
          clip: b.clip || null,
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
    core.osd(`No bookmarks yet · press ${keyLabel(ADD_KEY)} to add one`);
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
      bookmarks.forEach((b) => delete b.frames); // flipbook previews from earlier versions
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

async function toDataURI(path, type) {
  const encoded = await utils.exec("/usr/bin/base64", ["-i", path]);
  return encoded.status === 0 ? `data:${type};base64,${encoded.stdout.replace(/\s/g, "")}` : null;
}

// Grab the frame mpv is showing, shrink it with sips and return it as a data URI.
async function captureThumbnail() {
  const shot = utils.resolvePath("@tmp/bookmark-shot.jpg");
  const thumb = utils.resolvePath("@tmp/bookmark-thumb.jpg");
  try {
    mpv.command("screenshot-to-file", [shot, "video"]);
    const resized = await utils.exec("/usr/bin/sips", [
      "-Z", String(THUMB_SIZE), "-s", "format", "jpeg", "-s", "formatOptions", "60",
      shot, "--out", thumb,
    ]);
    return resized.status === 0 ? await toDataURI(thumb, "image/jpeg") : null;
  } catch (e) {
    console.log(`Bookmarks: thumbnail failed: ${e}`);
    return null;
  }
}

// Cut the CLIP_SECONDS after `time` out of `source` as a small, silent mp4 data URI.
async function makeClip(source, time) {
  const out = utils.resolvePath("@tmp/bookmark-clip.mp4");
  for (const encoder of ENCODERS) {
    try {
      const done = await utils.exec(FFMPEG, [
        "-v", "error", "-y", "-ss", String(time), "-i", source, "-t", String(CLIP_SECONDS),
        "-an", "-vf", `scale=${CLIP_WIDTH}:-2`, "-pix_fmt", "yuv420p", ...encoder,
        "-movflags", "+faststart", out,
      ]);
      if (done.status === 0) return await toDataURI(out, "video/mp4");
    } catch (e) {
      console.log(`Bookmarks: ffmpeg failed: ${e}`);
    }
  }
  return null;
}

// Make clips, one at a time, for every bookmark of this video that lacks one. This also
// upgrades bookmarks saved before clips existed, the next time their video opens.
async function makeMissingClips() {
  if (makingClips || !FFMPEG || !videoFile) return;
  makingClips = true;
  const path = storePath;
  const source = videoFile;
  const tried = new Set();
  try {
    let b;
    while ((b = bookmarks.find((b) => !b.clip && !tried.has(b.id)))) {
      tried.add(b.id);
      const clip = await makeClip(source, b.time);
      if (path !== storePath) return; // video changed meanwhile
      if (!clip) continue;
      b.clip = clip;
      save();
      render();
    }
  } finally {
    makingClips = false;
    if (path !== storePath) makeMissingClips(); // start over for the video that's open now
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
  // The card sits where the stack opens; an open stack shows the new bookmark itself.
  if (!stackOpen) {
    overlay.postMessage("added", {
      thumb,
      label: `Bookmarked ${formatTime(time)}`,
      keys: keyParts(SHOW_KEY), // shown as keycaps in "Press … to see bookmarks"
    });
  }
  makeMissingClips();
}

function removeBookmark(id) {
  bookmarks = bookmarks.filter((b) => b.id !== id);
  save();
  syncChapters();
  render();
  flashStrip();
}

// Every IINA window runs its own copy of this plugin, but there is one Plugin menu, holding the
// shortcuts of whichever window it was last built for. If it's stale, a key press reaches the
// copy of a window in the background: do nothing there, and have the menu rebuilt.
function forFocusedWindow(action) {
  return () => {
    if (windowFocused) return action();
    menu.forceUpdate();
  };
}

menu.addItem(menu.item("Add Bookmark", forFocusedWindow(addBookmark), { keyBinding: ADD_KEY }));
menu.addItem(menu.item("Show Bookmarks", forFocusedWindow(toggleStack), { keyBinding: SHOW_KEY }));

function setUpWindow() {
  overlay.loadFile("overlay.html");
  overlayListening = false; // loadFile clears overlay listeners
}

// The key matches IINA's core.status.url ("file://" + path for local files).
function loadPlaying() {
  const path = mpv.getString("path");
  videoFile = path && !path.includes("://") ? path : null;
  load(path && (path.includes("://") ? path : `file://${path}`));
  makeMissingClips();
}

event.on("iina.window-loaded", setUpWindow);

// IINA rebuilds the menu when a window gets focus; rebuild once more after the switch has
// settled, so it's this window's shortcuts that end up in it.
event.on("iina.window-main.changed", (focused) => {
  windowFocused = focused;
  if (focused) setTimeout(() => menu.forceUpdate(), 0);
});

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

// A reload also empties IINA's Plugin menu, which holds the B / N shortcuts, and IINA
// doesn't rebuild it until the app is refocused. setTimeout runs after the reload has finished.
setTimeout(() => menu.forceUpdate(), 0);
