; Original stage-2 reset code for the SMB1 MMC3 conversion.
; Assembled at $8000 in the lighting bank (PRG bank 12), which the
; fixed-bank init stub maps into $8000-$9FFF before jumping here.
; The lighting code blob sits at $8100 in the same bank and is copied
; to PRG RAM at $6000, where it runs every frame. Then the stock
; first quarter is mapped back in and control goes to stock reset.
;
; PAGES and TRAMPOLINE are supplied by the build script.

stage2:
        sei
        cld
        lda #$00
        sta $2000               ; NMI off while we set up
        sta $2001               ; rendering off
        sta $A000               ; MMC3 mirroring: vertical
        sta $E000               ; MMC3 IRQ disable
        lda #$80
        sta $A001               ; PRG RAM enable, writable
        lda #$01
        sta $8000               ; select CHR register R1
        lda #12
        sta $8001               ; sprite tiles 128-255 from CHR banks 12-13,
                                ; a copy of stock with custom lamp tiles
        ; copy RAM code blob $8100 -> $6000
        lda #$00
        sta $00
        sta $02
        lda #$81
        sta $01
        lda #$60
        sta $03
        ldx #PAGES
copyPage:
        ldy #$00
copyByte:
        lda ($00),y
        sta ($02),y
        iny
        bne copyByte
        inc $01
        inc $03
        dex
        bne copyPage
        ; clear lighting state $6900-$6AFF (code ends below $6900,
        ; palettes and light tables sit at $6B00 and must survive)
        lda #$00
        sta $02
        lda #$69
        sta $03
        ldx #$02
clearPage:
        ldy #$00
        lda #$00
clearByte:
        sta ($02),y
        iny
        bne clearByte
        inc $03
        dex
        bne clearPage
        ; hand off to the RAM trampoline, which maps stock quarter 0
        ; back into $8000 and enters stock reset
        jmp TRAMPOLINE
