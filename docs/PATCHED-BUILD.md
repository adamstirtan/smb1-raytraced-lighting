# Patched SMB1 build: swinging lamp underground

Status: integrated and verified in an emulator. Underground areas
(AreaType 2, for example 1-2) get a swinging lamp with tile-grid
occlusion shadows. Other area types play stock. Castle searchlights
and dusk overworld are not done yet.

## Build

Bring your own legally obtained SMB1 ROM (World, 32KB PRG, 8KB CHR,
NROM, SHA256 in docs/INVENTORY.md). Then:

    python3 tools/build_patched.py path/to/your-rom.nes

Outputs:

- `build/smb1-lighting-patched.nes`, local only, never committed.
- `patches/smb1-lighting.bps`, a BPS patch against the same base ROM.
  The build script verifies the patch by decoding it back and
  comparing against the patched ROM byte for byte.

Every patch site in the stock code is asserted against the original
bytes before it is changed, so building against the wrong ROM fails
loudly instead of producing a corrupt result.

## Hardware target

The patched ROM is MMC3 (mapper 4), 256KB PRG, 16KB CHR, with 8KB
PRG RAM at $6000-$7FFF. It needs an MMC3 board or flash cart with
PRG RAM, TKROM class. A plain TLROM board without PRG RAM will not
work, because the lighting code and its state live in PRG RAM.
The header battery bit is set so emulators map the PRG RAM; the RAM
contents do not need to survive power off.

## How it works

- The stock 32KB PRG is mapped at its stock addresses. An init stub
  in reclaimed stock bytes programs the MMC3 bank registers at reset,
  then a stage 2 stub in an added bank enables PRG RAM, copies the
  lighting code into it, and jumps back into the stock reset path.
- A per-frame hook wraps the stock OperMode execution. Lighting runs
  only in game mode, in underground areas, with the screen enabled.
  Pause already skips the hook in stock code.
- The lamp swings on a 256 frame period, plus or minus 48 pixels,
  drawn as four 8x8 sprites with original tile art.
- Light levels are computed on the metatile grid. A 20 column window
  follows the scroll position. Each cell casts a Bresenham ray back
  to the lamp cell and reads occluders from the game's own block
  buffers ($0500 and $05D0), so broken bricks, hit blocks, and newly
  parsed columns update shadows automatically.
- Brightness is Manhattan distance falloff in 4 steps, applied
  through the attribute table: each 2x2 metatile quadrant selects
  one of 4 background palettes that form a brightness ramp. Material
  colour variety underground is sacrificed for the ramp, and the
  stock palette rotation is neutralised underground.
- Attribute updates are queued into the game's VRAM buffer in the
  same record format the stock palette rotation uses, so they flush
  during vblank with the rest of the game's updates.
- Budget: 5 cells are recomputed per frame, one attribute row over
  8 frames, a full refresh over 56 frames. Shadows trail the lamp
  slightly, which reads as softness rather than flicker.

## Verification

Headless JSNES harness, `tools/playtest.js`, warps to 1-2 by setting
world and area in RAM before pressing Start:

- Title screen renders correctly, 1-1 plays with stock palettes and
  no lighting.
- 1-2 reaches underground mode, lamp swings left and right, bright
  pool moves across the ceiling, question blocks brighten as the
  lamp approaches, floor stays dim in shadow.
- Scripted scrolling run through 1-2 with enemies and pipes: columns
  enter lit, no palette pop at the right edge.
- Frame timing, counted as game frame counter increments per
  emulator frame: 600 of 600 idle underground, 1797 of 1800 while
  scrolling through a busy stretch, same as stock within noise.
- Occlusion shaft: removing the question block row from the block
  buffer, which is what a block break does to that buffer, brightens
  the floor below it on the next refresh.
- The patched ROM loads in the same JSNES core the browser playtest
  uses. In a headless browser the stock ROM also renders black, so
  that check is limited to the core; try the file picker in a real
  browser.

## Limitations

- Underground only. Castles and overworld are stock for now.
- Shading granularity is the attribute quadrant, 32x32 pixels, so
  light pools have visible rectangular bands. That is the NES
  palette hardware, not a bug.
- The lamp sprite uses OAM slots 30-33, which the stock game rarely
  uses. A misc object may occasionally lose its sprite to the lamp.
- Full shadow refresh takes 56 frames, so fast scrolling can briefly
  show stale shading on newly entered columns.
- Not yet tested on real hardware, in bonus underground areas, warp
  zones, or through a full level completion and area transition.
