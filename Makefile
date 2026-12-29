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

# Refresh the committed browser-playtest demo ROM from a fresh build.
# web/demo.nes is original code and art, the one .nes allowed in git.
web-demo: build/smb-lighting-demo.nes
	cp build/smb-lighting-demo.nes web/demo.nes

clean:
	rm -f build/demo.o build/chr.bin build/smb-lighting-demo.nes

.PHONY: all clean web-demo
