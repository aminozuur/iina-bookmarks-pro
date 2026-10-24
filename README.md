# Bookmarks for IINA

Press **B** during playback to bookmark the current position. A card in the upper-right corner shows the frame you bookmarked.

Press **Shift+B** (or choose **Plugin → Show Bookmarks**) to show all bookmarks as a stack of thumbnails in the upper-left corner. Click a thumbnail to jump to it, or hover and click ✕ to delete it. Press **Shift+B** again to hide the stack.

Hovering a thumbnail plays a short preview of the 5 seconds after the bookmark. The plugin captures it when you press **B**: it briefly steps through those 5 seconds and returns, showing the current frame over the video meanwhile, so playback isn't visibly disturbed.

When you open a video that has bookmarks, the thumbnail stack appears for a few seconds, and stays as long as the mouse is over it. A thin strip near the bottom of the video also marks where each bookmark is, then fades out. It also appears when you add or remove a bookmark, or press **Shift+B**.

Bookmarks are also added to the video's chapter list, so they appear in IINA's Chapters panel. If you've turned on IINA's "Show chapter position in progress bar" setting, they also show as ticks on the seek bar. IINA only reads chapters when a file opens, so a bookmark added during playback shows there the next time you open that video.

Bookmarks are saved for each video as JSON in the plugin's data folder, under a hash of the video's path or URL.

## Files

- `Info.json`: plugin manifest and permissions
- `main.js`: the shortcut, thumbnail capture, storage and seeking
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
