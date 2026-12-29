# Browser playtest

A static web app that runs the lighting demo in the browser, so it can
be playtested without installing an emulator.

Play it: https://adamstirtan.github.io/smb1-raytraced-lighting/

## What is in here

- `index.html`, `style.css`, `app.js`: the app. No build step, no CDN.
- `demo.nes`: the lighting demo ROM. This is original code and
  original placeholder art written for this project. It contains no
  Nintendo code, graphics, or other game data, which is why it is the
  one `.nes` file allowed in git (see the exception in `.gitignore`).
  Refresh it from source with `make web-demo` in the repo root.
- `vendor/jsnes.min.js`: JSNES 3.1.0, a JavaScript NES emulator by
  Ben Firshman, https://github.com/bfirsh/jsnes, vendored locally so
  the page works offline and never depends on a CDN.
- `vendor/LICENSE-jsnes`: the JSNES license, Apache-2.0.

## Controls

| Key | NES button | In the demo |
| --- | --- | --- |
| Arrow keys | D-pad | Move the explorer |
| Z | B | Break / restore the cracked block |
| X | A | |
| Enter | Start | |
| Right Ctrl | Select | |
| Space | | Pause / resume |

Gamepads work. On narrow screens, touch controls appear. Buttons in
the rail pause, step one frame, reset, download a PNG screenshot, and
reload the demo.

## Loading your own ROM

Use "Open your ROM" or drag a `.nes` file onto the screen. The file
is read by your browser and emulated locally in the tab. It is never
uploaded, stored, or sent anywhere. This is how you playtest a
patched build of your own legally obtained Super Mario Bros. ROM:
patch it on your machine, then open the result here.

## Run locally

Serve the folder over HTTP, since the app fetches `demo.nes`:

```sh
cd web
python3 -m http.server 8000
# open http://localhost:8000
```

## Deploy

GitHub Pages, via `.github/workflows/pages.yml`. Pushes to `main`
that touch `web/` redeploy automatically.
