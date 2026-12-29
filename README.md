# clipclip

Cut phone video clips to the beat of a song, sized for Instagram, TikTok or YouTube. Runs in Safari on iPhone with no install and no build step.

**Open it:** https://warunthp.github.io/clipclip/ (GitHub Pages, updated on every push to `main`). In Safari, tap Share → Add to Home Screen to use it like an app.

## How it works

1. **Music first.** Pick where you'll post, then choose a song (mp3, m4a or wav from Files). The app finds the beat and suggests the strongest part of the song, starting where it gets louder. Change the length (15s / 30s / 45s / max) or drag the pink section on the waveform. "From the beginning" starts at 0:00. The music always ends on a beat and never goes over the platform's music limit.
2. **Cut timing.** Choose how often to cut: every beat, 2 beats, 1 bar or 2 bars. Then **Lock timing**: each slot's start and length are now fixed.
3. **Clips.** Add clips from Photos. They fill the empty slots in order and are trimmed automatically to the middle part of each clip. Tap a slot to move which part of the clip is used, or to swap the clip. Removing a clip leaves an empty slot with the same timing, so you pick another clip for it. A clip shorter than its slot is flagged, and its last frame holds.
4. **Export.** Pick the size (Full HD or 720p), preview it, then export. Export plays the video once in real time, so keep the screen open. Then **Save / Share** → *Save Video* puts it in Photos.

## Themes

Pick a style in step 1, before locking the timing, because the style changes the slots.

- **Simple cuts:** full-screen hard cuts on the beat.
- **Stack intro:** opens on one beat of black. Then three horizontal strips appear one beat apart (top, bottom, middle), each playing its own clip. After that come full-screen cuts. The title appears with the middle strip.

Both themes can show a title (two lines plus a handwritten word), typed in step 3. The title lines and the handwritten word each take one of 20 fonts built into iOS and macOS (`FONTS` in [js/themes.js](js/themes.js)) and their own size (40–250%). The whole title can be moved by dragging it on the preview or with the left/right and top/bottom sliders. To add a theme, add an entry to [js/themes.js](js/themes.js). A new kind of opening also needs a case in `buildSlots` in [js/beat.js](js/beat.js).

## Platform presets

| Preset | Size | Music limit |
|---|---|---|
| Instagram Reels | 1080×1920 (9:16) | 90s |
| Instagram Story | 1080×1920 (9:16) | 60s |
| Instagram Feed | 1080×1350 (4:5) | 90s |
| TikTok | 1080×1920 (9:16) | 60s |
| YouTube Shorts | 1080×1920 (9:16) | 60s |
| YouTube video | 1920×1080 (16:9) | none |

Platforms change these rules. Check them and edit [js/platforms.js](js/platforms.js) if needed. The app keeps 0.4s under each limit.

## Run it

```bash
npm start
```

That serves the folder on port 5173. On a Mac, open http://localhost:5173.

**On your iPhone (same Wi-Fi):** find your Mac's IP address (System Settings → Wi-Fi → Details), then open `http://<mac-ip>:5173` in Safari. Tap Share → *Add to Home Screen* to use it like an app.

Over plain `http://`, iOS won't show the Share sheet, so **Save / Share** downloads the file to Files instead (from there, Share → Save Video). To get the Share sheet, host the folder on any HTTPS static host (for example GitHub Pages or Netlify). It's plain static files, so no server code is needed.

## Limits

- Needs Safari on iOS 14.5 or newer (MediaRecorder + canvas capture). iPhone saves MP4; desktop Chrome saves WebM.
- Songs from Apple Music are copy-protected and can't be read. Use your own audio files.
- Export is real time: a 30s video takes about 30s. Leaving the app mid-export stops it.
- Beat detection assumes a steady 4/4 beat. Songs with no clear beat fall back to a 0.5s grid.

## Code

- [js/beat.js](js/beat.js): beat tracking, best-part suggestion, slot timing (pure functions, tested)
- [js/platforms.js](js/platforms.js): output sizes and music limits
- [js/renderer.js](js/renderer.js): plays slots in sync with the music on a canvas and records it
- [js/waveform.js](js/waveform.js): waveform with draggable section
- [js/app.js](js/app.js): the three-step UI

```bash
npm test
```
