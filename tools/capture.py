#!/usr/bin/env python3
"""Capture demo screenshots with nes-py (headless). B button is action bit 2.
Requires: pip install nes-py pillow. Screenshots are for local review and
are not committed to the repo by default.
"""
from nes_py import NESEnv
from PIL import Image
import os, sys

rom = sys.argv[1] if len(sys.argv) > 1 else "build/smb-lighting-demo.nes"
out = sys.argv[2] if len(sys.argv) > 2 else "/tmp/smb-lighting-shots"
os.makedirs(out, exist_ok=True)
env = NESEnv(rom)
env.reset()

def shot(name):
    im = Image.fromarray(env.screen).resize((512, 480), Image.NEAREST)
    im.save(os.path.join(out, name + ".jpg"), quality=92)
    print(name, "screen sum", int(env.screen.sum()))

for f in range(1, 401):
    env.step(2 if 300 <= f < 312 else 0)  # hold B to break block
    if f == 80: shot("lamp-right")
    if f == 208: shot("lamp-left")
    if f == 390: shot("block-broken")
print("blockBroken RAM:", int(env.ram[9]))
