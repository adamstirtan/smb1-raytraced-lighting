; Original lighting code for the SMB1 MMC3 conversion.
; Assembled at $6000 and copied into PRG RAM by src/stage2.s at reset.
; Entry point is the first byte: the stock JSR to OperModeExecutionTree
; at $8175 is patched to JSR here, so we run the stock frame logic
; first, then compute lighting and queue attribute updates into
; VRAM_Buffer1 for the next NMI to flush.
;
; Method: per metatile brightness from distance falloff, occluded by a
; Bresenham ray walk from the lamp cell through the stock block
; buffers ($0500/$05D0), so broken bricks update shadows for free.
; Brightness is rendered by selecting one of four background palettes
; per metatile through the attribute table. One attribute row (two
; metatile rows, 20 window columns) is recomputed over four frames,
; 5 cells per frame, so a full refresh takes 56 frames and the
; per-frame cost stays inside the frame budget.
; Underground only: the four background palettes are redefined as a
; brightness ramp by the build script's palette patch.

; State variables in PRG RAM, clear of the code.
.define V_PHASE     $6800
.define V_CYCLE     $6801
.define V_ATTRROW   $6802
.define V_WSTART    $6803
.define V_LEFTCOL   $6804
.define V_LAMPCOL   $6805
.define V_LAMPX     $6806
.define V_ACTIVE    $6807
.define V_ROWTOP    $6808
.define V_ROWIDX    $6809
.define V_CURROW    $680A
.define V_CURI      $680B
.define V_CURCOL    $680C
.define V_DX        $680D
.define V_DY        $680E
.define V_ADX       $680F
.define V_ADY       $6810
.define V_LEVEL     $6811
.define V_MAJOR     $6812
.define V_MINOR     $6813
.define V_ERR       $6814
.define V_POSCOL    $6815
.define V_POSROW    $6816
.define V_SIGNCOL   $6817
.define V_SIGNROW   $6818
.define V_AXIS      $6819
.define V_STEPS     $681A
.define V_TMP       $681B
.define V_TMP2      $681C
.define V_RECLEN    $681D
.define V_NTPAGE    $681E
.define V_ATTRCOL   $681F
.define V_SPANSTART $6820
.define V_SPANEND   $6821
.define V_PACK      $6822
.define V_HALF      $6823
.define V_IEND      $6824
.define LEVELS      $6900
.define RECSCRATCH  $6940

.define Z_DX        $00
.define Z_ADX       $01
.define Z_DY        $02
.define Z_ADY       $03
.define Z_LEVEL     $04
.define Z_ERR       $05
.define Z_POSCOL    $06
.define Z_POSROW    $07
.define LAMP_ROW    3
.define WIN_W       20

entry:
        jsr $8212               ; stock OperModeExecutionTree
        lda $0770               ; OperMode: 1 is gameplay
        cmp #$01
        bne notUnderground
        lda $074E               ; AreaType: 2 is underground
        cmp #$02
        bne notUnderground
        lda $0774               ; DisableScreenFlag
        bne done
        jsr lighting
        rts
notUnderground:
        lda V_ACTIVE
        beq done
        lda #$00
        sta V_ACTIVE
        lda #$F8                ; hide lamp sprites once on leaving
        sta $0278
        sta $027C
        sta $0280
        sta $0284
done:
        rts

lighting:
        lda #$01
        sta V_ACTIVE
        inc V_PHASE
        ; lamp screen X and ring column from swing tables
        lda V_PHASE
        lsr
        lsr
        and #$3F
        tax
        lda swingPx,x
        clc
        adc #124
        sta V_LAMPX
        lda swingCol,x
        sta V_TMP               ; signed swing in columns
        ; left ring column: (ScreenLeftPageLoc & 1) * 16 + ScreenLeft_X_Pos / 16
        lda $071A
        and #$01
        asl
        asl
        asl
        asl
        sta V_LEFTCOL
        lda $071C
        lsr
        lsr
        lsr
        lsr
        clc
        adc V_LEFTCOL
        sta V_LEFTCOL
        ; window start: even aligned, two columns behind the left edge
        and #$FE
        sec
        sbc #$02
        and #$1F
        sta V_WSTART
        ; lamp ring column: left + 8 + swing
        lda V_LEFTCOL
        clc
        adc #$08
        clc
        adc V_TMP
        and #$1F
        sta V_LAMPCOL
        ; attribute row cycle 1..7
        lda V_CYCLE
        cmp #$01
        bcs cycleOk
        lda #$01
cycleOk:
        cmp #$08
        bcc cycleStore
        lda #$01
cycleStore:
        sta V_ATTRROW
        ; top metatile row for this attribute row
        lda V_ATTRROW
        sec
        sbc #$01
        asl
        sta V_ROWTOP
        jsr computeLevels
        inc V_HALF
        lda V_HALF
        cmp #$08
        bcc lampDraw
        lda #$00
        sta V_HALF
        lda V_ATTRROW
        clc
        adc #$01
        sta V_CYCLE
        jsr queueAttributes
lampDraw:
        jsr drawLamp
        rts

; Compute LEVELS[0..39]: two metatile rows by WIN_W window columns.
computeLevels:
        lda V_HALF
        lsr
        lsr
        sta V_ROWIDX
        lda V_ROWTOP
        clc
        adc V_ROWIDX
        sta V_CURROW
        lda V_HALF
        and #$03
        asl
        asl
        sta V_TMP
        lda V_HALF
        and #$03
        clc
        adc V_TMP
        sta V_CURI
        clc
        adc #$05
        sta V_IEND
colLoop:
        lda V_WSTART
        clc
        adc V_CURI
        and #$1F
        sta V_CURCOL
        jsr cellLevel
        ; store at LEVELS + rowIdx*20 + i
        ldx V_CURI
        lda V_ROWIDX
        beq storeLevel
        txa
        clc
        adc #WIN_W
        tax
storeLevel:
        lda Z_LEVEL
        sta LEVELS,x
        inc V_CURI
        lda V_CURI
        cmp V_IEND
        bcc colLoop
        rts

; Brightness for V_CURCOL/V_CURROW into V_LEVEL. 0 dark .. 3 bright.
cellLevel:
        lda #$00
        sta Z_LEVEL
        lda V_CURROW
        cmp #$0D
        bcs levelDone           ; row 13 does not exist
        ; dx = signed ring difference curCol - lampCol, -16..15
        lda V_CURCOL
        sec
        sbc V_LAMPCOL
        and #$1F
        cmp #$10
        bcc dxOk
        sec
        sbc #$20
dxOk:
        sta Z_DX
        jsr absA
        sta Z_ADX
        lda V_CURROW
        sec
        sbc #LAMP_ROW
        sta Z_DY
        jsr absA
        sta Z_ADY
        lda Z_ADX
        cmp #$0D
        bcs levelDone
        lda Z_ADY
        cmp #$0D
        bcs levelDone
        ; distance falloff, Manhattan
        lda Z_ADX
        clc
        adc Z_ADY
        cmp #$04
        bcc level3
        cmp #$08
        bcc level2
        cmp #$0C
        bcc level1
        rts
level3:
        lda #$03
        sta Z_LEVEL
        jmp rayCheck
level2:
        lda #$02
        sta Z_LEVEL
        jmp rayCheck
level1:
        lda #$01
        sta Z_LEVEL
rayCheck:
        ; adjacent cells have no intermediate occluder
        lda Z_ADX
        cmp #$02
        bcs doRay
        lda Z_ADY
        cmp #$02
        bcs doRay
levelDone:
        rts
doRay:
        ; Bresenham walk from lamp cell toward target cell
        lda Z_ADX
        cmp Z_ADY
        bcc rowMajor
        lda #$00
        sta V_AXIS
        lda Z_ADX
        sta V_MAJOR
        lda Z_ADY
        sta V_MINOR
        jmp signs
rowMajor:
        lda #$01
        sta V_AXIS
        lda Z_ADY
        sta V_MAJOR
        lda Z_ADX
        sta V_MINOR
signs:
        lda #$01
        sta V_SIGNCOL
        sta V_SIGNROW
        lda Z_DX
        bpl signRow
        lda #$FF
        sta V_SIGNCOL
signRow:
        lda Z_DY
        bpl initWalk
        lda #$FF
        sta V_SIGNROW
initWalk:
        lda V_LAMPCOL
        sta Z_POSCOL
        lda #LAMP_ROW
        sta Z_POSROW
        lda V_MINOR
        asl
        sec
        sbc V_MAJOR
        sta Z_ERR
        lda V_MAJOR
        sec
        sbc #$01
        sta V_STEPS
walkLoop:
        lda V_AXIS
        bne walkRowMajor
        ; column major: step column, maybe step row
        lda Z_POSCOL
        clc
        adc V_SIGNCOL
        and #$1F
        sta Z_POSCOL
        lda Z_ERR
        bmi errUpdate
        lda Z_POSROW
        clc
        adc V_SIGNROW
        sta Z_POSROW
        lda Z_ERR
        sec
        sbc V_MAJOR
        sec
        sbc V_MAJOR
        sta Z_ERR
        jmp errUpdate
walkRowMajor:
        lda Z_POSROW
        clc
        adc V_SIGNROW
        sta Z_POSROW
        lda Z_ERR
        bmi errUpdate
        lda Z_POSCOL
        clc
        adc V_SIGNCOL
        and #$1F
        sta Z_POSCOL
        lda Z_ERR
        sec
        sbc V_MAJOR
        sec
        sbc V_MAJOR
        sta Z_ERR
errUpdate:
        lda Z_ERR
        clc
        adc V_MINOR
        clc
        adc V_MINOR
        sta Z_ERR
        jsr occluder
        bcc walkNext
        lda #$00                ; shadowed
        sta Z_LEVEL
        rts
walkNext:
        dec V_STEPS
        bne walkLoop
        rts

; Carry set if metatile at Z_POSCOL/Z_POSROW blocks light.
; Reads the stock block buffers, so gameplay changes count.
occluder:
        lda Z_POSROW
        cmp #$0D
        bcs clearCarry
        asl
        asl
        asl
        asl
        sta V_TMP2
        lda Z_POSCOL
        and #$0F
        clc
        adc V_TMP2
        tay
        lda Z_POSCOL
        cmp #$10
        bcc evenPage
        lda $05D0,y
        jmp whitelist
evenPage:
        lda $0500,y
whitelist:
        beq clearCarry          ; blank, most common
        cmp #$47                ; castle brick wall
        beq opaque
        cmp #$10
        bcc clearCarry
        cmp #$16
        bcc opaque              ; $10-$15 pipes
        cmp #$51
        bcc clearCarry
        cmp #$5F
        bcc opaque              ; $51-$5E brick and terrain
        cmp #$61
        bcc clearCarry          ; $5F-$60 hidden blocks: transparent
        cmp #$63
        bcc opaque              ; $61-$62 solid blocks
        cmp #$64
        bcc clearCarry          ; bridge
        cmp #$67
        bcc opaque              ; $64-$66 cannon
        cmp #$C0
        bcc clearCarry
        cmp #$C2
        bcc opaque              ; $C0-$C1 question blocks
        cmp #$C4
        beq opaque              ; used block
clearCarry:
        clc
        rts
opaque:
        sec
        rts

absA:
        cmp #$80
        bcc absDone
        eor #$FF
        clc
        adc #$01
absDone:
        rts

; Queue attribute row records for both nametables into VRAM_Buffer1,
; only when the next NMI flush will select Buffer1 and space allows.
queueAttributes:
        lda $0773               ; VRAM_Buffer_AddrCtrl
        bne queueDone
        lda #$00
        sta V_RECLEN
        sta V_NTPAGE
ntLoop:
        jsr buildNtRecord
        inc V_NTPAGE
        lda V_NTPAGE
        cmp #$02
        bcc ntLoop
        lda V_RECLEN
        beq queueDone
        ; space check: offset + reclen <= 60
        lda $0300
        clc
        adc V_RECLEN
        cmp #$3D
        bcs queueDone
        ; dest pointer = $0301 + offset
        lda $0300
        clc
        adc #$01
        sta $00
        lda #$03
        adc #$00
        sta $01
        ldy #$00
copyLoop:
        lda RECSCRATCH,y
        sta ($00),y
        iny
        cpy V_RECLEN
        bcc copyLoop
        lda #$00
        sta ($00),y             ; terminator
        lda $0300
        clc
        adc V_RECLEN
        sta $0300
queueDone:
        rts

; Append one nametable attribute row record to RECSCRATCH, if any of
; its attribute columns fall inside the window.
buildNtRecord:
        lda #$FF
        sta V_SPANSTART
        sta V_SPANEND
        lda #$00
        sta V_ATTRCOL
spanLoop:
        jsr attrColInWindow     ; carry set if in window, V_CURI = index
        bcc spanNext
        lda V_SPANSTART
        cmp #$FF
        bne spanEnd
        lda V_ATTRCOL
        sta V_SPANSTART
spanEnd:
        lda V_ATTRCOL
        sta V_SPANEND
spanNext:
        inc V_ATTRCOL
        lda V_ATTRCOL
        cmp #$08
        bcc spanLoop
        lda V_SPANSTART
        cmp #$FF
        beq recordDone
        ; header: addr hi, addr lo, length
        ldx V_RECLEN
        lda V_NTPAGE
        beq nt0
        lda #$27
        jmp storeHi
nt0:
        lda #$23
storeHi:
        sta RECSCRATCH,x
        inx
        lda V_ATTRROW
        asl
        asl
        asl
        clc
        adc #$C0
        clc
        adc V_SPANSTART
        sta RECSCRATCH,x
        inx
        lda V_SPANEND
        sec
        sbc V_SPANSTART
        clc
        adc #$01
        sta RECSCRATCH,x
        inx
        stx V_RECLEN
        lda V_SPANSTART
        sta V_ATTRCOL
packLoop:
        jsr attrColInWindow     ; sets V_CURI
        jsr packAttrByte
        ldx V_RECLEN
        sta RECSCRATCH,x
        inx
        stx V_RECLEN
        inc V_ATTRCOL
        lda V_ATTRCOL
        cmp V_SPANEND
        bcc packLoop
        beq packLoop
recordDone:
        rts

; Carry set if attribute column V_ATTRCOL of nametable V_NTPAGE is in
; the window. Sets V_CURI to the window index of its left metatile.
attrColInWindow:
        lda V_NTPAGE
        asl
        asl
        asl
        asl                     ; page * 16
        sta V_TMP2
        lda V_ATTRCOL
        asl
        clc
        adc V_TMP2              ; left ring column of the pair
        sec
        sbc V_WSTART
        and #$1F
        sta V_CURI
        cmp #WIN_W
        bcs notInWindow
        sec
        rts
notInWindow:
        clc
        rts

; Pack four quadrant levels for V_CURI into A.
packAttrByte:
        ldx V_CURI
        lda LEVELS,x            ; top left
        sta V_PACK
        lda LEVELS+1,x          ; top right
        asl
        asl
        ora V_PACK
        sta V_PACK
        lda LEVELS+20,x         ; bottom left
        asl
        asl
        asl
        asl
        ora V_PACK
        sta V_PACK
        lda V_ATTRROW
        cmp #$07
        beq packDone            ; bottom right is below the playfield
        lda LEVELS+21,x         ; bottom right
        asl
        asl
        asl
        asl
        asl
        asl
        ora V_PACK
        sta V_PACK
packDone:
        lda V_PACK
        rts

; Lamp sprite in OAM slot 33, written after stock logic so it wins
; the slot for the next DMA. Tile $F2 is a custom lamp tile placed
; in expanded CHR by the build script.
drawLamp:
        ; four 8x8 sprites, OAM slots 30-33, tiles $F2-$F5
        lda #67
        sta $0278
        sta $027C
        lda #75
        sta $0280
        sta $0284
        lda #$F2
        sta $0279
        lda #$F4
        sta $027D
        lda #$F3
        sta $0281
        lda #$F5
        sta $0285
        lda #$02                ; sprite palette 2
        sta $027A
        sta $027E
        sta $0282
        sta $0286
        lda V_LAMPX
        sec
        sbc #$08
        sta $027B
        sta $0283
        lda V_LAMPX
        sta $027F
        sta $0287
        rts

trampoline:
        lda #$06
        sta $8000
        lda #$00
        sta $8001
        lda #$10
        sta $2000
        jmp $8007

swingPx:
.byte 0,5,9,14,18,23,27,30,34,37,40,42,44,46,47,48
.byte 48,48,47,46,44,42,40,37,34,30,27,23,18,14,9,5
.byte 0,-5,-9,-14,-18,-23,-27,-30,-34,-37,-40,-42,-44,-46,-47,-48
.byte -48,-48,-47,-46,-44,-42,-40,-37,-34,-30,-27,-23,-18,-14,-9,-5
swingCol:
.byte 0,0,1,1,1,1,2,2,2,2,2,3,3,3,3,3
.byte 3,3,3,3,3,3,2,2,2,2,2,1,1,1,1,0
.byte 0,0,-1,-1,-1,-1,-2,-2,-2,-2,-2,-3,-3,-3,-3,-3
.byte -3,-3,-3,-3,-3,-3,-2,-2,-2,-2,-2,-1,-1,-1,-1,0
