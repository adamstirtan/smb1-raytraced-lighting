; Original lighting code for the SMB1 MMC3 conversion.
; Assembled at $6000 and copied into PRG RAM by src/stage2.s at reset.
; Entry point is the first byte: the stock JSR to OperModeExecutionTree
; at $8175 is patched to JSR here, so we run the stock frame logic
; first, then compute lighting and queue updates into VRAM_Buffer1
; for the next NMI to flush.
;
; Fixed level-integrated lights: lamps live at world metatile
; coordinates from the tables at the bottom of this file, attached
; under the top brick row (row 0), light origin row 1. Edit the
; tables to move lamps. Entry format: worldCol, row, radius, type
; (type 0 = fixed lamp; other types reserved for castle searchlights
; and dusk sun in later phases). 1-2 has a hand-placed table; other
; underground areas use a generic spacing table.
;
; Background brightness is per metatile from distance falloff,
; occluded by a Bresenham ray walk from the lamp cell through the
; stock block buffers ($0500/$05D0), so broken bricks update
; shadows for free. Level 0 is a dim but readable ambient floor,
; never near-black. Brightness renders through the attribute table
; selecting one of four background palettes forming a ramp.
; One attribute row is recomputed over ten frames, 4 cells per
; frame, full refresh 70 frames.
;
; Sprites: Mario and enemies are lit by dynamically scaling sprite
; palette colours. Mario palette (0) follows the light sampled at
; Mario with occlusion. Enemy palettes (2 and 3) follow the best
; light sampled at active enemies, distance only. Palette 1 is
; left stock so lamp fixtures and glowing items stay bright.
; Hue identity is preserved, only NES brightness nibbles drop.
; Displayed levels move one step per few frames to avoid flicker.

.define V_PHASE     $6900
.define V_CYCLE     $6901
.define V_ATTRROW   $6902
.define V_WSTART    $6903
.define V_LEFTCOL   $6904
.define V_LEFTWORLD $6905
.define V_FINEX     $6906
.define V_ACTIVE    $6907
.define V_ROWTOP    $6908
.define V_ROWIDX    $6909
.define V_CURROW    $690A
.define V_CURI      $690B
.define V_CURCOL    $690C
.define V_CURWORLD  $690D
.define V_WSTARTW   $690E
.define V_ACTCOUNT  $690F
.define V_ACTIDX    $6910
.define V_BESTLEVEL $6911
.define V_CANDLEVEL $6912
.define V_LAMPCOLW  $6913
.define V_LAMPROW   $6914
.define V_LAMPRAD   $6915
.define V_MAJOR     $6916
.define V_MINOR     $6917
.define V_SIGNCOL   $6918
.define V_SIGNROW   $6919
.define V_AXIS      $691A
.define V_STEPS     $691B
.define V_TMP       $691C
.define V_TMP2      $691D
.define V_RECLEN    $691E
.define V_NTPAGE    $691F
.define V_ATTRCOL   $6920
.define V_SPANSTART $6921
.define V_SPANEND   $6922
.define V_PACK      $6923
.define V_IEND      $6924
.define V_TABLEIDX  $6925
.define V_TABLECNT  $6926
.define V_MARIOLEV  $6927
.define V_MARIOTGT  $6928
.define V_ENEMYLEV  $6929
.define V_ENEMYTGT  $692A
.define V_PALPEND   $692B
.define V_PALTIMER  $692C
.define V_NORAY     $692D
.define V_ENEMYMAX  $692E
.define V_FIXIDX    $692F
.define V_FIXSLOT   $6930
.define V_DIFF      $6931
.define V_PALINIT   $6932
.define V_HALF      $6933
.define V_LASTLEFT  $6934
.define V_CACHEOK   $6935
.define V_ENEMYSLOT $6936
.define V_DIST      $6937
.define ACTCOL      $6940
.define ACTROW      $6943
.define ACTRAD      $6946
.define LEVELS      $6A00
.define RECSCRATCH  $6A40

.define Z_DX        $00
.define Z_ADX       $01
.define Z_DY        $02
.define Z_ADY       $03
.define Z_LEVEL     $04
.define Z_ERR       $05
.define Z_POSCOL    $06
.define Z_POSROW    $07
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
        sta V_PALINIT
        sta V_CACHEOK
        lda #$F8                ; hide fixture sprites on leaving
        sta $0260
        sta $0264
        sta $0268
        sta $026C
        sta $0270
        sta $0274
        sta $0278
        sta $027C
done:
        rts

lighting:
        lda #$01
        sta V_ACTIVE
        inc V_PHASE
        ; camera: left ring column, left world column, fine X
        lda $071A               ; ScreenLeft_PageLoc
        sta V_TMP
        and #$01
        asl
        asl
        asl
        asl
        sta V_LEFTCOL
        lda $071C               ; ScreenLeft_X_Pos
        and #$0F
        sta V_FINEX
        lda $071C
        lsr
        lsr
        lsr
        lsr
        clc
        adc V_LEFTCOL
        sta V_LEFTCOL
        lda V_TMP
        asl
        asl
        asl
        asl                     ; page * 16
        sta V_LEFTWORLD
        lda $071C
        lsr
        lsr
        lsr
        lsr
        clc
        adc V_LEFTWORLD
        sta V_LEFTWORLD
        ; window start: even aligned, two columns behind left edge
        lda V_LEFTCOL
        and #$FE
        sec
        sbc #$02
        and #$1F
        sta V_WSTART
        lda V_LEFTWORLD
        and #$FE
        sec
        sbc #$02
        sta V_WSTARTW
        lda V_CACHEOK
        beq selectNow
        lda V_LEFTWORLD
        cmp V_LASTLEFT
        beq activeReady
selectNow:
        jsr selectActive
        lda V_LEFTWORLD
        sta V_LASTLEFT
        lda #$01
        sta V_CACHEOK
activeReady:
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
        lda V_ATTRROW
        sec
        sbc #$01
        asl
        sta V_ROWTOP
        jsr computeLevels
        inc V_HALF
        lda V_HALF
        cmp #$0A
        bcc afterQueue
        lda #$00
        sta V_HALF
        lda V_ATTRROW
        clc
        adc #$01
        sta V_CYCLE
        jsr queueAttributes
afterQueue:
        lda V_HALF
        beq skipSample          ; attribute queue frame is already full
        lda V_PHASE
        and #$03
        bne skipSample
        jsr sampleSprites
skipSample:
        jsr updatePalettes
        jsr drawFixtures
        rts

; Pick the light table for this area and collect lamps near the
; window into ACTCOL/ACTROW/ACTRAD (max 3).
selectActive:
        lda $075F               ; WorldNumber
        bne genericTable
        lda $075C               ; LevelNumber: 1 is x-2
        cmp #$01
        bne genericTable
        lda #<lights12
        sta $00
        lda #>lights12
        sta $01
        jmp tableReady
genericTable:
        lda #<lightsUnderground
        sta $00
        lda #>lightsUnderground
        sta $01
tableReady:
        ldy #$00
        lda ($00),y
        sta V_TABLECNT
        lda #$00
        sta V_TABLEIDX
        sta V_ACTCOUNT
tableLoop:
        lda V_TABLEIDX
        cmp V_TABLECNT
        bcs tableDone
        asl
        asl
        clc
        adc #$01
        tay                     ; entry offset, col first
        lda ($00),y
        sta V_TMP               ; lamp world col
        sec
        sbc V_LEFTWORLD
        sta V_DIFF
        clc
        adc #$0E                ; diff + 14, want 0..48
        cmp #$31
        bcs tableNext
        lda V_ACTCOUNT
        cmp #$03
        bcs tableNext
        tax
        lda V_TMP
        sta ACTCOL,x
        iny
        lda ($00),y
        sta ACTROW,x
        iny
        lda ($00),y
        sta ACTRAD,x
        inc V_ACTCOUNT
tableNext:
        inc V_TABLEIDX
        jmp tableLoop
tableDone:
        rts

; Compute LEVELS[0..39]: two metatile rows by WIN_W window columns.
; V_HALF is the half-row phase counter 0..9, incremented after
; computing, so one attribute row completes every ten frames.
computeLevels:
        lda V_HALF
        cmp #$05
        bcc rowZero
        sec
        sbc #$05
        sta V_TMP
        lda #$01
        sta V_ROWIDX
        jmp rowReady
rowZero:
        sta V_TMP
        lda #$00
        sta V_ROWIDX
rowReady:
        lda V_ROWTOP
        clc
        adc V_ROWIDX
        sta V_CURROW
        lda V_TMP
        asl
        asl
        sta V_CURI
        clc
        adc #$04
        sta V_IEND
colLoop:
        lda V_WSTART
        clc
        adc V_CURI
        and #$1F
        sta V_CURCOL
        lda V_WSTARTW
        clc
        adc V_CURI
        sta V_CURWORLD
        jsr cellLevel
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

; Brightness for V_CURWORLD/V_CURROW into Z_LEVEL.
; 0 ambient dim .. 3 bright. Best active lamp wins; a lamp only
; counts if its ray to the cell is unoccluded (unless V_NORAY).
cellLevel:
        lda #$00
        sta Z_LEVEL
        sta V_BESTLEVEL
        lda V_CURROW
        cmp #$0D
        bcs levelDone
        lda #$00
        sta V_ACTIDX
lampLoop:
        lda V_ACTIDX
        cmp V_ACTCOUNT
        bcs levelDone
        tax
        lda ACTCOL,x
        sta V_LAMPCOLW
        lda ACTROW,x
        sta V_LAMPROW
        lda ACTRAD,x
        sta V_LAMPRAD
        jsr candidateLevel
        lda V_CANDLEVEL
        cmp V_BESTLEVEL
        bcc lampNext
        beq lampNext
        lda V_NORAY
        bne acceptLamp
        jsr rayCheck            ; carry set if occluded
        bcs lampNext
acceptLamp:
        lda V_CANDLEVEL
        sta V_BESTLEVEL
        sta Z_LEVEL
lampNext:
        inc V_ACTIDX
        jmp lampLoop
levelDone:
        rts

; Distance falloff for current lamp into V_CANDLEVEL.
; d = |dx| + |dy|/2. Level 1 within radius, 2 within radius-4,
; 3 within radius-7. Sets Z_DX/Z_ADX/Z_DY/Z_ADY for the ray walk.
candidateLevel:
        lda #$00
        sta V_CANDLEVEL
        lda V_CURWORLD
        sec
        sbc V_LAMPCOLW
        sta Z_DX
        jsr absA
        sta Z_ADX
        cmp V_LAMPRAD
        bcs candDone
        lda V_CURROW
        sec
        sbc V_LAMPROW
        sta Z_DY
        jsr absA
        sta Z_ADY
        lsr
        clc
        adc Z_ADX               ; d
        sta V_DIST              ; dedicated, never a caller counter
        lda V_LAMPRAD
        sec
        sbc #$07
        cmp V_DIST
        bcs cand3
        lda V_LAMPRAD
        sec
        sbc #$04
        cmp V_DIST
        bcs cand2
        lda V_LAMPRAD
        cmp V_DIST
        bcc candDone
        lda #$01
        sta V_CANDLEVEL
        rts
cand3:
        lda #$03
        sta V_CANDLEVEL
        rts
cand2:
        lda #$02
        sta V_CANDLEVEL
candDone:
        rts

; Carry set if the ray from lamp cell to target cell is occluded.
rayCheck:
        lda Z_ADX
        cmp #$02
        bcs doRay
        lda Z_ADY
        cmp #$02
        bcs doRay
        clc
        rts
doRay:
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
        lda V_LAMPCOLW
        and #$1F
        sta Z_POSCOL
        lda V_LAMPROW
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
        sec                     ; shadowed
        rts
walkNext:
        dec V_STEPS
        bne walkLoop
        clc
        rts

; Carry set if metatile at Z_POSCOL/Z_POSROW blocks light.
; Reads the stock block buffers, so gameplay changes count.
; The lamp fixture itself is a sprite, never an occluder.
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
        beq clearCarry
        cmp #$47
        beq opaque
        cmp #$10
        bcc clearCarry
        cmp #$16
        bcc opaque
        cmp #$51
        bcc clearCarry
        cmp #$5F
        bcc opaque
        cmp #$61
        bcc clearCarry
        cmp #$63
        bcc opaque
        cmp #$64
        bcc clearCarry
        cmp #$67
        bcc opaque
        cmp #$C0
        bcc clearCarry
        cmp #$C2
        bcc opaque
        cmp #$C4
        beq opaque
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

; Sample light at Mario (with occlusion) and at active enemies
; (distance only, best wins) into target levels.
sampleSprites:
        lda #$00
        sta V_NORAY
        lda $006D               ; Player_PageLoc
        asl
        asl
        asl
        asl
        sta V_CURWORLD
        lda $0086               ; Player_X_Position
        clc
        adc #$08
        lsr
        lsr
        lsr
        lsr
        clc
        adc V_CURWORLD
        sta V_CURWORLD
        lda $00CE               ; Player_Y_Position
        sec
        sbc #$18                ; centre, minus HUD offset
        bcs marioRow
        lda #$00
marioRow:
        lsr
        lsr
        lsr
        lsr
        cmp #$0D
        bcc marioRowOk
        lda #$0C
marioRowOk:
        sta V_CURROW
        lda V_CURWORLD
        and #$1F
        sta V_CURCOL
        jsr cellLevel
        lda Z_LEVEL
        sta V_MARIOTGT
        ; enemies, distance only
        lda #$01
        sta V_NORAY
        lda #$00
        sta V_ENEMYMAX
        sta V_ENEMYSLOT         ; enemy slot 0..5, dedicated:
                                ; cellLevel clobbers scratch vars,
                                ; a shared counter here looped
                                ; forever on the mushroom in
                                ; slot 5 at distance 4
enemyLoop:
        ldx V_ENEMYSLOT
        lda $000F,x             ; Enemy_Flag
        beq enemyNext
        lda $006E,x             ; Enemy_PageLoc
        asl
        asl
        asl
        asl
        sta V_CURWORLD
        lda $0087,x             ; Enemy_X_Position
        clc
        adc #$08
        lsr
        lsr
        lsr
        lsr
        clc
        adc V_CURWORLD
        sta V_CURWORLD
        lda $00CF,x             ; Enemy_Y_Position
        sec
        sbc #$18
        bcs enemyRow
        lda #$00
enemyRow:
        lsr
        lsr
        lsr
        lsr
        cmp #$0D
        bcc enemyRowOk
        lda #$0C
enemyRowOk:
        sta V_CURROW
        lda V_CURWORLD
        and #$1F
        sta V_CURCOL
        jsr cellLevel
        lda Z_LEVEL
        cmp V_ENEMYMAX
        bcc enemyNext
        sta V_ENEMYMAX
enemyNext:
        inc V_ENEMYSLOT
        lda V_ENEMYSLOT
        cmp #$06
        bcc enemyLoop
        lda V_ENEMYMAX
        sta V_ENEMYTGT
        lda #$00
        sta V_NORAY
        rts

; Smooth displayed sprite levels toward targets, queue palette
; record when they change, on entry, and periodically to reassert
; after stock palette writes (power-ups, area transitions).
updatePalettes:
        lda V_PALINIT
        bne smoothLevels
        lda #$01
        sta V_PALINIT
        sta V_PALPEND
        lda V_MARIOTGT
        sta V_MARIOLEV
        lda V_ENEMYTGT
        sta V_ENEMYLEV
        lda #$80
        sta V_PALTIMER
        jmp queuePalettes
smoothLevels:
        lda V_PHASE
        and #$03
        bne palTimer
        lda V_MARIOLEV
        cmp V_MARIOTGT
        beq enemySmooth
        bcc marioUp
        dec V_MARIOLEV
        jmp palChanged
marioUp:
        inc V_MARIOLEV
palChanged:
        lda #$01
        sta V_PALPEND
enemySmooth:
        lda V_ENEMYLEV
        cmp V_ENEMYTGT
        beq palTimer
        bcc enemyUp
        dec V_ENEMYLEV
        jmp palChanged2
enemyUp:
        inc V_ENEMYLEV
palChanged2:
        lda #$01
        sta V_PALPEND
palTimer:
        dec V_PALTIMER
        bne queuePalettes
        lda #$80
        sta V_PALTIMER
        lda #$01
        sta V_PALPEND
queuePalettes:
        lda V_PALPEND
        beq palDone
        lda $0773               ; VRAM_Buffer_AddrCtrl
        bne palDone
        lda $0300               ; buffer offset, need 20 bytes
        clc
        adc #$14
        cmp #$3F
        bcs palDone
        lda $0300
        clc
        adc #$01
        sta $00
        lda #$03
        adc #$00
        sta $01
        ldy #$00
        lda #$3F
        sta ($00),y
        iny
        lda #$10
        sta ($00),y
        iny
        lda #$10
        sta ($00),y
        iny
        ; palette 0: player, scaled by Mario level
        jsr playerPaletteOffset ; X = offset into playerPalettes
        lda #$04
        sta V_TMP
pal0Loop:
        lda playerPalettes,x
        sta ($00),y
        inx
        iny
        dec V_TMP
        bne pal0Loop
        ; palette 1: stock, fixtures and glowing items stay bright
        ldx #$00
pal1Loop:
        lda spritePal1,x
        sta ($00),y
        inx
        iny
        cpx #$04
        bcc pal1Loop
        ; palettes 2 and 3: enemies, scaled by enemy level
        lda V_ENEMYLEV
        asl
        asl
        asl                     ; level * 8
        tax
        lda #$08
        sta V_TMP
pal23Loop:
        lda enemyPalettes,x
        sta ($00),y
        inx
        iny
        dec V_TMP
        bne pal23Loop
        lda #$00
        sta ($00),y
        lda $0300
        clc
        adc #$13
        sta $0300
        lda #$00
        sta V_PALPEND
palDone:
        rts

; X = playerPalettes offset: character (Mario/Luigi/Fire) by level.
playerPaletteOffset:
        lda $0756               ; PlayerStatus: 2 is fiery
        cmp #$02
        bcs firePal
        lda $0753               ; CurrentPlayer: 1 is Luigi
        bne luigiPal
        lda #$00
        jmp palOffset
luigiPal:
        lda #$10
        jmp palOffset
firePal:
        lda #$20
palOffset:
        sta V_TMP2
        lda V_MARIOLEV
        asl
        asl
        clc
        adc V_TMP2
        tax
        rts

; Queue attribute row records for both nametables into VRAM_Buffer1.
queueAttributes:
        lda $0773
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
        lda $0300
        clc
        adc V_RECLEN
        cmp #$3D
        bcs queueDone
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
        sta ($00),y
        lda $0300
        clc
        adc V_RECLEN
        sta $0300
queueDone:
        rts

buildNtRecord:
        lda #$FF
        sta V_SPANSTART
        sta V_SPANEND
        lda #$00
        sta V_ATTRCOL
spanLoop:
        jsr attrColInWindow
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
        jsr attrColInWindow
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

attrColInWindow:
        lda V_NTPAGE
        asl
        asl
        asl
        asl
        sta V_TMP2
        lda V_ATTRCOL
        asl
        clc
        adc V_TMP2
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

packAttrByte:
        ldx V_CURI
        lda LEVELS,x
        sta V_PACK
        lda LEVELS+1,x
        asl
        asl
        ora V_PACK
        sta V_PACK
        lda LEVELS+20,x
        asl
        asl
        asl
        asl
        ora V_PACK
        sta V_PACK
        lda V_ATTRROW
        cmp #$07
        beq packDone
        lda LEVELS+21,x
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

; Draw up to two lamp fixtures, world-locked, hanging from the top
; brick row. Four 8x8 sprites each, OAM slots 24-31, palette 1
; (unscaled, fixtures glow). Hidden where the ceiling is absent.
drawFixtures:
        lda #$00
        sta V_FIXIDX
        sta V_FIXSLOT           ; 0 or 1 fixture drawn
        lda #$F8
        sta $0260
        sta $0264
        sta $0268
        sta $026C
        sta $0270
        sta $0274
        sta $0278
        sta $027C
fixLoop:
        lda V_FIXIDX
        cmp V_ACTCOUNT
        bcc fixCheckSlot
        jmp fixDone
fixCheckSlot:
        lda V_FIXSLOT
        cmp #$02
        bcc fixBody
        jmp fixDone
fixBody:
        ldx V_FIXIDX
        lda ACTCOL,x
        sec
        sbc V_LEFTWORLD
        sta V_DIFF              ; signed columns from left edge
        cmp #$FF
        beq fixVisible          ; one column off left, partly shown
        cmp #$11
        bcc fixCheckNeg         ; 17+ columns away, off right
        jmp fixNext
fixCheckNeg:
        lda V_DIFF
        bpl fixVisible
        jmp fixNext
fixVisible:
        ; ceiling present? block buffer row 0 at lamp ring column
        ldx V_FIXIDX
        lda ACTCOL,x
        and #$0F
        tay
        lda ACTCOL,x
        and #$10
        beq fixEven
        lda $05D0,y
        jmp fixCeil
fixEven:
        lda $0500,y
fixCeil:
        bne fixDraw             ; no ceiling, no fixture
        jmp fixNext
fixDraw:
        ; screen X of fixture left edge: diff*16 - fineX
        lda V_DIFF
        asl
        asl
        asl
        asl
        sec
        sbc V_FINEX
        sta V_TMP
        ; OAM offset: fixture 0 slots 28-31, fixture 1 slots 24-27
        lda V_FIXSLOT
        asl
        asl
        asl
        asl
        sta V_TMP2
        lda #$70
        sec
        sbc V_TMP2
        tax
        lda #47                 ; chain below ceiling row, shade hangs
        sta $0200,x
        sta $0204,x
        lda #55
        sta $0208,x
        sta $020C,x
        lda #$F2
        sta $0201,x
        lda #$F4
        sta $0205,x
        lda #$F3
        sta $0209,x
        lda #$F5
        sta $020D,x
        lda #$01                ; sprite palette 1, unscaled
        sta $0202,x
        sta $0206,x
        sta $020A,x
        sta $020E,x
        lda V_TMP
        sta $0203,x
        sta $020B,x
        clc
        adc #$08
        sta $0207,x
        sta $020F,x
        inc V_FIXSLOT
fixNext:
        inc V_FIXIDX
        jmp fixLoop
fixDone:
        rts

trampoline:
        lda #$06
        sta $8000
        lda #$00
        sta $8001
        lda #$10
        sta $2000
        jmp $8007

; --- Light tables -------------------------------------------------
; Entry: worldCol, row, radius, type. Row 1 is just under the top
; brick row. Radius is the Manhattan-ish reach of the glow.
; 1-2 hand-placed: entrance, then roughly every 26 metatiles
; (1.6 screens) so dim stretches sit between pools, adjusted at
; the lift shaft (no ceiling) and warp zone.
lights12:
.byte 7
.byte 8,1,10,0
.byte 34,1,10,0
.byte 60,1,10,0
.byte 86,1,10,0
.byte 112,1,10,0
.byte 130,1,10,0
.byte 166,1,11,0
; Other underground areas: generic spacing from the entrance.
lightsUnderground:
.byte 8
.byte 8,1,10,0
.byte 34,1,10,0
.byte 60,1,10,0
.byte 86,1,10,0
.byte 112,1,10,0
.byte 138,1,10,0
.byte 164,1,10,0
.byte 190,1,10,0

; --- Sprite palettes ----------------------------------------------
; Player palette 0 by character, levels 0..3. Hue preserved,
; brightness nibble drops as light falls. Backdrop byte is $0F.
playerPalettes:
; Mario
.byte $0F,$06,$17,$08
.byte $0F,$06,$17,$08
.byte $0F,$16,$17,$08
.byte $0F,$16,$27,$18
; Luigi
.byte $0F,$0A,$17,$09
.byte $0F,$1A,$17,$09
.byte $0F,$1A,$17,$19
.byte $0F,$30,$27,$19
; Fire
.byte $0F,$17,$07,$06
.byte $0F,$27,$17,$06
.byte $0F,$37,$17,$16
.byte $0F,$37,$27,$16
; Palette 1 stock underground, unscaled.
spritePal1:
.byte $0F,$1C,$36,$17
; Enemy palettes 2 and 3 by level 0..3.
enemyPalettes:
.byte $0F,$06,$10,$07,$0F,$0C,$1C,$0C
.byte $0F,$06,$20,$17,$0F,$0C,$2C,$1C
.byte $0F,$16,$20,$17,$0F,$0C,$3C,$1C
.byte $0F,$16,$30,$27,$0F,$0C,$3C,$1C
