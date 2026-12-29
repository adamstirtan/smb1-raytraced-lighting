# Build the original lighting demo ROM. Requires cc65 (ca65, ld65) and python3.
# Output is a demo ROM with original art only. It is not a patched SMB1 ROM
# and build outputs are gitignored.

CA65 ?= ca65
LD65 ?= ld65
PYTHON ?= python3

all: build/smb-lighting-demo.nes

src/generated.inc build/chr.bin: tools/gen_assets.py
	$(PYTHON) tools/gen_assets.py

build/demo.o: src/demo.s src/generated.inc build/chr.bin
	$(CA65) -o $@ src/demo.s

build/smb-lighting-demo.nes: build/demo.o src/nes.cfg
	$(LD65) -C src/nes.cfg -o $@ build/demo.o


# Assembled lighting engine for the web editor patcher. Regenerate
# after changing src/lighting.s or src/stage2.s.
web/engine-blob.js: src/lighting.s src/stage2.s tools/gen_engine_blob.py tools/asm6502.py
	$(PYTHON) tools/gen_engine_blob.py

engine-blob: web/engine-blob.js

clean:
	rm -f build/demo.o build/chr.bin build/smb-lighting-demo.nes

.PHONY: all clean engine-blob
