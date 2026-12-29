# SMB1 Fake Ray-Traced Lighting Hack

A proof of concept hack that adds fake ray-traced style lighting to
Super Mario Bros. on the NES, using tile-grid occlusion.

Instead of trying to ray trace pixels on 1983 hardware, the idea is to
treat the level tile grid as an occluder map. Light sources cast
simple rays or cones across the grid, solid tiles block them, and the
result is applied per tile by remapping palette entries. The screen
still looks like an NES game, but light pools, falls off with distance,
and stops at walls.

## Project goals

- Tile-grid occlusion lighting: light blocked by solid tiles, with
  simple distance falloff, updated as the camera scrolls.
- Swinging lamp underground: a hanging lamp in underground areas that
  swings, so its cone of light sweeps across the tiles and casts
  moving shadows.
- Castle searchlights: rotating or sweeping searchlight cones in
  castle areas.
- Dusk overworld: a fixed low sun for overworld areas, giving long
  shadows and a warm evening palette.

## Status

Two builds exist:

1. A standalone NES lighting demo with original placeholder art:
   swinging lamp, tile-grid occlusion shadows, 4 palette brightness
   levels, and a breakable block that opens a light shaft. This is
   the build that runs in the browser playtest below.
2. A patched SMB1 build with the swinging lamp lighting integrated
   into the real game, active in underground areas such as 1-2.
   The game is converted from NROM to MMC3 with PRG RAM, the
   lighting code runs from PRG RAM, occluders come from the game's
   own block buffers, and shading is applied through the attribute
   table with a 4 step brightness palette ramp. Verified in an
   emulator: title and 1-1 play normally, 1-2 lights and scrolls
   with shadows, and frame timing matches stock while scrolling.

See [docs/POC.md](docs/POC.md) for what the demo proves and its
limitations, and [docs/PATCHED-BUILD.md](docs/PATCHED-BUILD.md) for
the patched build architecture, verification, and limitations.

## Building the patched ROM

Bring your own legally obtained SMB1 ROM (World, 32KB PRG, 8KB CHR,
NROM). Then:

    python3 tools/build_patched.py path/to/your-rom.nes

This writes `build/smb1-lighting-patched.nes` locally and regenerates
`patches/smb1-lighting.bps`. The BPS patch in `patches/` can also be
applied to the same base ROM with any BPS patcher. The patched ROM
needs an MMC3 board or flash cart with PRG RAM at $6000-$7FFF
(TKROM class). A plain TLROM board without PRG RAM will not work.

## Playtest in your browser

https://adamstirtan.github.io/smb1-raytraced-lighting/

The demo runs in the page, no emulator install needed. Arrow keys
move the explorer, Z is the B button and breaks or restores the
cracked block so light falls through the hole, X is A, Enter is
Start, Space pauses. You can also open your own ROM file, for
example a patched build of your own legally obtained copy: it is
read and emulated locally in your browser and never uploaded.
See [web/README.md](web/README.md) for details.

See [docs/INVENTORY.md](docs/INVENTORY.md) for the base ROM inventory
used for patch targeting, and [docs/BUILDING.md](docs/BUILDING.md) for
build notes.

## ROM not included

This repository contains no Nintendo ROM, no Nintendo assets, no CHR
dumps, and no screenshots. No Nintendo game data is distributed here.
The single exception is `web/demo.nes`, the browser playtest demo,
which is original code and original placeholder art written for this
project.

To use any patch from this project you must bring your own legally
obtained ROM of Super Mario Bros. The patch is applied to your copy,
on your machine.

## Patch instructions

Placeholder, to be filled in when a release exists:

1. Obtain your own legally obtained ROM. See
   [docs/INVENTORY.md](docs/INVENTORY.md) for the hash this project
   targets.
2. Apply the IPS or BPS patch file from the release to your ROM with
   a patching tool of your choice.
3. Run the patched ROM in an emulator or on hardware.

No patch file is published yet.

## Hardware target

Original NES hardware is the target. The base game is mapper 0 (NROM),
which has no room to spare for new code, so a move to MMC3 is
acceptable if the lighting code needs the extra PRG space and banking.
Any such move will be noted in the release instructions, since it
affects which flash carts and boards can run the patched ROM.

## License

The original code and documentation in this repository are licensed
under the MIT License. See [LICENSE](LICENSE).

That license covers only the original work here. It does not cover
Super Mario Bros., its code, graphics, music, or any other Nintendo
property, none of which is included in this repository.

## Disclaimer

This is an unofficial fan project. It is not affiliated with,
endorsed by, or sponsored by Nintendo. Super Mario Bros. and Mario
are trademarks of Nintendo.
