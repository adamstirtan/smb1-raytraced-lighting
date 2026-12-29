# Lighting proof of concept

Status: standalone NES demo ROM built and verified in an emulator.
The SMB1 integration itself is not done yet. This demo proves the
lighting model on real NES constraints with original placeholder art,
so no Nintendo assets are involved.

## What the demo does

- 16x13 metatile underground chamber, matching the SMB1 metatile
  grid size on screen.
- A lamp hangs below the ceiling and swings on a sine path, period
  about 4.3 seconds.
- For each metatile, a fixed-point DDA ray walk steps from the cell
  centre toward the lamp cell. Any solid intermediate cell occludes
  the light. Coins do not block light.
- Distance falloff gives 4 brightness levels. Brightness is rendered
  by selecting one of 4 background palettes per metatile through the
  attribute table, whose 16x16 quadrants align exactly with
  metatiles.
- One grid row is recomputed per frame, so a full lighting refresh
  takes 13 frames. Attribute data is packed every frame and copied
  to the PPU in NMI, so new rows appear immediately and shadows
  sweep with a slight trailing lag.
- Press B to break or restore the cracked block in the chamber
  floor. When it is broken and the lamp swings overhead, light
  passes through the hole and lights the floor below.
- Left and Right move a small explorer sprite.

## Why a standalone demo first

The supplied SMB1 ROM is mapper 0 with 32KB PRG and no free PRG runs
of 32 bytes or more. There is nowhere to put lighting code without
either expanding the mapper, which needs a disassembly rebuild with
bank switching, or sacrificing an existing routine. See
[INVENTORY.md](INVENTORY.md) and
[smb-integration-notes.md](smb-integration-notes.md).

The demo isolates the risky part, the lighting algorithm and its
frame budget, in original code that can be shared freely. The SMB1
step then becomes an integration problem, not an algorithm problem.

## Frame budget notes

- Ray walk: at most 15 DDA steps per cell, early exit on occlusion.
- One row per frame is 16 cells, worst case about 240 steps, each
  step a few dozen cycles. That fits comfortably beside a game loop.
- Attribute packing for 56 attribute bytes runs every frame in the
  demo. In SMB1 it should be split or merged with the existing
  column attribute writes.
- NMI copies 64 attribute bytes plus sprite DMA. That fits vblank.

## Known limitations

- Palette ramp is stark: shadow reads blue, lit reads orange.
  Tuning the 4 palettes is the cheapest visual win.
- Lighting refresh trails the lamp by up to 13 frames.
- One static screen. Scrolling, the hard part in SMB1, is not
  exercised here.
- The lamp is a single 8x8 sprite. A bigger lamp with a glow would
  sell the effect better.
- No castle searchlights or dusk overworld yet. Those reuse the
  same ray walk with a cone test or a directional source.

## Verify it yourself

Build with `make` (needs cc65 and python3), then run
`build/smb-lighting-demo.nes` in any NES emulator. B breaks the
cracked block. Headless screenshots can be captured with
`tools/capture.py` using nes-py.
