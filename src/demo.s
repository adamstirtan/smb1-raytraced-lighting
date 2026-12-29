; NES lighting proof of concept. Original code, original placeholder art.
; Tile-grid occlusion lighting: per-metatile grid ray walk toward a swinging
; lamp, brightness rendered as 4 background palettes selected per metatile
; through the attribute table. One grid row recomputed per frame, full
; refresh in 13 frames, attribute buffer copied in NMI.
; Controls: Left/Right move explorer, B breaks/restores the cracked block.

.setcpu "6502"

PPUCTRL   = $2000
PPUMASK   = $2001
PPUSTATUS = $2002
OAMADDR   = $2003
PPUSCROLL = $2005
PPUADDR   = $2006
PPUDATA   = $2007
OAMDMA    = $4014
JOY1      = $4016

GRID_W = 16
GRID_H = 13
LAMP_Y = 1

.segment "HEADER"
  .byte "NES", $1A
  .byte $02           ; 32KB PRG
  .byte $01           ; 8KB CHR
  .byte $01           ; mapper 0, vertical mirroring
  .byte $00
  .byte $00,$00,$00,$00,$00,$00,$00,$00

.segment "ZEROPAGE"
frameFlag:    .res 1
frameCount:   .res 1
pad:          .res 1
padPrev:      .res 1
lampPhase:    .res 1
lampX:        .res 1
lampCellX:    .res 1
computeRow:   .res 1
explorerX:    .res 1
blockBroken:  .res 1
tileUpdate:   .res 1
tileToWrite:  .res 1
tx:           .res 1
ty:           .res 1
cx:           .res 1
cy:           .res 1
level:        .res 1
dist:         .res 1
guard:        .res 1
posX:         .res 1
posY:         .res 1
incX:         .res 1
incY:         .res 1
steps:        .res 1
dxS:          .res 1
dyS:          .res 1
tmp:          .res 1
tmp2:         .res 1
ptr:          .res 2

.segment "BSS"
brightness: .res GRID_W * GRID_H   ; $0300 in practice via linker config
attrBuffer: .res 64
grid:       .res GRID_W * GRID_H

.segment "CODE"

.include "generated.inc"

PaletteData:
  ; 4 brightness levels, darkest to brightest. Universal bg $0F.
  .byte $0F,$00,$02,$07
  .byte $0F,$02,$07,$17
  .byte $0F,$07,$17,$27
  .byte $0F,$17,$27,$37
  ; Sprite palettes: lamp, explorer, unused, unused
  .byte $0F,$07,$27,$37
  .byte $0F,$02,$16,$36
  .byte $0F,$00,$00,$00
  .byte $0F,$00,$00,$00

Reset:
  sei
  cld
  ldx #$FF
  txs
  inx
  stx PPUCTRL
  stx PPUMASK
@wait1:
  bit PPUSTATUS
  bpl @wait1
@wait2:
  bit PPUSTATUS
  bpl @wait2
  ; Clear RAM $0000-$07FF
  lda #$00
  tax
@clear:
  sta $0000,x
  sta $0100,x
  sta $0200,x
  sta $0300,x
  sta $0400,x
  sta $0500,x
  sta $0600,x
  sta $0700,x
  inx
  bne @clear
  ; Hide sprites
  lda #$FF
  ldx #$00
@oam:
  sta $0200,x
  inx
  bne @oam
  ; Copy scene grid to RAM (mutable for breakable block)
  ldx #$00
@grid:
  lda SceneGrid,x
  sta grid,x
  inx
  cpx #(GRID_W * GRID_H)
  bne @grid
  lda #120
  sta lampX
  lda #7
  sta lampCellX
  lda #40
  sta explorerX
  jsr LoadPalettes
  jsr LoadNametable
  jsr UpdateSprites
  lda #$00
  sta PPUSCROLL
  sta PPUSCROLL
  lda #$88            ; NMI on, sprites from $1000, bg from $0000
  sta PPUCTRL
  lda #$1E            ; show bg and sprites incl. left columns
  sta PPUMASK
MainLoop:
  lda frameFlag
  beq MainLoop
  lda #$00
  sta frameFlag
  inc frameCount
  jsr ReadPad
  jsr HandleInput
  jsr UpdateLamp
  jsr ComputeRowLighting
  inc computeRow
  lda computeRow
  cmp #GRID_H
  bne @pack
  lda #$00
  sta computeRow
@pack:
  jsr PackAttributes   ; every frame: newest rows show immediately
  jsr UpdateSprites
  jmp MainLoop

LoadPalettes:
  bit PPUSTATUS
  lda #$3F
  sta PPUADDR
  lda #$00
  sta PPUADDR
  ldx #$00
@loop:
  lda PaletteData,x
  sta PPUDATA
  inx
  cpx #32
  bne @loop
  rts

LoadNametable:
  bit PPUSTATUS
  lda #$20
  sta PPUADDR
  lda #$00
  sta PPUADDR
  lda #$00
  sta ty              ; tile row 0..25
@tileRow:
  lda ty
  lsr a               ; metatile row
  asl a
  asl a
  asl a
  asl a
  sta tmp             ; row * 16
  ldx #$00            ; metatile col
@col:
  txa
  clc
  adc tmp
  tay
  lda grid,y          ; cell value equals tile index
  sta PPUDATA
  sta PPUDATA
  inx
  cpx #GRID_W
  bne @col
  inc ty
  lda ty
  cmp #26
  bne @tileRow
  ; Rows 26-27 blank, row 28 text, row 29 blank. Sequential writes.
  ldx #64
  lda #$00
@blank1:
  sta PPUDATA
  dex
  bne @blank1
  ldx #4
@pad1:
  sta PPUDATA
  dex
  bne @pad1
  ldx #$00
@text:
  lda TextTiles,x
  sta PPUDATA
  inx
  cpx #TEXT_LEN
  bne @text
  ldx #(32 - 4 - TEXT_LEN)
  lda #$00
@pad2:
  sta PPUDATA
  dex
  bne @pad2
  ldx #32
@blank2:
  sta PPUDATA
  dex
  bne @blank2
  ; Attribute table zeroed (darkest) until first lighting pass packs it
  ldx #64
  lda #$00
@attr:
  sta PPUDATA
  dex
  bne @attr
  rts

ReadPad:
  lda pad
  sta padPrev
  lda #$01
  sta JOY1
  lda #$00
  sta JOY1
  ldx #$08
@loop:
  lda JOY1
  lsr a
  rol pad
  dex
  bne @loop
  rts

HandleInput:
  ; B newly pressed toggles breakable block
  lda pad
  and #$40
  beq @move
  lda padPrev
  and #$40
  bne @move
  lda blockBroken
  eor #$01
  sta blockBroken
  beq @restore
  lda #$00
  sta grid + (BREAK_Y * GRID_W + BREAK_X)
  sta tileToWrite
  jmp @flag
@restore:
  lda #$03
  sta grid + (BREAK_Y * GRID_W + BREAK_X)
  sta tileToWrite
@flag:
  lda #$01
  sta tileUpdate
@move:
  lda pad
  and #$02            ; Left
  beq @right
  lda explorerX
  cmp #24
  bcc @right
  dec explorerX
  dec explorerX
@right:
  lda pad
  and #$01            ; Right
  beq @done
  lda explorerX
  cmp #216
  bcs @done
  inc explorerX
  inc explorerX
@done:
  rts

UpdateLamp:
  lda frameCount
  and #$01
  bne @done           ; advance phase every other frame, period about 4.3s
  inc lampPhase
  lda lampPhase
  and #$7F
  tax
  lda SineTable,x
  sta lampX
  lsr a
  lsr a
  lsr a
  lsr a
  sta lampCellX
@done:
  rts

; Compute brightness for one grid row (computeRow).
; Ray walk: fixed-point DDA steps from target cell toward lamp cell.
; Any solid intermediate cell occludes. Distance sets falloff level.
ComputeRowLighting:
  lda computeRow
  sta ty
  lda #$00
  sta tx
@cell:
  ; distance = |tx - lampCellX| + |ty - LAMP_Y|
  lda tx
  sec
  sbc lampCellX
  bcs @dxPos
  eor #$FF
  clc
  adc #$01
@dxPos:
  sta dist
  lda ty
  sec
  sbc #LAMP_Y
  bcs @dyPos
  eor #$FF
  clc
  adc #$01
@dyPos:
  clc
  adc dist
  sta dist
  ; falloff
  lda #$00
  sta level
  lda dist
  cmp #15
  bcs @walk
  inc level
  cmp #10
  bcs @walk
  inc level
  cmp #6
  bcs @walk
  inc level
@walk:
  lda level
  bne @ray
  jmp @store          ; already darkest, skip ray
@ray:
  ; Signed deltas to lamp cell
  lda lampCellX
  sec
  sbc tx
  sta dxS
  lda #LAMP_Y
  sec
  sbc ty
  sta dyS
  ; steps = max(|dx|, |dy|)
  lda dxS
  bpl @adx
  eor #$FF
  clc
  adc #$01
@adx:
  sta tmp
  lda dyS
  bpl @ady
  eor #$FF
  clc
  adc #$01
@ady:
  sta tmp2
  lda tmp
  cmp tmp2
  bcs @stepsX
  lda tmp2
@stepsX:
  sta steps
  bne @incs
  jmp @store          ; target is lamp cell
@incs:
  lda dxS
  jsr GetInc
  sta incX
  lda dyS
  jsr GetInc
  sta incY
  ; Fixed point start at target cell centre
  lda tx
  asl a
  asl a
  asl a
  asl a
  clc
  adc #$08
  sta posX
  lda ty
  asl a
  asl a
  asl a
  asl a
  clc
  adc #$08
  sta posY
@step:
  lda posX
  clc
  adc incX
  sta posX
  lda posY
  clc
  adc incY
  sta posY
  lda posX
  lsr a
  lsr a
  lsr a
  lsr a
  sta cx
  lda posY
  lsr a
  lsr a
  lsr a
  lsr a
  sta cy
  lda cx
  cmp lampCellX
  bne @solid
  lda cy
  cmp #LAMP_Y
  beq @store          ; reached lamp cell, lit
@solid:
  lda cy
  asl a
  asl a
  asl a
  asl a
  clc
  adc cx
  tay
  lda grid,y
  beq @next           ; empty
  cmp #$04
  beq @next           ; coin does not block light
  lda #$00            ; solid occluder
  sta level
  jmp @store
@next:
  dec steps
  bne @step
@store:
  lda ty
  asl a
  asl a
  asl a
  asl a
  clc
  adc tx
  tay
  lda level
  sta brightness,y
  inc tx
  lda tx
  cmp #GRID_W
  beq @rowDone
  jmp @cell
@rowDone:
  rts

; A = signed delta, steps set. Returns fixed-point increment in A.
; IncTable index is (delta+16)*16 + steps-1, up to 527, so 16-bit pointer.
GetInc:
  clc
  adc #16
  sta guard
  lda #<IncTable
  sta ptr
  lda #>IncTable
  sta ptr+1
  lda guard
  lsr a
  lsr a
  lsr a
  lsr a
  clc
  adc ptr+1
  sta ptr+1
  lda guard
  asl a
  asl a
  asl a
  asl a
  clc
  adc steps
  sec
  sbc #$01
  clc
  adc ptr
  sta ptr
  bcc @noCarry
  inc ptr+1
@noCarry:
  ldy #$00
  lda (ptr),y
  rts

; Pack brightness into attribute bytes. Each byte covers 2x2 metatiles:
; TL bits 0-1, TR bits 2-3, BL bits 4-5, BR bits 6-7.
PackAttributes:
  lda #$00
  sta ty              ; attribute row 0..6
@attrRow:
  lda #$00
  sta tx              ; attribute col 0..7
@attrCol:
  lda #$00
  sta tmp             ; packed byte
  ; TL cell (2tx, 2ty)
  jsr CellBrightness  ; returns level in A for cell (2tx,2ty)
  sta tmp
  ; TR cell (2tx+1, 2ty)
  inc tx
  jsr CellBrightness
  asl a
  asl a
  ora tmp
  sta tmp
  dec tx
  ; BL/BR only if row 2ty+1 exists
  lda ty
  asl a
  clc
  adc #$01
  cmp #GRID_H
  bcs @storeAttr
  ; BL/BR by direct index: cell row 2ty+1 is odd, CellBrightness only
  ; addresses even rows.
  lda ty
  asl a
  clc
  adc #$01            ; cell row 2ty+1
  asl a
  asl a
  asl a
  asl a
  sta tmp2
  lda tx
  asl a
  clc
  adc tmp2
  tay
  lda brightness,y    ; BL
  asl a
  asl a
  asl a
  asl a
  ora tmp
  sta tmp
  iny
  lda brightness,y    ; BR
  asl a
  asl a
  asl a
  asl a
  asl a
  asl a
  ora tmp
  sta tmp
@storeAttr:
  lda ty
  asl a
  asl a
  asl a
  clc
  adc tx
  tay
  lda tmp
  sta attrBuffer,y
  inc tx
  lda tx
  cmp #$08
  bne @attrCol
  inc ty
  lda ty
  cmp #$07
  bne @attrRow
  ; Bottom attribute row stays darkest
  ldx #$00
  lda #$00
@bottom:
  sta attrBuffer+56,x
  inx
  cpx #$08
  bne @bottom
  rts

; A = brightness of cell (2*tx, 2*ty). Preserves tx, ty. Clobbers Y.
CellBrightness:
  lda ty
  asl a               ; cell row
  asl a
  asl a
  asl a
  asl a               ; row * 16
  sta tmp2
  lda tx
  asl a               ; cell col
  clc
  adc tmp2
  tay
  lda brightness,y
  rts

UpdateSprites:
  ; Sprite 0: chain above lamp
  lda #8
  sta $0200
  lda #$01
  sta $0201
  lda #$00
  sta $0202
  lda lampX
  sec
  sbc #$04
  sta $0203
  ; Sprite 1: lamp
  lda #20
  sta $0204
  lda #$00
  sta $0205
  sta $0206
  lda lampX
  sec
  sbc #$04
  sta $0207
  ; Sprite 2: explorer head
  lda #176
  sta $0208
  lda #$02
  sta $0209
  lda #$01
  sta $020A
  lda explorerX
  sta $020B
  ; Sprite 3: explorer body
  lda #184
  sta $020C
  lda #$03
  sta $020D
  lda #$01
  sta $020E
  lda explorerX
  sta $020F
  rts

NMI:
  pha
  txa
  pha
  tya
  pha
  lda #$00
  sta OAMADDR
  lda #$02
  sta OAMDMA
  ; Copy attribute buffer
  bit PPUSTATUS
  lda #$23
  sta PPUADDR
  lda #$C0
  sta PPUADDR
  ldx #$00
@attr:
  lda attrBuffer,x
  sta PPUDATA
  inx
  cpx #64
  bne @attr
  ; Breakable block tile update if pending
  lda tileUpdate
  beq @scroll
  lda #$00
  sta tileUpdate
  bit PPUSTATUS
  lda #$22
  sta PPUADDR
  lda #$10            ; tile row 16, col 16
  sta PPUADDR
  lda tileToWrite
  sta PPUDATA
  sta PPUDATA
  bit PPUSTATUS
  lda #$22
  sta PPUADDR
  lda #$30            ; tile row 17, col 16
  sta PPUADDR
  lda tileToWrite
  sta PPUDATA
  sta PPUDATA
@scroll:
  lda #$00
  sta PPUSCROLL
  sta PPUSCROLL
  lda #$88
  sta PPUCTRL
  lda #$01
  sta frameFlag
  pla
  tay
  pla
  tax
  pla
  rti

IRQ:
  rti

.segment "VECTORS"
  .word NMI
  .word Reset
  .word IRQ

.segment "CHR"
  .incbin "../build/chr.bin"
