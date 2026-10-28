# Bookmarks for IINA

Press **B** during playback to bookmark the current position. A card in the upper-left corner shows the frame you bookmarked.

Press **N** (or choose **Plugin → Show Bookmarks**) to show all bookmarks as a stack of thumbnails in the upper-left corner. Click a thumbnail to jump to it, or hover and click ✕ to delete it. Press **N** again to hide the stack.

Press **K** to jump to the next bookmark (after the last one it starts over at the first) and **J** to jump to the previous one. Pressing **J** right after a bookmark skips back past it, like "previous track". The shortcuts are set at the top of `main.js`.

Press **L**, click **Show library** under the stack, or choose **Plugin → Bookmark Library** to open a window with the bookmarks of every video, most recently watched first. Search by video name, resize the thumbnails with the slider, hover a thumbnail to play its clip, click one to open that video at that moment in a new IINA window (or just jump, if it is the video already playing), or click its ✕ to delete it. A video that has moved since you last opened it is shown dimmed with a **Locate…** button: pick the file, and the plugin checks its fingerprint to make sure it's the same video. Videos bookmarked before the library existed show their names once you've opened them again, or once you locate them.

**Export** in the library saves every bookmark as one zip file. It offers a **Full backup**, with the hover previews, or a **Small backup** of bookmarks and thumbnails only (about a quarter of the size; the preview videos are made again when each video opens, on a Mac with ffmpeg). **Import** reads such a file and only ever adds: bookmarks already here are skipped, nothing is deleted or overwritten. Bookmarks are matched to videos by fingerprint, so an export moves to another Mac and finds the same videos there, wherever they're stored.

If [ffmpeg](https://ffmpeg.org) is installed (for example with `brew install ffmpeg`), hovering a thumbnail plays a short, silent clip of the 5 seconds after the bookmark. ffmpeg cuts it straight from the video file in the background, so playback is never paused or touched. Bookmarks made before ffmpeg was installed get their clip the next time their video opens. Without ffmpeg, bookmarks just show their still thumbnail.

When you open a video that has bookmarks, the thumbnail stack appears for a few seconds, and stays as long as the mouse is over it. A thin strip near the bottom of the video also marks where each bookmark is, then fades out. It also appears when you add or remove a bookmark, or press **N**.

Bookmarks are also added to the video's chapter list, so they appear in IINA's Chapters panel. If you've turned on IINA's "Show chapter position in progress bar" setting, they also show as ticks on the seek bar. IINA only reads chapters when a file opens, so a bookmark added during playback shows there the next time you open that video.

Bookmarks are saved for each video as JSON in the plugin's data folder. A local video is recognized by a fingerprint of its content: its size plus a SHA-256 of its first, middle and last MiB. So bookmarks follow a video when it's renamed or moved, and reading those 3 MiB takes milliseconds even for very large files. Streams are recognized by their URL. Bookmarks saved by earlier versions, which went by file path, are moved over the first time their video opens.

## Files

- `Info.json`: plugin manifest and permissions
- `main.js`: the shortcut, thumbnail capture, storage and seeking
- `library.html`: the library window
- `overlay.html`: everything drawn over the video: the bookmark strip, the "bookmarked" card and the thumbnail stack

Thumbnails are taken with mpv's `screenshot-to-file`, then resized and base64-encoded with the `sips` and `base64` tools that ship with macOS. Nothing else needs to be installed.

## Install (development)

```bash
/Applications/IINA.app/Contents/MacOS/iina-plugin link .
```

Restart IINA and enable the plugin under Settings → Plugins. To remove the link later, run `iina-plugin unlink .`.

## Package

```bash
/Applications/IINA.app/Contents/MacOS/iina-plugin pack .
```
