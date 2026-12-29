# SMB1 integration notes for tile lighting

Research notes only. No ROM data and no disassembly code are reproduced here.
Addresses and routine names are the commonly used doppelganger SMBDIS names.
Parent inventory assumed: 40976 bytes, NES 2.0 header, 32 KB PRG, 8 KB CHR,
mapper 0 NROM, vertical mirroring, NMI $8082, RESET $8000, IRQ $FFF0, and no
free PRG run of 32 bytes or more. That last point drives the mapper plan.

## 1. RAM map that matters

| Address | Name | Use for lighting |
|---|---|---|
| $0009 | FrameCounter | Animation phase, lamp swing timing. |
| $006D / $0086 | Player_PageLoc / Player_X_Position | Mario world X is page * 256 + X. |
| $00B5 / $03B8 | Player_Y_HighPos / screen relative Y | Mario screen Y. |
| $03AD | Player_X_ScreenPos | Mario screen X, useful if lamp follows Mario. |
| $0200-$02FF | Sprite_Data | OAM shadow, DMA source. Lamp sprite goes here via normal sprite code or a reserved slot. |
| $0300 / $0301-$033F | VRAM_Buffer1_Offset / VRAM_Buffer1 | General stripe buffer, about 63 usable bytes. No overflow check. |
| $0340 / $0341-$0362 approx. | VRAM_Buffer2_Offset / VRAM_Buffer2 | Level column and attribute stripe buffer, about 34 bytes before other variables. |
| $03F9-$03FF | AttributeBuffer | 7 attribute bytes accumulated for the incoming column pair. Prime hook target. |
| $0500-$05CF | Block_Buffer_1 | Even page metatiles, 208 bytes. |
| $05D0-$069F | Block_Buffer_2 | Odd page metatiles, 208 bytes. |
| $06A0 | BlockBufferColumnPos | Column position used by parser and block lookup. |
| $06A1-$06AD | MetatileBuffer | One decoded column, 13 metatiles, before it is copied to a block buffer and rendered. |
| $06D4 | ColorRotateOffset | Question block and coin palette cycling state. |
| $071A / $071C | ScreenLeft_PageLoc / ScreenLeft_X_Pos | Left edge world X is page * 256 + X. This is the camera origin for a lightmap. |
| $071B / $071D | ScreenRight_PageLoc / ScreenRight_X_Pos | Right edge, normally left edge plus 256 pixels with page carry. |
| $071E | ColumnSets | Number of column sets the area parser still has to produce. |
| $071F | AreaParserTaskNum | Parser task countdown, 8 tasks per column pair. |
| $0720 / $0721 | CurrentNTAddr_High / Low | Nametable address the parser is rendering into. |
| $0722 | Sprite0HitDetectFlag | Enables the status bar split wait in NMI. |
| $0725 / $0726 | CurrentPageLoc / CurrentColumnPos | Parser page and column, column wraps at 16 per page. |
| $0723 | ScrollLockFlag | Scrolling stopped, for example at a flagpole or in a locked room. |
| $073D | HorizontalScroll in tile units, 0 to 31 | Parser trigger related scroll value. |
| $073F / $0740 | HorizontalScroll / VerticalScroll | Fine scroll written to PPU, vertical is normally 0. |
| $0741-$0744 | ForegroundScenery, BackgroundScenery, CloudTypeOverride, BackgroundColorCtrl | Palette variants can override the plain area palette. Check these before assuming underground colors. |
| $074E | AreaType | 0 water, 1 ground, 2 underground, 3 castle. Gate the POC on value 2. |
| $075C | LevelNumber | Onscreen player level or area number state. Verify semantics in the emulator before gating on a specific level. |
| $075F | WorldNumber | 0 based world. |
| $0760 | AreaNumber | 0 based area offset used in level loading. |
| $0770 / $0772 | OperMode / OperMode_Task | 1 is gameplay mode. Do not run lighting on title, victory, or game over unless intended. |
| $0773 | VRAM_Buffer_AddrCtrl | Selects which stripe list NMI flushes. 0 selects Buffer1, 6 selects Buffer2, other values select ROM resident lists such as palettes and text. |
| $0774 | DisableScreenFlag | Nonzero while screen is blanked for loading. Safe time for a full attribute repaint. |
| $0776 | GamePauseStatus | Skip lamp motion and queueing while paused. |
| $0778 / $0779 | Mirror_PPU_CTRL_REG1 / REG2 | Shadows of $2000 and $2001. Any emphasis or increment change must respect these. |

There is no large obviously free RAM block in the stock map. Small gaps exist
in page $03 and $06, but several are used by Bowser, vines, platforms, block
objects, and enemy code. A lightmap, an occlusion grid, and a shadow attribute
table want roughly 208 + 208 + 128 bytes if kept naively, less if packed.
That is a strong argument for MMC3 PRG RAM at $6000-$7FFF, declared in the
header and present on the target board or flashcart, rather than stealing
stock RAM.

## 2. Block buffers and metatiles

Each block buffer is one screen page: 16 metatile columns by 13 metatile rows,
208 bytes. Together they hold 32 columns, two screens, as a ring. Mario cannot
scroll back, so columns behind the left edge are overwritten by new columns
ahead. Any lighting state keyed to world columns must be invalidated or
recomputed as the ring wraps.

Layout is row major within a page:

```text
buffer = even page ? $0500 : $05D0
offset = row * 16 + (column mod 16)      row 0..12, column within page 0..15
```

Rows are playfield rows. The status bar occupies the top 4 tile rows, then
13 metatile rows fill tile rows 4 to 29. A world metatile column is
world pixel X divided by 16. Its page parity selects the buffer and its low
4 bits select the column inside the buffer. Collision code uses the same
buffers, so a struck brick, a revealed block, or a removed coin is reflected
here after the block object code updates it. Lighting should read the block
buffers, not the original level stream, so occlusion tracks gameplay changes.

A metatile byte is split as follows:

```text
bits 7-6   background palette number, also selects one of four graphics tables
bits 5-0   metatile index within that palette group
```

This is the central constraint. The top two bits are not a free brightness
field. Changing them changes which 4 tile graphics are fetched and can change
collision class interpretation. Do not rewrite metatile values to shade them.
Instead keep the metatile byte intact and rewrite the attribute table quadrant
so the same tiles are drawn with a different one of the four background
palettes. Attribute granularity is exactly 16 by 16 pixels, one metatile, so
per metatile palette assignment is possible. See section 5.

Useful metatile values for an occlusion whitelist:

| Values | Meaning | Occlusion advice |
|---|---|---|
| $00, $23, $26, $44, $67 | Blank variants, including hit block and vine blanks | Transparent. |
| $01 | Black metatile | Opaque visually. Common as underground fill above the play area. Decide by look. |
| $02-$0F, $16-$1B | Bush, mountain, tree, mushroom scenery | Mostly transparent. Ledges are standable but thin. Treat as transparent for a first POC. |
| $10-$15 | Pipe ends and shafts | Opaque. |
| $1C-$21 | Sideways pipe parts | Opaque. |
| $22, $24, $25 | Seaplant, flagpole ball and shaft | Transparent. |
| $40-$43 | Ropes and pulleys | Transparent. |
| $45-$4B | Castle top, windows, castle brick wall, entrance | Brick wall $47 opaque. Windows and tops are judgment calls. |
| $4C-$50 | Ledge stump, fence, tree trunk, mushroom stump | Mostly transparent or partial. |
| $51-$54 | Breakable brick, brick with line, cracked rock terrain | Opaque. $54 is the usual ground terrain. |
| $55-$5E | Brick variants containing items | Opaque. |
| $5F, $60 | Hidden blocks | Solid but invisible. Transparent is more honest visually. |
| $61, $62 | Solid block, white wall block | Opaque. |
| $63-$66 | Bridge, cannon barrel, top, bottom | Cannon opaque, bridge partial. |
| $68, $6A | Half bricks | Partial. Pick one rule and keep it consistent. |
| $69, $6B, $6C | Water level rock, water pipe parts | Opaque. |
| $80-$85 | Cloud parts | Transparent, or partial in cloud areas. |
| $86, $87 | Water or lava top and body | Not a wall. Treat as transparent for rays, maybe emissive for lava later. |
| $88, $89 | Cloud terrain, Bowser bridge | Partial to opaque. |
| $C0, $C1, $C4 | Question blocks and empty block | Opaque. |
| $C2, $C3 | Coin, underwater coin | Transparent. |
| $C5 | Axe | Transparent. |

A whitelist is safer than a numeric threshold because palette groups mix
scenery, solid, and interactive tiles. Underground POC whitelist can start
small: $01 if desired, $10-$15, $45-$4B selectively, $51-$54, $55-$5E,
$61, $62, $64-$66, $C0, $C1, $C4.

## 3. Column rendering and scrolling timing

Level geometry is decoded one metatile column at a time into MetatileBuffer,
copied into a block buffer, then rendered into the nametable that is about to
scroll in. Vertical mirroring gives two side by side nametables, $2000 and
$2400, with attribute tables at $23C0 and $27C0.

The parser runs an 8 task cycle for a pair of metatile columns, in effect:

1. AreaParserCore: decode one column into MetatileBuffer and the block buffer.
2. RenderAreaGraphics: render the left 8 pixel half of that column.
3. RenderAreaGraphics: render the right 8 pixel half.
4. IncrementColumnPos.
5. AreaParserCore for the next column.
6. RenderAreaGraphics, left half.
7. RenderAreaGraphics, right half.
8. IncrementColumnPos, then RenderAttributeTables.

Exact task numbering counts down in the stock code, but the grouping is what
matters. Two columns are needed before attributes flush because one attribute
byte covers two metatile columns horizontally. During initial area load the
cycle repeats with rendering off or the screen disabled. During scrolling the
work is spread across frames as the scroll position crosses tile boundaries,
so a new half column stripe is prepared in VRAM_Buffer2 and flushed by a later
NMI. Only one of Buffer1 and Buffer2 is flushed per frame, selected by
VRAM_Buffer_AddrCtrl. Verify the exact frame cadence in an emulator trace
before budgeting, because ColumnSets, scroll speed, and backloading change it.

RenderAreaGraphics, stock PRG roughly $88AE-$8969, builds one vertical stripe
per half column: 26 tiles, 13 metatiles times 2 tile rows, written with PPU
address increment 32. The stripe length byte for that is $9A, meaning vertical
increment plus 26 bytes. While doing so it accumulates attribute bits from
each metatile top two bits into AttributeBuffer, 7 bytes for attribute rows
1 to 7. Attribute row 0 is the status bar. Playfield metatile rows 0 and 1
share attribute row 1 as top and bottom quadrants, rows 2 and 3 share row 2,
and so on. Metatile row 12 lands in the top quadrant of attribute row 7.

RenderAttributeTables, stock PRG roughly $896A-$89C2, then queues those
7 attribute bytes for the correct nametable, $23C0 or $27C0 base plus the
attribute column. Attribute bytes in a column are strided by 8 in PPU memory,
so this is not one contiguous vertical stripe in the same way tile columns are.
It is queued in a frame where Buffer2 is not carrying a tile column.

Lighting implications:

- Hook the attribute accumulation or the AttributeBuffer just before
  RenderAttributeTables flushes it. Incoming columns then enter already lit
  or shadowed, with no one frame pop at the right edge.
- That hook only covers newly parsed columns. A swinging lamp changes
  attributes for columns already on screen, which needs a separate update
  path that queues attribute row runs into Buffer1 or a custom NMI writer.
- When a block is struck, stock code queues a small Buffer1 stripe to redraw
  that metatile and updates the block buffer. Occlusion should be recomputed
  after that, and the affected attribute quadrant may need a rewrite even if
  the lamp did not move.

## 4. VRAM stripe format

Both buffers and the ROM resident palette and text lists use the Nintendo
stripe, or display list, format. A list is a sequence of records terminated
by a zero high address byte:

```text
record:  ppu_addr_high, ppu_addr_low, length_and_flags, payload...
flags:   bit 7 set means PPU increment 32, vertical. Clear means increment 1.
         bit 6 set means repeat one payload byte. Clear means literal bytes.
         bits 5-0 are the count. In SMB the count is masked to 6 bits and
         a count of 0 behaves as a long transfer, so never emit 0 by accident.
```

UpdateScreen in NMI walks the selected list, sets $2006 twice per record,
writes payload bytes to $2007, then restores scroll related PPU state. After
the flush, NMI clears the used buffer offset and resets VRAM_Buffer_AddrCtrl
to Buffer1. Game logic later in the same NMI refills buffers for the next
frame. Two consequences:

- Anything queued during game logic is displayed next frame, not this frame.
  Lamp motion, lightmap computation, and attribute queueing are inherently
  one frame ahead of the picture. That is fine at 60 Hz.
- Buffer space is the hard limit before cycle count is. Buffer1 holds about
  63 bytes of records including terminator. Buffer2 holds about 34. Stock
  code does not bounds check Buffer1, and overflow corrupts Buffer2 offset
  and beyond. Lighting code must count bytes and split work across frames.

Cost examples, record bytes in buffer including 3 byte header, terminator
extra:

| Update | Buffer bytes | Notes |
|---|---:|---|
| One attribute byte | 4 | Very wasteful. Avoid per cell records. |
| Attribute row run, 8 bytes in one nametable | 11 | Good unit. One row across both nametables is two records, 22 bytes. |
| Full attribute repaint, 7 rows, both nametables | 154 | Does not fit either buffer. Needs screen off, several frames, or a custom direct NMI writer. |
| Background palette, 16 bytes at $3F00 | 19 | Fits Buffer1 if nothing else competes that frame. |
| Full palette, 32 bytes at $3F00 | 35 | Fits Buffer1 alone. Stock area palette lists are this size plus header and terminator. |
| Palette 3 only, 4 bytes at $3F0C | 7 | This is what ColorRotation queues every 8 frames. |

Changed cell updates should be grouped into horizontal attribute row runs.
A swinging lamp will typically change a band of cells. Sending only rows with
changes, and only the changed span in each row, is the difference between
fitting Buffer1 and not.

## 5. Palettes and attribute granularity

PPU palette RAM is $3F00-$3F1F: four background palettes then four sprite
palettes, 4 entries each. Entry 0 of each palette is transparent, and $3F00
is the shared backdrop color. So each background palette gives 3 usable colors
plus backdrop. A palette byte is a 6 bit NES color: low nibble is hue, high
two bits are brightness level. Subtracting $10 darkens one step while keeping
hue, with care at the bottom where values collapse toward black $0F and the
dark grays. Brightness steps are coarse and hue shifts are visible on real
hardware, so palette ramps need eyeballing on a CRT or a good emulator palette,
not just arithmetic.

Attribute table facts:

- 64 bytes per nametable at $23C0 or $27C0, arranged 8 by 8.
- One byte covers 32 by 32 pixels, four quadrants of 16 by 16.
- Quadrant bit fields: bits 1-0 top left, 3-2 top right, 5-4 bottom left,
  7-6 bottom right. Each field selects background palette 0 to 3.
- 16 by 16 is exactly one SMB metatile, so palette choice is per metatile.
  It is never per 8 by 8 tile and never per pixel with stock rendering.

The hard limit is palette count, not granularity. Stock underground already
uses all four background palettes for different material families, roughly
scenery, brick and terrain, pipe, and question block or coin. There are not
four spare brightness levels. Options, in POC order:

1. Underground only, sacrifice material color variety. Redefine the four
   background palettes as four brightness levels of one or two hue families,
   for example dark, dim, lit, and bright versions of the brick and terrain
   colors. Attribute quadrants then encode light level directly. Pipes and
   question blocks lose their distinct colors unless their tile patterns still
   read well in the ramp. This is the fastest path to a convincing swinging
   lamp POC.
2. Two materials by two brightness levels. Palettes 0 and 1 are dark and lit
   brick, palettes 2 and 3 are dark and lit pipe or accent. Occlusion still
   works, brightness resolution is only binary plus backdrop tricks.
3. Keep stock palettes and shade by swapping tile graphics. With MMC3 CHR
   banking, alternate CHR banks can hold darker pattern variants, but a CHR
   bank swap is global for every tile using that bank. It cannot shade one
   metatile and not its neighbor unless the neighbor uses a different tile
   index, which means rewriting nametable tiles per cell. That is 4 tile
   writes per metatile, far more expensive than one attribute quadrant, and
   CHR space for shaded variants of every underground tile is large.
4. Global and banded effects as seasoning only. PPUMASK emphasis bits in
   $2001 darken the whole picture, grayscale bit desaturates it, and an MMC3
   scanline IRQ can swap palette entries between horizontal bands. None of
   these do horizontal occlusion. They can add a vignette or a vertical falloff
   under the per metatile effect.
5. Sprite palettes are separate. Mario, enemies, and the lamp sprite do not
   darken when background palettes change. For the POC either accept a bright
   Mario, or also rewrite sprite palette entries based on light level at
   Mario position. That is a small 4 to 16 byte palette record, but it affects
   every sprite sharing that palette, including enemies near Mario.

Palette loading in stock code goes through ScreenRoutines. GetAreaPalette,
around $85BF, selects a ROM stripe list by AreaType. Underground palette data
is around $8CEC-$8D0F, ground $8CC8, water $8CA4, castle $8D10. GetBackgroundColor
and related handlers around $85CB-$8651 apply BackgroundColorCtrl, area style,
and player colors. ColorRotation, around $89E1, runs every 8th frame and
queues a 4 byte rewrite of background palette 3 at $3F0C to cycle question
block and coin colors. If palette 3 becomes a brightness level, ColorRotation
must be suppressed or replaced in underground areas, or it will fight the
lighting palette every 8 frames.

## 6. NMI flow and cycle budget

SMB is an NMI only game. Reset initializes hardware, then spins in a tight
loop. The whole game runs inside the NMI handler at $8082, roughly $8082-$8181
for the handler proper. NMI generation is disabled at handler entry and
re-enabled near the end, so an overlong frame drops the next NMI rather than
re-entering. Game logic overrunning a frame therefore shows as slowdown, not
corruption, but PPU writes must still finish inside vertical blank.

NTSC numbers: frame is about 29780 CPU cycles. Vertical blank after NMI is
20 scanlines, about 2273 CPU cycles, roughly 2250 usable after entry and exit
overhead. One scanline is about 113.7 cycles. OAM DMA from $0200 costs 513 or
514 cycles by itself, leaving about 1760 cycles before any stripe is flushed.

Handler order, simplified:

1. Disable further NMIs, blank display if DisableScreenFlag is set.
2. OAM DMA, sprite shadow $0200 to PPU.
3. UpdateScreen: flush the one selected stripe list, Buffer1, Buffer2, or a
   ROM palette or text list. Reset buffer offsets and AddrCtrl.
4. Sound engine tick.
5. Read joypads, pause handling, timers, RNG, top score.
6. Sprite shuffler, if not paused.
7. Set scroll to zero for the status bar. If Sprite0HitDetectFlag is set,
   wait for sprite 0 hit to clear, wait for the hit, short delay into
   horizontal blank, then write the level scroll and nametable select.
8. Dispatch OperMode and OperMode_Task. Game logic, scrolling, area parser
   tasks, enemy and player code, and buffer refills all run here, during
   visible rendering, after the status bar split.
9. Re-enable NMI and return.

So there are two different budgets:

- Vertical blank budget, about 2273 cycles: DMA plus stripe flush plus sound
  and pad reading start here. Stock column stripe is 29 payload and header
  bytes in the buffer, attribute flush is 7 small records, palette list is
  about 35 bytes. A stripe writer loop costs on the order of 8 to 12 cycles
  per payload byte plus per record address setup. Measure in an emulator, do
  not trust estimates. Lighting should add precomputed records only. No ray
  casting, no lightmap math, and no attribute packing in vertical blank.
- Frame logic budget, roughly 25000 plus cycles after the sprite 0 wait until
  the next NMI, minus stock game logic. This is where occlusion rays and
  light levels are computed, one frame ahead. A 16 by 13 visible grid is
  208 cells. Even a naive per cell ray toward the lamp, stepping metatile by
  metatile through the block buffers, is feasible in 6502 if written tightly
  and if only changed cells are queued. Precompute direction steps or use a
  coarse angular sweep from the lamp and mark lit cells until a blocker.
  Sweep from the lamp is usually cheaper than casting from every cell.

Watch the sprite 0 wait. Logic does not start until after the status bar
split, around scanline 30. Code hooked before that wait steals vertical blank
or delays the split and can tear the status bar. Code hooked after the split,
in game logic, is safe from that.

## 7. Where the lighting hook could go

Recommended hook set, smallest first:

1. Mapper and reset hook. New reset entry in the fixed bank initializes the
   mapper, CHR banks, mirroring, IRQ disable, and PRG RAM, then jumps to the
   stock reset at $8000 or to a relocated copy. See section 8.
2. Per frame compute hook. Call lighting update from game logic, after
   scrolling and area parsing for the frame, before buffers are finalized.
   Gate on OperMode gameplay, AreaType 2, not paused, screen not disabled.
   Compute lamp position, cast occlusion from block buffers, diff against a
   shadow attribute table in PRG RAM, and queue changed attribute row runs
   into Buffer1 if space allows. If Buffer1 already has stock records that
   frame, for example a struck block or ColorRotation, either append within
   the counted limit, defer part of the update one frame, or use a custom
   NMI writer. Never overflow.
3. Incoming column hook. Patch RenderAreaGraphics or RenderAttributeTables
   with a trampoline to expansion code that rewrites AttributeBuffer quadrants
   for the two incoming columns using the current lightmap extended to the
   parser column. The parser column is ahead of ScreenRight, so the lightmap
   must cover at least 18 to 20 columns, not just the visible 16, or incoming
   columns will pop when they enter the computed area. Simpler: compute light
   for the full 32 column ring each frame, cost permitting, and let both the
   column hook and the on screen diff read from it.
4. Palette hook. Patch GetAreaPalette selection or the ScreenRoutines task
   that loads palettes so underground loads the lighting ramp instead of the
   stock underground palette. Suppress ColorRotation in underground. Reset
   lamp and shadow state on area load, and do a full attribute repaint while
   DisableScreenFlag is set or spread over the first frames of the area.
5. Block change hook, optional for POC. After a block is struck or a coin is
   taken, occlusion changes. Recomputing the full grid every frame covers
   this automatically. Only add a specific hook if computation is made
   incremental later.
6. Scroll hook, optional. ScreenLeft_PageLoc and ScreenLeft_X_Pos are enough
   to place the lightmap each frame. No patch to the scroll routine is needed
   if the compute hook runs after scrolling. Confirm hook order in a trace.

Trampoline space is the problem. With no free PRG run of 32 bytes or more in
the stock image, each patch site needs a 3 byte jump to expansion code, and
the displaced stock instructions must be replayed in the expansion bank. The
jump itself must live at the patch site, which is fine, but any code that runs
while an expansion bank is swapped in must not call stock code in the swapped
out window. That constraint shapes the mapper layout below. Public notes
mention small residual and unused routines in stock SMB that hackers have
reclaimed for mapper init stubs. Verify any such bytes against this exact
ROM before relying on them. Do not assume they are free in this revision.

## 8. Mapper expansion options

### MMC3, mapper 4, recommended

MMC3 gives 8 KB PRG windows: $8000-$9FFF and $A000-$BFFF switchable,
$C000-$DFFF fixed to second last bank in PRG mode 0, $E000-$FFFF fixed to last
bank. Registers: $8000 bank select, $8001 bank data, $A000 mirroring,
$A001 PRG RAM protect, $C000 and $C001 IRQ latch and reload, $E000 IRQ disable
and acknowledge, $E001 IRQ enable. CHR is two 2 KB plus four 1 KB windows, or
inverted. Optional 8 KB PRG RAM at $6000-$7FFF. Scanline IRQ from PPU A12.

Stock SMB spans all of $8000-$FFFF with absolute jumps everywhere, and its
reset vector points at $8000, which is not in the MMC3 fixed window. Power on
bank state is unspecified, so reset, NMI, and IRQ vectors and the mapper init
must be in the last 8 KB bank at $E000-$FFFF.

Clean layout that avoids relocating stock code:

- Build 64 KB or 128 KB PRG. Place a copy of the stock 32 KB so that its
  four 8 KB quarters can be mapped at $8000, $A000, $C000, $E000 exactly as
  stock addresses expect. In PRG mode 0 that means R6 selects the $8000
  quarter, R7 selects the $A000 quarter, and the last two banks are the
  $C000 and $E000 quarters.
- Add expansion banks that replace only the $8000 window, or only the $A000
  window, while $C000-$FFFF stay fixed and identical. A trampoline stub in
  the fixed region swaps in the lighting bank, calls it, swaps the stock
  quarter back, and returns. Lighting code must not call stock routines in
  the swapped window while it is swapped out. It can call fixed region
  routines, read RAM, and read the other switchable window if that window
  still holds stock data.
- Duplicate the stock image with different quarters replaced if lighting code
  needs to see more stock data at once. PRG space is cheap, relocation bugs
  are not. This duplication approach is also how some multicart and hack
  conversions keep an unmodified game runnable under a mapper.
- Reset vector points into fixed bank init. Init disables IRQ with a write
  to $E000, sets vertical mirroring at $A000, sets PRG mode and CHR inversion
  bits in every $8000 write, maps stock quarters, maps the original 8 KB CHR
  identically through R0 to R5, enables PRG RAM if used, then jumps to stock
  reset. Every later bank select write must preserve the PRG mode and CHR
  inversion bits, or windows will move unexpectedly.
- CHR: keep the original 8 KB mapped 1 to 1 for the POC. Extra CHR banks are
  available later for a lamp tile set or shaded variants. Note that CHR
  arrangement affects A12 behavior and therefore scanline IRQ counting if the
  IRQ is ever enabled. Stock SMB uses sprite patterns low and background
  patterns high. Test IRQ counts on hardware or a cycle accurate emulator
  before designing around them.
- PRG RAM: use $6000-$7FFF for shadow attributes, lightmap, occlusion grid,
  and lamp state. Declare it in the NES 2.0 header. On real hardware this
  needs a board with PRG RAM populated, for example a TKROM class board or a
  flashcart. A plain TLROM style board without PRG RAM will not hold the
  shadow state.

Existing SMB hack practice matches this shape. NESdev discussions of SMB on
MMC3 describe moving the reset routine into $E000-$FFFF, initializing all six
CHR registers, both PRG registers, and mirroring, then jumping to stock reset.
One described hack moved music code and data into a dedicated bank, replaced
the music entry with a stub that swaps the bank in, runs it, and swaps back,
freeing a large block in the stock image. Another approach copies code from a
swapped ROM bank into PRG RAM at $6000-$7FFF at reset and executes it there,
which avoids window conflicts entirely for small routines. The Nintendo World
Championships multicart also contains an MMC3 version of SMB, proof the
conversion is practical, though its layout is its own.

### UxROM, mapper 2, simpler but poorer

UxROM gives a 16 KB switchable window at $8000-$BFFF and the last 16 KB fixed
at $C000-$FFFF. Bank select is a write anywhere in $8000-$FFFF. Mirroring is
soldered, vertical is available. No scanline IRQ. No standard PRG RAM.
Boards normally use 8 KB CHR RAM instead of CHR ROM.

Layout: stock first 16 KB is the switchable bank, stock second 16 KB is the
fixed bank. Lighting code in another 16 KB bank replaces $8000-$BFFF while a
fixed region trampoline calls it. That is simpler than MMC3 and one write
swaps banks. Costs:

- CHR RAM must be loaded at boot. The original 8 KB CHR has to be stored in a
  PRG bank and copied to PPU $0000-$1FFF before rendering, or a nonstandard
  CHR ROM variant must be assumed. A known SMB UxROM hack exists, with title
  screen graphics issues reported, which is the sort of bug CHR RAM loading
  and title screen timing produce.
- Bus conflicts on original boards: the value written to select a bank is
  ANDed with the ROM byte at that address. Bank switch writes must target a
  ROM location containing the desired bank number, usually a small table in
  the fixed bank. Emulators vary unless the NES 2.0 submapper declares it.
- No PRG RAM for shadow state, no IRQ for banded palette effects, no fine
  CHR banking. RAM pressure returns.

UxROM is acceptable for a minimal POC if CHR upload is handled and lighting
state is packed into stock RAM gaps. MMC3 is the better fit given Adam already
accepts it, it solves RAM, CHR, and future IRQ effects, and flashcart support
is universal.

### What not to do

- Do not try to put expansion ROM at $4000-$7FFF under MMC3. That range is
  registers and PRG RAM, not ROM, on MMC3.
- Do not leave MMC3 IRQ enabled with the stock IRQ vector. Disable it at
  init, or install a fixed bank handler that acknowledges with a write to
  $E000 before returning.
- Do not assume power on bank, mirroring, or PRG RAM state. Initialize every
  mapper register used.
- Do not patch in a jump to expansion code from a routine that itself lives
  in the window being swapped out, unless the return path is in fixed code.

## 9. Suggested POC shape

1. MMC3, 128 KB PRG, original 8 KB CHR plus spare CHR banks, PRG RAM declared.
2. Stock image mapped at stock addresses. Lighting bank replaces $8000 window
   only during calls from fixed region trampolines.
3. Gate on AreaType 2 and gameplay OperMode. Underground palette replaced by
   a four level brightness ramp. ColorRotation suppressed underground.
4. Lamp is a sprite with pendulum motion in screen space, converted to world
   metatile coordinates using ScreenLeft. Chain or rope tiles are optional
   sprite or background dressing later.
5. Each frame in game logic: build or update occlusion from the 32 column
   block buffer ring using the whitelist, sweep rays from the lamp cell,
   assign each cell a light level from distance and occlusion, write desired
   palette numbers into a shadow attribute table in PRG RAM, diff against the
   last sent shadow, queue changed attribute row runs into Buffer1 within a
   counted byte budget, defer overflow rows to the next frame.
6. Incoming column hook applies the same light levels to AttributeBuffer so
   new columns match. Full repaint on area load while screen is disabled.
7. Measure vertical blank with an emulator profiler in the worst case:
   scrolling, column stripe frame, attribute flush frame, struck block,
   palette rewrite, and lamp update all competing. Keep total stripe payload
   per frame modest until measured.

Open questions to verify in emulator, not from documents: exact parser task
cadence at run speed, Buffer1 free space on frames with floatey numbers and
block hits, whether ScreenLeft values at compute hook time match the scroll
that will be displayed next frame, sprite slot availability for the lamp in
enemy dense underground rooms, and palette ramp appearance on real hardware.

## Sources

- SMB memory map, RAM and PRG ranges: https://excamera.com/files/gameduino/synth/sketches/graphics/nes/smbmem.txt
- Data Crystal SMB notes, startup, NMI order, palettes, metatile list: https://datacrystal.tcrf.net/wiki/Super_Mario_Bros./Notes
- Data Crystal Nintendo display list stripe format: https://datacrystal.tcrf.net/wiki/NES
- Level extraction, metatile buffer and palette bits: https://matthewearl.github.io/2018/06/28/smb-level-extractor/
- Two screen block buffer ring: https://noos.blog/posts/mario-only-remembers-two-screens/
- VRAM buffer sizes and overflow behavior: https://github.com/Kan18/smb1/blob/main/docs/memory-corruption.md
- Area parser and rendering pipeline summary: https://deepwiki.com/nukep/SMB-Vanilla/2.3-level-data-and-rendering-pipeline
- Sprite 0 split and color rotation: https://frameadvance.net/claims/smb1-av/
- PPU attribute tables: https://www.nesdev.org/wiki/PPU_attribute_tables
- PPU palettes: https://www.nesdev.org/wiki/PPU_palettes
- Cycle reference, vertical blank budget: https://www.nesdev.org/wiki/Cycle_reference_chart
- NMI thread organization, SMB as NMI only: https://www.nesdev.org/wiki/NMI_thread
- MMC3 registers and banking: https://nesdev.cornel.contact/wiki/MMC3/
- Programming MMC3 init requirements: https://nesdev.cornel.contact/wiki/Programming_MMC3/
- SMB on MMC3 hack discussion: https://nesdev.nes.science/f2/t9472.xhtml
- Expanded SMB1 and PRG RAM code copy discussion: https://nesdev.nes.science/f2/t3815.xhtml
- UxROM banking, CHR RAM, bus conflicts: https://wiki.nesdev.org/w/index.php?title=UxROM
