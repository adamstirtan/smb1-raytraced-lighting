#!/usr/bin/env python3
"""Generate original CHR tiles, scene grid, sine table, and text data for the
NES lighting demo. All artwork here is original placeholder art drawn in code.
Outputs build/chr.bin and src/generated.inc. No Nintendo assets.
"""
import math
import os

ROOT = os.path.join(os.path.dirname(__file__), "..")
BUILD = os.path.join(ROOT, "build")
SRC = os.path.join(ROOT, "src")
os.makedirs(BUILD, exist_ok=True)

# Scene grid: 16x13 metatiles. # solid, = platform, X breakable, o coin, . empty
SCENE = [
    "################",
    "#..............#",
    "#..====....==..#",
    "#..............#",
    "#.....##.##....#",
    "#..#........#..#",
    "#..#........#..#",
    "#..#........#..#",
    "#..#####X#####.#",
    "#..............#",
    "#....o....o....#",
    "#..====....==..#",
    "################",
]
assert all(len(r) == 16 for r in SCENE) and len(SCENE) == 13
CELL = {".": 0, "#": 1, "=": 2, "X": 3, "o": 4}
grid = [CELL[c] for row in SCENE for c in row]
break_idx = grid.index(3)
break_x, break_y = break_idx % 16, break_idx // 16

# 8x8 tiles, pixel values 0-3. Tile index map:
# 0 empty, 1 brick, 2 platform, 3 breakable, 4 coin, 5.. text glyphs
def tile(rows):
    assert len(rows) == 8 and all(len(r) == 8 for r in rows)
    lo, hi = [], []
    for r in rows:
        l = h = 0
        for ch in r:
            v = int(ch)
            l = (l << 1) | (v & 1)
            h = (h << 1) | ((v >> 1) & 1)
        lo.append(l); hi.append(h)
    return bytes(lo + hi)

TILES = {
    0: tile(["00000000","00000000","00000000","00000000",
             "00000000","00010000","00000000","00000000"]),
    1: tile(["11111111","12222221","12333321","12222221",
             "11111111","22221222","23331232","22221222"]),
    2: tile(["33333333","22222222","21111112","00000000",
             "00000000","00000000","00000000","00000000"]),
    3: tile(["11111111","13333331","13100131","13011031",
             "13011031","13100131","13333331","11111111"]),
    4: tile(["00033000","00322300","03222230","03233230",
             "03233230","03222230","00322300","00033000"]),
}

# Tiny original 5x7-ish glyphs squeezed into 8x8, value 3 on 0.
GLYPHS = {
    "A": ["00111000","01000100","01000100","01111100","01000100","01000100","01000100","00000000"],
    "B": ["01111000","01000100","01000100","01111000","01000100","01000100","01111000","00000000"],
    "C": ["00111000","01000100","01000000","01000000","01000000","01000100","00111000","00000000"],
    "E": ["01111100","01000000","01000000","01111000","01000000","01000000","01111100","00000000"],
    "G": ["00111000","01000100","01000000","01001110","01000100","01000100","00111000","00000000"],
    "H": ["01000100","01000100","01000100","01111100","01000100","01000100","01000100","00000000"],
    "I": ["00111000","00000000","00000000","00000000","00000000","00000000","00111000","00000000"],
    "K": ["01000100","01001000","01010000","01100000","01010000","01001000","01000100","00000000"],
    "L": ["01000000","01000000","01000000","01000000","01000000","01000000","01111100","00000000"],
    "M": ["01000100","01101100","01010100","01000100","01000100","01000100","01000100","00000000"],
    "N": ["01000100","01100100","01010100","01001100","01000100","01000100","01000100","00000000"],
    "P": ["01111000","01000100","01000100","01111000","01000000","01000000","01000000","00000000"],
    "R": ["01111000","01000100","01000100","01111000","01010000","01001000","01000100","00000000"],
    "S": ["00111100","01000000","01000000","00111000","00000100","00000100","01111000","00000000"],
    "T": ["01111100","00000000","00000000","00000000","00000000","00000000","00000000","00000000"],
    "W": ["01000100","01000100","01000100","01000100","01010100","01101100","01000100","00000000"],
    " ": ["00000000"] * 8,
    ":": ["00000000","00000000","00000000","00000000","00000000","00000000","00000000","00000000"],
}
TEXT = "B:BREAK  SWINGING LAMP"
glyph_index = {}
next_tile = 5
for ch in sorted(set(TEXT)):
    glyph_index[ch] = next_tile
    rows = [r.replace("1", "3") for r in GLYPHS[ch]]
    TILES[next_tile] = tile(rows)
    next_tile += 1
text_tiles = [glyph_index[c] for c in TEXT]

# Sprite tiles live in second pattern table (tile 0 = CHR offset $1000).
SPRITES = {
    0: tile(["00011000","00111100","01111110","11111111",   # lamp top-left-ish
             "11133211","11132211","01122210","00111100"]),
    1: tile(["00011000","00011000","00011000","00011000",   # chain
             "00011000","00011000","00011000","00011000"]),
    2: tile(["00111100","01111110","11111111","11011011",   # explorer head
             "11111111","01111110","00111100","00011000"]),
    3: tile(["00011000","01111110","11111111","10111101",   # explorer body
             "10111101","00111100","00100100","01100110"]),
}

chr_data = bytearray(8192)
for idx, data in TILES.items():
    chr_data[idx * 16:(idx + 1) * 16] = data
for idx, data in SPRITES.items():
    off = 0x1000 + idx * 16
    chr_data[off:off + 16] = data
with open(os.path.join(BUILD, "chr.bin"), "wb") as f:
    f.write(chr_data)

# Lamp swing: pixel X 56..184, sine, 128-entry table
sine = [int(round(120 + 64 * math.sin(2 * math.pi * i / 128))) for i in range(128)]

def byte_lines(name, values, per=16):
    out = [f"{name}:"]
    for i in range(0, len(values), per):
        out.append("  .byte " + ",".join(f"${v:02X}" for v in values[i:i + per]))
    return "\n".join(out)

# Fixed-point ray increments: index (delta+16)*16 + (steps-1),
# value round(delta*16/steps) as signed byte, for DDA grid ray walk.
inc_table = []
for delta in range(-16, 17):
    for steps in range(1, 17):
        v = int(round(delta * 16 / steps))
        inc_table.append(v & 0xFF)

with open(os.path.join(SRC, "generated.inc"), "w") as f:
    f.write("; Generated by tools/gen_assets.py. Original placeholder art and scene.\n")
    f.write(f"BREAK_X = {break_x}\nBREAK_Y = {break_y}\n")
    f.write(f"TEXT_LEN = {len(text_tiles)}\n")
    f.write(byte_lines("SceneGrid", grid) + "\n")
    f.write(byte_lines("SineTable", sine) + "\n")
    f.write(byte_lines("TextTiles", text_tiles) + "\n")
    f.write(byte_lines("IncTable", inc_table) + "\n")
print(f"chr.bin 8192 bytes, breakable at ({break_x},{break_y}), text {len(text_tiles)} tiles")
