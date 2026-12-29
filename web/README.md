# Light editor and browser playtest

Play it: https://adamstirtan.github.io/smb1-raytraced-lighting/

Edit tab: open your original ROM once. The editor renders
underground and castle levels (1-2, 4-2, 1-4 to 8-4) from it,
you place fixed lamps with live shading preview, and Build &
Play builds a patched ROM in the browser and warps the emulator
to the edited level. Build patched ROM downloads the file.
Layouts persist in localStorage and export/import as JSON.

Panning the level map: drag the Level position slider under the
map (Start and End jump to either end), Shift+scroll or a
horizontal trackpad swipe, hold Space and drag the map, or click
the map and use the left and right arrow keys. Amber numbered
circles are the lights you placed; drag them to move. Teal
circles are enemy spawn markers, where enemies appear in the
game, and the Map legend panel can hide them.

Play tab: the page bundles no ROM. Open your patched ROM
(`smb1-lighting-patched.nes`, the larger MMC3 build, about 272 KB)
once, by file picker or drag and drop. It is remembered in
IndexedDB in that browser on that device only, never uploaded, and
later visits autoload it and auto-warp straight to 1-2, where the
fixed ceiling lamp lighting is active.

If the status line says stock ROM, that file is the unpatched
mapper 0 original and has no lighting. Open the patched file
instead.

## Controls in the page

- Warp 1-1, Warp 1-2, Warp 1-4 castle: jump straight to that area.
- Auto-warp 1-2 toggle: when on, opening or autoloading the patched
  ROM warps to 1-2. The choice is remembered.
- Forget stored ROM: deletes the IndexedDB copy and returns to the
  load screen.
- Pause, step frame, reset, screenshot, sound on/off.

Keyboard: arrows move, Z is B, X is A, Enter is Start, Right Ctrl
is Select, Space pauses. Gamepads work, touch controls appear on
narrow screens.

## What is in here

- `index.html`, `style.css`, `app.js`, `editor.js`: the app.
  No build step, no CDN.
- `editor-levels.js`: parses level layout, graphics tables, and
  palettes from the user's ROM at runtime (runs the game's own
  area parser in a small 6502 sandbox).
- `patcher.js` + `engine-blob.js`: in-browser ROM builder. The
  blob is our original lighting engine, regenerated from the 6502
  sources with `make engine-blob`.
- `vendor/jsnes.min.js`: JSNES 3.1.0, a JavaScript NES emulator by
  Ben Firshman, https://github.com/bfirsh/jsnes, vendored locally.
- `vendor/LICENSE-jsnes`: the JSNES license, Apache-2.0.

## Run locally

```sh
cd web
python3 -m http.server 8000
# open http://localhost:8000
```

IndexedDB is per origin, so a ROM stored on the Pages site is not
visible to a localhost copy, and vice versa.

## Deploy

GitHub Pages, via `.github/workflows/pages.yml`. Pushes to `main`
that touch `web/` redeploy automatically.
