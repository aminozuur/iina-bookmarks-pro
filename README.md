# Bookmarks for IINA

Save moments in any video with one key, see them as thumbnails, and jump back with a click. Bookmarks are saved per video, follow the file when you rename or move it, and come with short preview clips.

![The bookmark stack over a playing video](docs/stack.webp)

![The library window with every bookmarked video](docs/library.webp)

## Shortcuts

| Key | What it does |
|---|---|
| **B** | Bookmark the current moment |
| **N** | Show or hide the bookmarks of this video |
| **J** / **K** | Jump to the previous / next bookmark |
| **L** | Open the library of all bookmarked videos |

Every action is also in IINA's **Plugin** menu. The keys are free in IINA's default key bindings and can be changed at the top of `main.js`.

## What it does

**Bookmark a moment.** Press **B**. A card in the upper-left corner confirms it with the frame you saved. Playback isn't interrupted.

**See this video's bookmarks.** Press **N** for a stack of thumbnails on the left. Click one to jump there, hover it to play a short preview, or click its ✕ to delete it. **J** and **K** step through them without opening anything. When you open a video that has bookmarks, the stack shows itself for a few seconds, and a thin strip at the bottom marks where each bookmark is.

**Save a clip.** Hover a bookmark and point at the ↓ in its corner, then pick **5S**, **10S** or **30S**. The clip after the bookmark is saved to your Downloads folder in full quality, with sound, as `IINA Clip - <video name> - 15m15s.mp4`, so searching Finder for "iina clip" finds them all. A small note in the corner says when it's saved; click it to show the file in Finder. Works in the stack and in the library, and needs ffmpeg.

**Browse every video.** Press **L** for the library: all your bookmarked videos, most recently watched first, with search and a thumbnail size slider. Clicking a bookmark opens that video at that moment in a new IINA window. A video that has moved since you last opened it shows a **Locate…** button.

**Back up and move.** **Export** in the library saves everything as one zip file, as a full backup with preview clips or a small one without. **Import** only ever adds: bookmarks that are already there are skipped, and nothing is deleted or overwritten. Because videos are recognized by their content, an import on another Mac finds the same videos wherever they're stored.

**Chapters.** Bookmarks are also added to the video's chapter list, so they appear in IINA's Chapters panel, and as ticks on the seek bar if IINA's "Show chapter position in progress bar" setting is on.

## ffmpeg is optional

With [ffmpeg](https://ffmpeg.org) installed (`brew install ffmpeg`), hovering a thumbnail plays a silent 5-second clip of what follows the bookmark. ffmpeg cuts it straight from the video file in the background, so playback is never touched. Each clip is around 70 KB.

The same goes for saving clips: ffmpeg cuts them from the original file, using the Mac's hardware encoder, so a 30-second clip takes a few seconds.

Without ffmpeg, everything else works the same: bookmarks show their still thumbnail, and there's no ↓. Install it later and existing bookmarks get their clips the next time their video opens.

## Privacy

Everything stays on your Mac. Bookmarks, thumbnails and clips are stored in IINA's data folder for the plugin, and nothing is sent anywhere: the plugin makes no network requests. It only uses tools that come with macOS (and ffmpeg, if you have it) to read video files and make thumbnails.

The plugin asks IINA for three permissions:

- **Show OSD**: short on-screen messages, like "Bookmark 2/6 · 15:15".
- **Video overlay**: the card, the stack and the strip drawn over the video.
- **File system**: saving bookmarks, reading a few MB of a video to recognize it, and running the tools above.

An export contains thumbnails of what you've bookmarked and the paths of your video files, so treat it like a private file.

## How videos are recognized

A local video is identified by a fingerprint of its content: its exact size plus a SHA-256 of its first, middle and last MiB. That's why bookmarks survive renaming and moving, and why it's fast even for very large files (about 50 ms for 40 GB). Two copies of the same file share their bookmarks; a re-encoded file counts as a new video. Streams are identified by their URL.

## Install

Requires IINA 1.4 or later on macOS.

For development, link the folder into IINA:

```bash
/Applications/IINA.app/Contents/MacOS/iina-plugin link .
```

Restart IINA and turn the plugin on under **Settings → Plugins**. After changing the code, choose **Plugin → Reload All Plugins**. To remove the link, run `iina-plugin unlink .`.

To build an installable `.iinaplgz` package:

```bash
/Applications/IINA.app/Contents/MacOS/iina-plugin pack .
```

## Files

- `Info.json`: the plugin manifest and permissions
- `main.js`: shortcuts, capturing, storage, fingerprints, export and import
- `overlay.html`: everything drawn over the video: the card, the stack and the strip
- `library.html`: the library window

## License

MIT. See [LICENSE](LICENSE).
