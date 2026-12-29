# Patched SMB1 build: fixed ceiling lamps underground

Status: integrated and verified in an emulator. Underground areas
(AreaType 2) get fixed lamps attached under the top brick row,
integrated into the level at world coordinates. 1-2 has a
hand-placed table. Other underground areas use a generic spacing
table. Castles run the same engine when their light table is
non-empty, which the web editor can now set; with the default
empty castle tables they stay completely stock. Castle
searchlights and dusk overworld are the next phase, not done yet.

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

## Light placement

Lights are data in `src/lighting.s`, editable without touching the
engine, and the web editor injects edited tables into the same
slots at build time (see "Web editor build" below). There are 17
fixed-size table slots of 16 lights each: each world's x-2
underground table, each world's x-4 castle table, and a generic
table for underground bonus areas. Entry format: `worldCol, row,
radius, intensity<<4 | type`, where worldCol is the metatile
column from the area start, row 1 is just under the top brick row,
radius is the glow reach, type 0 is a fixed lamp, and intensity
1..3 shifts the falloff (2 is the original; 1 dims, 3 brightens).
Other types are reserved for castle searchlights and the dusk sun.
The fixture hangs from the block above the lamp row, so a lamp
placed lower in a castle (1-4's ceiling mass is rows 0..2, so row
3 is the natural lamp row there) still gets its fixture, and a
row 0 lamp lights without one.

1-2 hand-placed lamps, world columns:

| Column | Where |
| --- | --- |
| 8 | Entrance, over the question blocks |
| 34 | After the first pipes and block tower |
| 60 | Brick block stretch |
| 86 | Mid-level platforms |
| 112 | Before the pipe section |
| 130 | Last ceiling before the lift shaft |
| 166 | Warp zone, radius 11 |

Spacing is about 26 metatiles (1.6 screens), so dim stretches sit
between pools and the next lamp's glow is visible ahead before its
fixture scrolls in. The lift shaft has no ceiling, so there is no
lamp there; the warp zone gets its own.

Other underground areas use generic spacing at columns 8, 34, 60,
86, 112, 138, 164, 190. In a one-screen bonus room only the first
lamp is in range, which is the right amount.

Castle tables default empty, and an empty castle table means the
engine never runs there: stock palette, stock attributes, no
fixtures. Adding lights to a castle table turns the same engine
on in that castle. The brightness ramp palette is queued
dynamically rather than written into the stock castle palette
stripe, precisely so unlit castles keep their grey and red. The
ramp's brightest level matches what the stock colour rotation
writes into background palette 3 in castles, so rotation and the
engine's periodic palette reassert agree instead of fighting.
Material colour variety is sacrificed for the ramp in a lit
castle exactly as underground, and lava is not emissive: it
shades like any other tile. An empty underground table, by
contrast, still runs the engine at ambient level, because the
underground stripe already carries the ramp.

## Web editor build

`web/patcher.js` is a JavaScript port of `tools/build_patched.py`
that also injects an edited light layout. Load
`web/engine-blob.js` first (the assembled original engine,
regenerated from the 6502 sources by `make engine-blob`), then:

    buildPatchedRom(baseBytes, lightLayout) -> Uint8Array

`lightLayout` is `{version: 1, levels: {"1-2": [{col, row,
radius, type, intensity}, ...], "1-4": [...]}}`. Keys are
`<world>-2` and `<world>-4` for worlds 1..8 plus
`generic-underground`; anything else throws, as do non-zero types
and more than 16 lights in a level, so nothing is ever stored
inactive. Levels absent from the layout keep their embedded
defaults. With no layout, an empty layout, or `defaultLayout()`,
the output is byte-for-byte identical to the Python build;
`tools/test_patcher.js` checks that plus edited-layout and castle
warps in JSNES, given a locally supplied original ROM.

Fixtures are original 16x16 sprite art hanging from the ceiling,
drawn world-locked so they scroll with the level. Up to two
fixtures can be on screen at once. A fixture is hidden where the
ceiling tile is absent, so lamps never float in a shaft. The
fixture is a sprite, never an occluder, so it cannot shadow its
own light.

## How it works

- The stock 32KB PRG is mapped at its stock addresses. An init stub
  in reclaimed stock bytes programs the MMC3 bank registers at reset,
  then a stage 2 stub in an added bank enables PRG RAM, copies the
  lighting code into it, and jumps back into the stock reset path.
- A per-frame hook wraps the stock OperMode execution. Lighting runs
  only in game mode, in underground areas and in castles whose
  light table is non-empty, with the screen enabled.
  Pause already skips the hook in stock code.
- Each frame, lamps near the camera window are selected from the
  area table. Light levels are computed on the metatile grid over a
  20 column window that follows the scroll. Each cell takes the
  best lamp whose Bresenham ray to the cell is unoccluded, reading
  occluders from the game's own block buffers ($0500 and $05D0), so
  broken bricks, hit blocks, and newly parsed columns update
  shadows automatically. Breaking a block under a lamp opens a
  light shaft through the hole.
- Falloff is `d = |dx| + |dy|/2` from the lamp cell: level 3 within
  radius-7, level 2 within radius-4, level 1 within radius, and
  level 0 ambient beyond. Ambient is a dim blue palette, readable
  everywhere, never near-black. The mood comes from contrast with
  the warm bright pool, not from hiding the level.
- Brightness renders through the attribute table: each metatile
  quadrant selects one of 4 background palettes forming a ramp
  from ambient blue to warm lamp yellow. Material colour variety
  underground is sacrificed for the ramp, and the stock palette
  rotation is neutralised underground.
- Attribute updates are queued into the game's VRAM buffer in the
  same record format the stock palette rotation uses, so they flush
  during vblank with the rest of the game's updates.
- Budget: 4 cells recomputed per frame, one attribute row over
  10 frames, a full refresh over 70 frames. Sprite sampling is
  offset from attribute queue frames. Idle timing matches stock
  exactly in the harness, scrolling within a frame or two.

## Sprite lighting

Mario and enemies are lit by scaling sprite palette colours, not
by overriding per-sprite palette assignment, so colour identity
survives. Hue is preserved; only NES brightness nibbles drop.

- Palette 0 (player) follows the light sampled at Mario, with
  occlusion, so standing in a shadow dims him. Mario, Luigi, and
  Fire forms each have their own scaled table.
- Palettes 2 and 3 (enemies) follow the best light sampled at
  active enemies, distance only. Enemies sharing a palette share a
  zone level, which is the honest limit of 4 sprite palettes.
- Palette 1 is left stock, so lamp fixtures and glowing items
  stay bright in the dark.
- Displayed levels move one step every few frames toward the
  sampled target, so transitions fade instead of flickering.
- Palette records are queued into VRAM_Buffer1 after stock logic,
  so they win over the stock per-frame player palette write in the
  same vblank. They reassert periodically and on area entry.
  Leaving underground, the stock area palette load restores sprite
  colours; title and 1-1 are unaffected.

## Verification

Headless JSNES harness, `tools/playtest.js`, warps to 1-2 and
asserts, with screenshots:

- Entrance lamp at world column 8 active, Mario dim (level 1),
  enemies in the pool brighter.
- Idle timing 600 of 600 frames advancing, matching stock.
- Removing the question blocks from the block buffer, the same
  change a real block break makes, brightens the floor below.
- A bot runs right through the dim stretch (Mario level 0, still
  readable) to the second lamp at column 34, Mario brightening to
  level 2 on approach. Scroll timing matches stock within a frame.
- The patched ROM loads in the browser playtest, which autoloads
  it from IndexedDB and warps to 1-2.
- Power-up regression in fresh instances: mushroom emerges from
  the first 1-2 question block and is collected, fire flower
  emerges for big Mario and is collected, coin block tallies.
  This guards a real freeze: sprite sampling kept its enemy slot
  counter in a scratch variable that the distance calculation
  overwrote, and the mushroom in slot 5 at distance 4 from the
  entrance lamp looped forever. The slot counter and distance now
  have dedicated state bytes.
- `tools/test_patcher.js` builds with the web patcher and asserts
  the default output matches the Python build byte for byte, an
  edited 1-2 entrance lamp (col 8 to 12) is the active lamp in
  JSNES, a lit 1-4 runs the engine with the castle ramp palette
  stable across colour-rotation cycles, and the default 1-4
  stays inactive with its stock palette.

## Limitations

- Underground and editor-lit castles only. Overworld is stock for
  now, and castles are stock until lights are placed there. The
  light table type field and active-lamp selection are ready for
  castle searchlights: a searchlight is a lamp whose position or
  cone direction moves, sampled by the same occlusion code.
- Shading granularity is the attribute quadrant, 32x32 pixels, so
  light pools have visible rectangular bands. That is the NES
  palette hardware, not a bug.
- Fixtures use OAM slots 24-31. A misc object may occasionally
  lose its sprite to a fixture in sprite-dense moments.
- Full shadow refresh takes 70 frames, so fast scrolling can
  briefly show stale shading on newly entered columns.
- Enemy sprite lighting is zone-based per palette, not per enemy.
  An enemy in shadow while another stands in a pool will share the
  brighter level.
- Not yet tested on real hardware, through a full level completion
  and area transition, or in the warp zone pipes.
