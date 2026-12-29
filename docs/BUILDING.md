# Building

## Lighting demo ROM

Requires cc65 (`ca65`, `ld65`) and python3.

```sh
make
```

This generates original CHR tiles and scene data with
`tools/gen_assets.py`, assembles `src/demo.s`, and links
`build/smb-lighting-demo.nes`. Run it in any NES emulator.
Controls: Left/Right move, B breaks or restores the cracked block.

Headless screenshots, optional:

```sh
pip install nes-py pillow
python3 tools/capture.py build/smb-lighting-demo.nes /tmp/shots
```

Screenshots are for local review and are not committed by default.

## Browser playtest

`web/` is a static app, no build step. It vendors JSNES 3.1.0
(Apache-2.0) and bundles no ROM. The user opens their patched ROM
once; it is remembered in IndexedDB in that browser only and
auto-warps to 1-2 on later visits.

Serve locally with `python3 -m http.server 8000` inside `web/`.
GitHub Pages deploys automatically on pushes to `main` that touch
`web/`. See [../web/README.md](../web/README.md).

## Ground rules

- The base SMB1 ROM is never committed. Keep your legally obtained
  copy outside the repo, or in a path covered by `.gitignore`.
- Build output and patched ROMs go in `build/`, which is gitignored.
- What gets published for SMB1 is a patch file (IPS or BPS) plus
  original source, never a patched ROM and never Nintendo assets.

## SMB1 patch build, planned

1. Expand the mapper, likely MMC3, through a disassembly rebuild so
   lighting code has PRG space. The base ROM has no free space.
2. Hook lighting updates into the frame loop, reading the existing
   block buffers as the occluder grid.
3. Emit the patched ROM into `build/` for local testing only.
4. Generate an IPS or BPS patch by diffing against the base ROM
   recorded in [INVENTORY.md](INVENTORY.md).

## Testing

- Check any patched ROM boots and plays in an emulator first.
- Original NES hardware is the target, so test on hardware or a
  flash cart when a build is meant for release.
- Verify the base ROM hash before patching.
