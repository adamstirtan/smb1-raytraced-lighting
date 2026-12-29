#!/usr/bin/env python3
"""Build the MMC3 lighting-patched SMB1 ROM from Adam's base ROM.

The base ROM is never committed or distributed. This script reads it,
expands it to MMC3 (256KB PRG, 16KB CHR, 8KB PRG RAM), applies a
small set of binary patches with assertions on the original bytes,
adds original lighting code in an expansion bank, and writes:

  build/smb1-lighting-patched.nes   local playtest ROM (gitignored)
  patches/smb1-lighting.bps         BPS patch, safe to share: stock
                                    bytes are referenced as copies
                                    from the source, not embedded

Layout, PRG mode 0, 8KB banks:
  bank 0   stock $8000-$9FFF, patched (hook, palette, color rotation)
  bank 12  lighting bank: stage-2 reset at $8000, RAM code blob $8100
  bank 14  stock $A000-$BFFF (mapped by fixed init, R7)
  bank 30  stock $C000-$DFFF (fixed second-last)
  bank 31  stock $E000-$FFFF (fixed last), patched init stub + vectors
  others   duplicates of stock quarters as filler

Fixed init stub, split across two reclaimed spots in the last bank:
  $E392 ResidualMiscObjectCode, never executed: LDX #7, JMP $FFEA
  $FFEA BrickShatterEnvData, identical to BowserFlameEnvData at
        $FFCA, reference patched: bank register loop, JMP $8000
Register values are 2*X for X=7..0, which the expanded CHR layout
and bank placement are arranged to match. Reset vector points at
$E392. Stage-2 code in the lighting bank finishes setup, copies the
lighting code to PRG RAM $6000, maps stock quarter 0 back in, and
jumps to stock reset at $8000.
"""

import argparse
import binascii
import hashlib
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from asm6502 import assemble

EXPECTED_SHA256 = "0b3d9e1f01ed1668205bab34d6c82b0e281456e137352e4f36a9b2cfa3b66dea"

# Underground background palettes redefined as brightness ramp,
# darkest to brightest. Index 1 is the lightest tile color,
# index 2 mid, index 3 outline/accent, matching stock tile patterns.
# Keep in sync with PALETTE_RAMP in web/patcher.js, and with
# levels 0..2 of castleRamp in src/lighting.s (queued dynamically
# into lit castles; its level 3 matches the stock colour
# rotation output there instead, see lighting.s).
PALETTE_RAMP = [
    0x0F, 0x1C, 0x0C, 0x0F,   # ambient: dim but readable, mood
    0x0F, 0x2C, 0x1C, 0x0F,   # glow at the edge of a lamp pool
    0x0F, 0x30, 0x2C, 0x1C,   # lit
    0x0F, 0x38, 0x28, 0x17,   # bright, warm lamp pool
]

# Original ceiling lamp fixture, 16x16 across four 8x8 sprites,
# indices 0-3. Palette 1 colours: 1 cyan, 2 pale yellow, 3 brown.
LAMP_ART = [
    ".......33.......",
    ".......33.......",
    "....33333333....",
    "..333333333333..",
    ".33222222222233.",
    "3322222222222233",
    "3322222222222233",
    ".33222222222233.",
    "..333333333333..",
    "....22222222....",
    "................",
    ".....2....2.....",
    "................",
    "................",
    "................",
    "................",
]


def encode_tile(rows):
    # One 8x8 tile, rows of 8 characters, indices 0-3.
    out = bytearray()
    for plane in (0, 1):
        for row in rows:
            byte = 0
            for x, ch in enumerate(row):
                idx = 0 if ch == "." else int(ch)
                if (idx >> plane) & 1:
                    byte |= 1 << (7 - x)
            out.append(byte)
    return bytes(out)


def patch(prg, addr, expected, new, label, base=0x8000):
    off = addr - base
    actual = bytes(prg[off:off + len(expected)])
    if actual != bytes(expected):
        raise SystemExit(
            f"patch assertion failed at ${addr:04X} ({label}): "
            f"expected {bytes(expected).hex(' ')}, found {actual.hex(' ')}")
    prg[off:off + len(new)] = bytes(new)


def build(base):
    if len(base) != 40976:
        raise SystemExit(f"base ROM size {len(base)}, expected 40976")
    stock_prg = bytearray(base[16:16 + 32768])
    stock_chr = base[16 + 32768:16 + 32768 + 8192]
    quarters = [bytearray(stock_prg[i * 8192:(i + 1) * 8192]) for i in range(4)]

    # Assemble original code.
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(root, "src", "lighting.s")) as f:
        lighting_src = f.read()
    ram_code, labels = assemble(lighting_src, 0x6000)
    pages = (len(ram_code) + 255) // 256
    if labels["codeEnd"] > 0x6900:
        raise SystemExit(
            f"lighting code ends at ${labels['codeEnd']:04X}, "
            "overlapping state at $6900")
    if 0x100 + len(ram_code) > 8192:
        raise SystemExit(f"RAM blob {len(ram_code)} bytes overflows its bank")
    with open(os.path.join(root, "src", "stage2.s")) as f:
        stage2_src = f.read()
    stage2, _ = assemble(stage2_src, 0x8000, defines={"PAGES": pages, "TRAMPOLINE": labels["trampoline"]})
    print(f"lighting RAM code: {len(ram_code)} bytes ({pages} pages), "
          f"stage2: {len(stage2)} bytes")

    # --- patches to stock quarters ---
    q0, q3 = quarters[0], quarters[3]
    # Stock reset entry jumps to the fixed init stub. Real hardware
    # arrives via the reset vector; this also covers emulators that
    # start execution at $8000. The RAM trampoline re-enters stock
    # reset at $8007 after replicating the displaced instructions.
    patch(q0, 0x8000, [0x78, 0xD8, 0xA9], [0x4C, 0x92, 0xE3],
          "stock reset entry")
    # Per-frame hook: JSR OperModeExecutionTree -> JSR $6000 wrapper.
    patch(q0, 0x8175, [0x20, 0x12, 0x82], [0x20, 0x00, 0x60], "frame hook")
    # Underground palette stripe: replace 16 background palette bytes.
    patch(q0, 0x8CEC, [0x3F, 0x00, 0x20], [0x3F, 0x00, 0x20], "palette header")
    patch(q0, 0x8CEF,
          [0x0F, 0x29, 0x1A, 0x09, 0x0F, 0x3C, 0x1C, 0x0F,
           0x0F, 0x30, 0x21, 0x1C, 0x0F, 0x27, 0x17, 0x1C],
          PALETTE_RAMP, "underground palette ramp")
    # Color rotation: constant bright-ramp color, and underground base
    # palette 3 becomes the bright level, so rotation cannot fight it.
    patch(q0, 0x89C3, [0x27, 0x27, 0x27, 0x17, 0x07, 0x17],
          [PALETTE_RAMP[13]] * 6, "color rotate table")
    patch(q0, 0x89D9, [0x0F, 0x07, 0x17, 0x1C],
          PALETTE_RAMP[12:16], "color rotation underground base")
    # Brick shatter envelope reference -> identical Bowser flame data,
    # freeing $FFEA-$FFF9 in the fixed bank for the init stub.
    patch(q3, 0xF64A, [0xB9, 0xEA, 0xFF], [0xB9, 0xCA, 0xFF],
          "brick shatter envelope reference", base=0xE000)
    # Init stub part 1 in residual misc object code, plus RTI for IRQ.
    patch(q3, 0xE392,
          [0x8A, 0x18, 0x69, 0x0D, 0xAA, 0xA0, 0x1B, 0x4C, 0xA3, 0xE3],
          [0xA2, 0x07,              # LDX #$07
           0x4C, 0xEA, 0xFF,        # JMP $FFEA
           0x40,                    # RTI (IRQ vector target)
           0xEA, 0xEA, 0xEA, 0xEA],
          "init stub part 1", base=0xE000)
    # Init stub part 2: for X=7..0, select register X, write value 2X.
    # R7=14 stock $A000 quarter, R6=12 lighting bank, R5..R2 CHR
    # 1KB banks 10,8,6,4, R1=2 and R0=0 CHR 2KB banks.
    patch(q3, 0xFFEA,
          [0x15, 0x16, 0x16, 0x17, 0x17, 0x18, 0x19, 0x19,
           0x1A, 0x1A, 0x1C, 0x1D, 0x1D, 0x1E, 0x1E, 0x1F],
          [0x8E, 0x00, 0x80,        # loop: STX $8000
           0x8A,                    # TXA
           0x0A,                    # ASL
           0x8D, 0x01, 0x80,        # STA $8001
           0xCA,                    # DEX
           0x10, 0xF5,              # BPL loop
           0x4C, 0x00, 0x80,        # JMP $8000 (stage 2)
           0xEA, 0xEA],
          "init stub part 2", base=0xE000)
    # Vectors: NMI stock, RESET init stub, IRQ RTI stub.
    patch(q3, 0xFFFA, [0x82, 0x80, 0x00, 0x80, 0xF0, 0xFF],
          [0x82, 0x80, 0x92, 0xE3, 0x97, 0xE3], "vectors", base=0xE000)

    # --- PRG banks ---
    banks = [bytearray(quarters[i % 4]) for i in range(32)]
    banks[0] = q0
    banks[14] = bytearray(quarters[1])
    banks[30] = bytearray(quarters[2])
    banks[31] = q3
    lighting_bank = bytearray([0xFF] * 8192)
    lighting_bank[0:len(stage2)] = stage2
    lighting_bank[0x100:0x100 + len(ram_code)] = ram_code
    banks[12] = lighting_bank
    prg = b"".join(bytes(b) for b in banks)

    # --- CHR banks, 16 x 1KB ---
    # R0=0: banks 0,1 = stock CHR 0,1 (sprite tiles 0-127)
    # Stage 2 sets R1=12: banks 12,13 = copy of stock CHR 2,3
    # (sprite tiles 128-255) with custom lamp fixture tiles at $F2/$F4.
    # SMB uses 8x8 sprites, so each fixture is four sprites.
    # R2=4, R3=6, R4=8, R5=10: stock CHR 4,5,6,7 (background).
    chr_banks = [bytearray(stock_chr[(i % 8) * 1024:(i % 8 + 1) * 1024])
                 for i in range(16)]
    chr_banks[4] = bytearray(stock_chr[4 * 1024:5 * 1024])
    chr_banks[6] = bytearray(stock_chr[5 * 1024:6 * 1024])
    chr_banks[8] = bytearray(stock_chr[6 * 1024:7 * 1024])
    chr_banks[10] = bytearray(stock_chr[7 * 1024:8 * 1024])
    sprite_hi = bytearray(stock_chr[2 * 1024:4 * 1024])
    for tile, half, top in ((0xF2, 0, 0), (0xF4, 8, 0),
                            (0xF3, 0, 8), (0xF5, 8, 8)):
        tile_off = (tile - 0x80) * 16
        rows = [row[half:half + 8] for row in LAMP_ART[top:top + 8]]
        sprite_hi[tile_off:tile_off + 16] = encode_tile(rows)
    chr_banks[12] = sprite_hi[:1024]
    chr_banks[13] = sprite_hi[1024:]
    chr_rom = b"".join(bytes(b) for b in chr_banks)

    # NES 2.0 header: 256KB PRG, 16KB CHR, mapper 4, vertical
    # mirroring, battery bit set so emulators map the 8KB PRG RAM, NTSC.
    header = bytes([0x4E, 0x45, 0x53, 0x1A, 16, 2, 0x43, 0x08,
                    0x00, 0x00, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00])
    return header + prg + chr_rom


# --- BPS patch encoding (source-copy based, no embedded stock data) ---

def bps_varint(n):
    out = bytearray()
    while True:
        x = n & 0x7F
        n >>= 7
        if n == 0:
            out.append(0x80 | x)
            return bytes(out)
        out.append(x)
        n -= 1


def bps_encode(source, target):
    # Index source 16-byte chunks for match finding.
    index = {}
    for i in range(len(source) - 16):
        index.setdefault(source[i:i + 16], []).append(i)
    actions = bytearray()
    pos = 0
    literal_start = 0
    source_rel = 0

    def flush_literal(end):
        if end > literal_start:
            length = end - literal_start
            actions.extend(bps_varint(((length - 1) << 2) | 1))
            actions.extend(target[literal_start:end])

    while pos < len(target):
        best_len = 0
        best_src = None
        if pos + 16 <= len(target):
            for cand in index.get(target[pos:pos + 16], [])[:64]:
                length = 16
                while (pos + length < len(target)
                       and cand + length < len(source)
                       and target[pos + length] == source[cand + length]):
                    length += 1
                if length > best_len:
                    best_len = length
                    best_src = cand
        if best_len >= 24:
            flush_literal(pos)
            actions.extend(bps_varint(((best_len - 1) << 2) | 2))
            delta = best_src - source_rel
            actions.extend(bps_varint((abs(delta) << 1) | (1 if delta < 0 else 0)))
            source_rel = best_src + best_len
            pos += best_len
            literal_start = pos
        else:
            pos += 1
    flush_literal(len(target))

    patch = bytearray(b"BPS1")
    patch += bps_varint(len(source))
    patch += bps_varint(len(target))
    patch += bps_varint(0)
    patch += actions
    patch += binascii.crc32(source).to_bytes(4, "little")
    patch += binascii.crc32(target).to_bytes(4, "little")
    patch += binascii.crc32(bytes(patch)).to_bytes(4, "little")
    return bytes(patch)


def bps_apply(source, patch):
    assert patch[:4] == b"BPS1"
    pos = 4

    def read_varint():
        nonlocal pos
        result = 0
        shift = 1
        while True:
            x = patch[pos]
            pos += 1
            result += (x & 0x7F) * shift
            if x & 0x80:
                return result
            shift <<= 7
            result += shift

    src_size = read_varint()
    tgt_size = read_varint()
    meta = read_varint()
    pos += meta
    assert src_size == len(source)
    out = bytearray()
    source_rel = 0
    target_rel = 0
    end = len(patch) - 12
    while pos < end:
        action = read_varint()
        mode = action & 3
        length = (action >> 2) + 1
        if mode == 0:
            out += source[len(out):len(out) + length]
        elif mode == 1:
            out += patch[pos:pos + length]
            pos += length
        elif mode == 2:
            delta = read_varint()
            source_rel += (-(delta >> 1)) if delta & 1 else (delta >> 1)
            out += source[source_rel:source_rel + length]
            source_rel += length
        else:
            delta = read_varint()
            target_rel += (-(delta >> 1)) if delta & 1 else (delta >> 1)
            for _ in range(length):
                out.append(out[target_rel])
                target_rel += 1
    assert len(out) == tgt_size, (len(out), tgt_size)
    return bytes(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("base_rom")
    ap.add_argument("--out", default="build/smb1-lighting-patched.nes")
    ap.add_argument("--patch-out", default="patches/smb1-lighting.bps")
    ap.add_argument("--force", action="store_true",
                    help="build even if base ROM hash differs")
    args = ap.parse_args()

    with open(args.base_rom, "rb") as f:
        base = f.read()
    digest = hashlib.sha256(base).hexdigest()
    if digest != EXPECTED_SHA256 and not args.force:
        raise SystemExit(
            f"base ROM hash {digest} does not match the targeted "
            f"{EXPECTED_SHA256}. Use --force only if you know the "
            "patch sites still match; assertions will still run.")
    target = build(base)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "wb") as f:
        f.write(target)
    print(f"patched ROM: {args.out} ({len(target)} bytes, local only)")

    patch = bps_encode(base, target)
    assert bps_apply(base, patch) == target, "BPS round trip failed"
    os.makedirs(os.path.dirname(args.patch_out), exist_ok=True)
    with open(args.patch_out, "wb") as f:
        f.write(patch)
    print(f"BPS patch: {args.patch_out} ({len(patch)} bytes, round trip verified)")


if __name__ == "__main__":
    main()
