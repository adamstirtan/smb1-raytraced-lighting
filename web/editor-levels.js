"use strict";

// Level extraction for the SMB1 light editor.
//
// No Nintendo data is bundled here. Everything level-shaped is read at
// runtime from the ROM bytes the user already opened in the page:
//
//   * The metatile grid is produced by running the game's own area
//     parser (LoadAreaPointer, then InitializeArea, then one
//     AreaParserCore call per column, with IncrementColumnPos between
//     columns) on a small original 6502 core below, in a sandbox with
//     2 KB of RAM and the supplied PRG mapped at $8000-$FFFF. That is
//     the same column stream the game itself decodes while scrolling,
//     so terrain, scenery, pipes, blocks, lava and ceilings come out
//     exactly as the block buffers would hold them, for every area,
//     without reimplementing forty-odd object decoders (and without
//     embedding any extracted level tables).
//   * Metatile graphics (which four 8x8 tiles, which palette group)
//     are read through the pointer table the renderer itself uses
//     (MetatileGraphics_Low/High at $8B08/$8B0C), so no tile table is
//     embedded either.
//   * Area palettes are parsed from the VRAM stripe lists the game
//     loads per area type.
//   * Enemy markers are decoded from the enemy object stream, whose
//     two-byte record format is simple enough to read directly.
//
// The only constants below are routine/table addresses and format
// facts (the same kind of addresses already recorded in
// docs/smb-integration-notes.md). They assume the stock PRG layout:
// mapper 0, or this repo's patched MMC3 build, whose stock quarters
// sit in banks 0, 14, 30 and 31 (see tools/build_patched.py). A ROM
// whose bytes at the parser entry points do not look like the
// expected instructions is rejected instead of silently misparsed.
//
// Browser: exposes window.SMBLevels. Node: module.exports, so
// tools/test-editor-levels.js can exercise the same file headlessly.

(function (global) {

// --- format constants -------------------------------------------------

const ROWS = 13;

// Routine entry points in the stock PRG (CPU addresses).
const ADDR = {
  loadAreaPointer: 0x9c03,   // WorldNumber/AreaNumber -> AreaPointer, AreaType
  initializeArea: 0x8fe4,    // clears parser state, resolves data pointers, header
  areaParserCore: 0x93fc,    // decode one column into MetatileBuffer
  incrementColumnPos: 0x92db,
  metatileGraphicsLow: 0x8b08,
  metatileGraphicsHigh: 0x8b0c,
  // VRAM stripe lists holding the 32-byte palette per area type
  // (water, ground, underground, castle).
  areaPaletteStripes: [0x8ca4, 0x8cc8, 0x8cec, 0x8d10],
};

// RAM locations the parser setup reads or writes.
const RAM = {
  areaDataPtr: 0x00e7,       // zero page, little endian
  enemyDataPtr: 0x00e9,
  metatileBuffer: 0x06a1,    // 13 bytes, one decoded column
  playerEntranceCtrl: 0x0710,
  gameTimerSetting: 0x0715,
  currentPageLoc: 0x0725,
  currentColumnPos: 0x0726,
  terrainControl: 0x0727,
  backloadingFlag: 0x0728,
  areaObjectPageLoc: 0x072a,
  areaDataOffset: 0x072c,
  areaObjectLength: 0x0730,  // three length counters, $0730-$0732
  foregroundScenery: 0x0741,
  backgroundScenery: 0x0742,
  cloudTypeOverride: 0x0743,
  backgroundColorCtrl: 0x0744,
  areaType: 0x074e,
  areaPointer: 0x0750,
  entrancePage: 0x0751,
  altEntranceControl: 0x0752,
  levelNumber: 0x075c,
  worldNumber: 0x075f,
  areaNumber: 0x0760,
};

const AREA_TYPE_NAMES = ["water", "ground", "underground", "castle"];

// Worlds whose level 2 is preceded by a short pipe-intro area in the
// area list, shifting levels 2-4 by one AreaNumber. (1-1, intro,
// 1-2, 1-3, 1-4.) Everywhere else AreaNumber is simply level - 1.
const INTRO_WORLDS = new Set([1, 2, 4, 7]);

function areaNumberFor(world, level) {
  return (level - 1) + (level >= 2 && INTRO_WORLDS.has(world) ? 1 : 0);
}

const LEVELS = [];
for (let world = 1; world <= 8; world++) {
  for (let level = 1; level <= 4; level++) {
    LEVELS.push({
      id: world + "-" + level,
      world,
      level,
      areaNumber: areaNumberFor(world, level),
    });
  }
}

// The areas the light editor cares about: the two main underground
// areas (the other x-2 levels are water or ground) and every castle.
const EDITOR_LEVELS = [
  { id: "1-2", kind: "underground" },
  { id: "4-2", kind: "underground" },
  { id: "1-4", kind: "castle" },
  { id: "2-4", kind: "castle" },
  { id: "3-4", kind: "castle" },
  { id: "4-4", kind: "castle" },
  { id: "5-4", kind: "castle" },
  { id: "6-4", kind: "castle" },
  { id: "7-4", kind: "castle" },
  { id: "8-4", kind: "castle" },
].map((e) => {
  const world = Number(e.id[0]);
  const level = Number(e.id[2]);
  return { ...e, world, level, areaNumber: areaNumberFor(world, level) };
});

// --- ROM container ----------------------------------------------------

function parseRom(romBytes) {
  const bytes = romBytes instanceof Uint8Array
    ? romBytes
    : new Uint8Array(romBytes);
  if (bytes.length < 16 ||
      bytes[0] !== 0x4e || bytes[1] !== 0x45 ||
      bytes[2] !== 0x53 || bytes[3] !== 0x1a) {
    throw new Error("not an iNES ROM (missing NES header)");
  }
  const prgBytes = bytes[4] * 16384;
  const chrBytes = bytes[5] * 8192;
  const mapper = (bytes[6] >> 4) | (bytes[7] & 0xf0);
  if (bytes.length < 16 + prgBytes + chrBytes) {
    throw new Error("ROM file is truncated for its header sizes");
  }

  // File offset of each 8 KB stock quarter ($8000, $A000, $C000,
  // $E000). Stock mapper 0 is contiguous; this repo's patched MMC3
  // build keeps the quarters in banks 0, 14, 30, 31.
  let quarters;
  if (mapper === 0 && prgBytes === 32768) {
    quarters = [0, 1, 2, 3].map((i) => 16 + i * 8192);
  } else if (mapper === 4 && prgBytes >= 32 * 8192) {
    quarters = [0, 14, 30, 31].map((bank) => 16 + bank * 8192);
  } else {
    throw new Error(
      "unsupported ROM layout: mapper " + mapper + ", PRG " + prgBytes +
      " bytes (want stock mapper 0 or the patched MMC3 build)");
  }

  const rom = {
    bytes,
    mapper,
    prgBytes,
    chrBytes,
    chrOffset: 16 + prgBytes,
    quarters,
    // Read a byte by CPU address in $8000-$FFFF.
    prgByte(cpuAddr) {
      const q = (cpuAddr - 0x8000) >> 13;
      return bytes[quarters[q] + (cpuAddr & 0x1fff)];
    },
    prgWord(cpuAddr) {
      return rom.prgByte(cpuAddr) | (rom.prgByte(cpuAddr + 1) << 8);
    },
  };

  // Sanity: the parser entry points must hold the expected first
  // instructions, otherwise the quarter mapping is wrong for this ROM
  // and running the parser would produce garbage.
  const expect = [
    [ADDR.loadAreaPointer, 0x20],    // JSR FindAreaPointer
    [ADDR.initializeArea, 0xa0],     // LDY #$4B
    [ADDR.areaParserCore, 0xad],     // LDA BackloadingFlag
    [ADDR.incrementColumnPos, 0xee], // INC CurrentColumnPos
  ];
  for (const [addr, opcode] of expect) {
    if (rom.prgByte(addr) !== opcode) {
      throw new Error(
        "ROM does not have the expected stock parser layout at $" +
        addr.toString(16) + " (mapper " + mapper + ")");
    }
  }
  return rom;
}

// --- a small 6502 core --------------------------------------------------
//
// Official opcodes only, enough to run the parser routines. Memory is
// 2 KB RAM mirrored through $1FFF, PRG read-only at $8000-$FFFF, and
// everything else (PPU/APU registers) reads as $00 and ignores
// writes; the parser never polls hardware. Decimal mode arithmetic
// is not implemented (the NES CPU has no decimal mode anyway).

class Cpu {
  constructor(rom) {
    this.rom = rom;
    this.ram = new Uint8Array(2048);
    this.a = 0; this.x = 0; this.y = 0;
    this.sp = 0xfd;
    this.pc = 0;
    this.n = false; this.v = false; this.d = false;
    this.i = true; this.z = false; this.c = false;
  }

  read(addr) {
    addr &= 0xffff;
    if (addr < 0x2000) return this.ram[addr & 0x7ff];
    if (addr >= 0x8000) return this.rom.prgByte(addr);
    return 0;
  }

  write(addr, value) {
    addr &= 0xffff;
    if (addr < 0x2000) this.ram[addr & 0x7ff] = value & 0xff;
  }

  push(value) {
    this.ram[0x100 + this.sp] = value & 0xff;
    this.sp = (this.sp - 1) & 0xff;
  }

  pull() {
    this.sp = (this.sp + 1) & 0xff;
    return this.ram[0x100 + this.sp];
  }

  setNZ(value) {
    this.z = (value & 0xff) === 0;
    this.n = (value & 0x80) !== 0;
    return value & 0xff;
  }

  // Run a subroutine to its RTS. A sentinel return address marks the
  // top-level return; a step cap turns a wedged parser (bad ROM,
  // bad area pointer) into an error instead of a hung page.
  call(addr, maxSteps = 400000) {
    const sentinel = 0xfffe;
    this.push((sentinel - 1) >> 8);
    this.push((sentinel - 1) & 0xff);
    this.pc = addr;
    for (let step = 0; step < maxSteps; step++) {
      if (this.pc === sentinel) return;
      this.step();
    }
    throw new Error("parser subroutine at $" + addr.toString(16) +
      " did not return within " + maxSteps + " instructions");
  }

  fetch() {
    const value = this.read(this.pc);
    this.pc = (this.pc + 1) & 0xffff;
    return value;
  }

  fetchWord() {
    const lo = this.fetch();
    return lo | (this.fetch() << 8);
  }

  // Resolve an addressing mode to an effective address. Returns null
  // for accumulator mode (operand is A itself).
  address(mode) {
    switch (mode) {
      case "imm": { const a = this.pc; this.pc = (this.pc + 1) & 0xffff; return a; }
      case "zp": return this.fetch();
      case "zpx": return (this.fetch() + this.x) & 0xff;
      case "zpy": return (this.fetch() + this.y) & 0xff;
      case "abs": return this.fetchWord();
      case "absx": return (this.fetchWord() + this.x) & 0xffff;
      case "absy": return (this.fetchWord() + this.y) & 0xffff;
      case "izx": {
        const zp = (this.fetch() + this.x) & 0xff;
        return this.ram[zp] | (this.ram[(zp + 1) & 0xff] << 8);
      }
      case "izy": {
        const zp = this.fetch();
        const base = this.ram[zp] | (this.ram[(zp + 1) & 0xff] << 8);
        return (base + this.y) & 0xffff;
      }
      case "ind": {
        const ptr = this.fetchWord();
        // Original 6502 page-wrap bug, kept for fidelity.
        const hi = (ptr & 0xff00) | ((ptr + 1) & 0xff);
        return this.read(ptr) | (this.read(hi) << 8);
      }
      case "acc": return null;
      default: throw new Error("bad addressing mode " + mode);
    }
  }

  compare(reg, value) {
    const diff = (reg - value) & 0xff;
    this.c = reg >= value;
    this.setNZ(diff);
  }

  adc(value) {
    const sum = this.a + value + (this.c ? 1 : 0);
    this.v = ((this.a ^ sum) & (value ^ sum) & 0x80) !== 0;
    this.c = sum > 0xff;
    this.a = this.setNZ(sum);
  }

  branch(condition) {
    const offset = this.fetch();
    if (condition) {
      this.pc = (this.pc + (offset < 0x80 ? offset : offset - 0x100)) & 0xffff;
    }
  }

  step() {
    const opcode = this.fetch();
    const aaa = opcode >> 5;
    const bbb = (opcode >> 2) & 7;
    const cc = opcode & 3;

    // Single-byte and special instructions first.
    switch (opcode) {
      case 0x00: throw new Error("BRK executed in parser at $" +
        ((this.pc - 1) & 0xffff).toString(16));
      case 0x08: this.push(this.status() | 0x30); return;
      case 0x18: this.c = false; return;
      case 0x28: this.setStatus(this.pull()); return;
      case 0x38: this.c = true; return;
      case 0x40: // RTI
        this.setStatus(this.pull());
        this.pc = this.pull() | (this.pull() << 8);
        return;
      case 0x48: this.push(this.a); return;
      case 0x58: this.i = false; return;
      case 0x60: this.pc = ((this.pull() | (this.pull() << 8)) + 1) & 0xffff; return;
      case 0x68: this.a = this.setNZ(this.pull()); return;
      case 0x78: this.i = true; return;
      case 0x88: this.y = this.setNZ(this.y - 1); return;
      case 0x8a: this.a = this.setNZ(this.x); return;
      case 0x98: this.a = this.setNZ(this.y); return;
      case 0x9a: this.sp = this.x; return;
      case 0xa8: this.y = this.setNZ(this.a); return;
      case 0xaa: this.x = this.setNZ(this.a); return;
      case 0xb8: this.v = false; return;
      case 0xba: this.x = this.setNZ(this.sp); return;
      case 0xc8: this.y = this.setNZ(this.y + 1); return;
      case 0xca: this.x = this.setNZ(this.x - 1); return;
      case 0xd8: this.d = false; return;
      case 0xe8: this.x = this.setNZ(this.x + 1); return;
      case 0xea: return;
      case 0xf8: this.d = true; return;
      // Branches: bbb selects the flag, aaa bit 0 the sense. The
      // eight branch opcodes are xxy10000.
      case 0x10: this.branch(!this.n); return;
      case 0x30: this.branch(this.n); return;
      case 0x50: this.branch(!this.v); return;
      case 0x70: this.branch(this.v); return;
      case 0x90: this.branch(!this.c); return;
      case 0xb0: this.branch(this.c); return;
      case 0xd0: this.branch(!this.z); return;
      case 0xf0: this.branch(this.z); return;
      case 0x20: { // JSR
        const target = this.fetchWord();
        const ret = (this.pc - 1) & 0xffff;
        this.push(ret >> 8); this.push(ret & 0xff);
        this.pc = target;
        return;
      }
      case 0x4c: this.pc = this.address("abs"); return;
      case 0x6c: this.pc = this.address("ind"); return;
      case 0x24: case 0x2c: { // BIT zp/abs
        const value = this.read(this.address(opcode === 0x24 ? "zp" : "abs"));
        this.z = (this.a & value) === 0;
        this.n = (value & 0x80) !== 0;
        this.v = (value & 0x40) !== 0;
        return;
      }
    }

    if (cc === 1) {
      // ALU group: ORA AND EOR ADC STA LDA CMP SBC
      const modes = ["izx", "zp", "imm", "abs", "izy", "zpx", "absy", "absx"];
      const addr = this.address(modes[bbb]);
      if (aaa === 4) { this.write(addr, this.a); return; } // STA
      const value = this.read(addr);
      switch (aaa) {
        case 0: this.a = this.setNZ(this.a | value); return;
        case 1: this.a = this.setNZ(this.a & value); return;
        case 2: this.a = this.setNZ(this.a ^ value); return;
        case 3: this.adc(value); return;
        case 5: this.a = this.setNZ(value); return;
        case 6: this.compare(this.a, value); return;
        case 7: this.adc(value ^ 0xff); return; // SBC
      }
    }

    if (cc === 2) {
      // Shift / X-register group: ASL ROL LSR ROR STX LDX DEC INC
      if (aaa === 5 && bbb === 0) { // LDX #imm
        this.x = this.setNZ(this.fetch());
        return;
      }
      const modes = [null, "zp", "acc", "abs", null, "zpx", null, "absx"];
      let mode = modes[bbb];
      // STX/LDX index with Y instead of X.
      if ((aaa === 4 || aaa === 5) && mode === "zpx") mode = "zpy";
      if ((aaa === 4 || aaa === 5) && mode === "absx") mode = "absy";
      if (!mode) throw new Error("illegal opcode $" + opcode.toString(16));
      const addr = this.address(mode);
      const get = () => (addr === null ? this.a : this.read(addr));
      const put = (value) => {
        value = this.setNZ(value);
        if (addr === null) this.a = value; else this.write(addr, value);
      };
      switch (aaa) {
        case 0: { const v = get(); this.c = (v & 0x80) !== 0; put(v << 1); return; }
        case 1: { const v = get(); const c = this.c; this.c = (v & 0x80) !== 0;
                  put((v << 1) | (c ? 1 : 0)); return; }
        case 2: { const v = get(); this.c = (v & 1) !== 0; put(v >> 1); return; }
        case 3: { const v = get(); const c = this.c; this.c = (v & 1) !== 0;
                  put((v >> 1) | (c ? 0x80 : 0)); return; }
        case 4: this.write(addr, this.x); return; // STX
        case 5: this.x = this.setNZ(get()); return; // LDX
        case 6: put(get() - 1); return; // DEC
        case 7: put(get() + 1); return; // INC
      }
    }

    if (cc === 0) {
      // Remaining group: BIT/STY/LDY/CPY/CPX by aaa, modes imm/zp/abs
      // and indexed variants. aaa 0 (BIT) handled above; aaa 4 is STY
      // (no immediate), aaa 5 LDY, aaa 6 CPY, aaa 7 CPX.
      const modes = ["imm", "zp", null, "abs", null, "zpx", null, "absx"];
      const mode = modes[bbb];
      if (!mode || aaa < 4) {
        throw new Error("illegal opcode $" + opcode.toString(16));
      }
      const addr = this.address(mode);
      if (aaa === 4) { this.write(addr, this.y); return; } // STY
      const value = this.read(addr);
      if (aaa === 5) this.y = this.setNZ(value);
      else if (aaa === 6) this.compare(this.y, value);
      else this.compare(this.x, value);
      return;
    }

    throw new Error("illegal opcode $" + opcode.toString(16));
  }

  status() {
    return (this.n ? 0x80 : 0) | (this.v ? 0x40 : 0) | 0x20 |
      (this.d ? 0x08 : 0) | (this.i ? 0x04 : 0) |
      (this.z ? 0x02 : 0) | (this.c ? 0x01 : 0);
  }

  setStatus(value) {
    this.n = (value & 0x80) !== 0;
    this.v = (value & 0x40) !== 0;
    this.d = (value & 0x08) !== 0;
    this.i = (value & 0x04) !== 0;
    this.z = (value & 0x02) !== 0;
    this.c = (value & 0x01) !== 0;
  }
}

// --- enemy stream -------------------------------------------------------
//
// Two bytes per record, $FF terminated. Byte 0 is (column << 4) | row
// within a 16-column page; byte 1 bit 7 means this record starts a
// new page, bit 6 marks secondary-hard-mode-only, low six bits are
// the enemy id. Row $0E is a three-byte pipe-pointer (area change)
// record; row $0F is a page control that jumps the page counter to
// the low five bits of byte 1. Ids are returned raw: naming every
// enemy is editor presentation, not extraction.

function parseEnemies(rom, enemyDataAddr) {
  const enemies = [];
  let page = 0;
  let addr = enemyDataAddr;
  for (let guard = 0; guard < 512; guard++) {
    const b0 = rom.prgByte(addr);
    if (b0 === 0xff) break;
    const b1 = rom.prgByte(addr + 1);
    const colInPage = b0 >> 4;
    const row = b0 & 0x0f;
    if (b1 & 0x80) page++;
    if (row === 0x0f) {
      page = b1 & 0x1f;
      addr += 2;
      continue;
    }
    if (row === 0x0e) {
      const b2 = rom.prgByte(addr + 2);
      enemies.push({
        kind: "areaChange",
        col: page * 16 + colInPage,
        row: null,
        type: null,
        // Byte 1 is the area pointer the pipe leads to; byte 2 packs
        // the world it applies in (top three bits) and entrance page.
        areaPointer: b1 & 0x7f,
        world: (b2 >> 5) + 1,
        entrancePage: b2 & 0x1f,
        hardModeOnly: false,
      });
      addr += 3;
      continue;
    }
    enemies.push({
      kind: "enemy",
      col: page * 16 + colInPage,
      row,
      type: b1 & 0x3f,
      hardModeOnly: (b1 & 0x40) !== 0,
    });
    addr += 2;
  }
  return enemies;
}

// --- area parsing -------------------------------------------------------

function resolveAreaId(areaId) {
  if (typeof areaId === "string") {
    const m = /^([1-8])-([1-4])$/.exec(areaId.trim());
    if (!m) throw new Error("area id must look like \"1-2\", got " + areaId);
    const world = Number(m[1]);
    const level = Number(m[2]);
    return { id: areaId.trim(), world, level, areaNumber: areaNumberFor(world, level) };
  }
  if (typeof areaId === "number") {
    // Raw area pointer (bonus rooms, warp zones, ...), world 1 rules.
    return { id: null, world: 1, level: null, areaPointer: areaId & 0xff };
  }
  if (areaId && typeof areaId === "object") {
    if (areaId.areaPointer !== undefined) {
      return {
        id: areaId.id || null,
        world: areaId.world || 1,
        level: areaId.level || null,
        areaPointer: areaId.areaPointer & 0xff,
      };
    }
    const world = areaId.world;
    const level = areaId.level;
    if (world >= 1 && world <= 8 && level >= 1 && level <= 4) {
      return { id: world + "-" + level, world, level,
               areaNumber: areaNumberFor(world, level) };
    }
    if (areaId.worldNumber !== undefined && areaId.areaNumber !== undefined) {
      return { id: null, world: areaId.worldNumber + 1, level: null,
               areaNumber: areaId.areaNumber };
    }
  }
  throw new Error("unrecognized area id: " + JSON.stringify(areaId));
}

// Decode one area. Options:
//   maxColumns     safety cap on generated columns (default 512)
//   entrancePage   start parsing at this page, as a pipe entrance
//                  would (default 0; the grid then starts there)
//   altEntrance    AltEntranceControl value (default 0)
//
// Layout is the first-quest one; secondary-hard-mode enemy records
// are still returned, flagged hardModeOnly.
//
// Returns { id, world, level, areaNumber, areaPointer, areaType,
// areaTypeName, width, height, rows, cols, header, enemies, palette,
// stream, end } where rows is 13 arrays of metatile bytes (row 0 is
// the top playfield row, just under the status bar) and cols is the
// same grid column-major. Metatile byte: top two bits are the
// palette group, low six the index within it (see
// getMetatileGraphics). This is the visual metatile stream the
// parser produces (MetatileBuffer), not the collision block buffer:
// lava, coins and scenery are present here even though the game
// zeroes some of them in the block buffers. Use classifyMetatile
// for solidity. Enemy rows are spawn rows in the same units, where
// row 11 is floor level for a walker and a few records sit at rows
// 12-13 (lifts and the like); clamp when drawing markers.
function parseArea(romBytes, areaId, options = {}) {
  const rom = parseRom(romBytes);
  const target = resolveAreaId(areaId);
  const maxColumns = options.maxColumns || 512;

  const cpu = new Cpu(rom);
  const ram = cpu.ram;
  ram[RAM.worldNumber] = target.world - 1;
  if (target.level) ram[RAM.levelNumber] = target.level - 1;
  ram[RAM.entrancePage] = options.entrancePage || 0;
  ram[RAM.altEntranceControl] = options.altEntrance || 0;

  if (target.areaPointer !== undefined) {
    // Bonus-area style entry: set the pointer directly and let
    // InitializeArea derive type and data addresses from it. The
    // type derivation mirrors LoadAreaPointer's tail.
    ram[RAM.areaPointer] = target.areaPointer;
    ram[RAM.areaType] = areaTypeOfPointer(target.areaPointer);
  } else {
    ram[RAM.areaNumber] = target.areaNumber;
    cpu.call(ADDR.loadAreaPointer);
  }
  cpu.call(ADDR.initializeArea);

  const areaPointer = ram[RAM.areaPointer];
  const areaType = ram[RAM.areaType];
  const areaDataAddr = ram[RAM.areaDataPtr] | (ram[RAM.areaDataPtr + 1] << 8);
  const enemyDataAddr = ram[RAM.enemyDataPtr] | (ram[RAM.enemyDataPtr + 1] << 8);
  // InitializeArea advanced the area pointer past the two header
  // bytes; they sit immediately before the object stream.
  const headerRaw = [rom.prgByte(areaDataAddr - 2), rom.prgByte(areaDataAddr - 1)];
  const header = {
    raw: headerRaw,
    foregroundScenery: ram[RAM.foregroundScenery],
    backgroundColorCtrl: ram[RAM.backgroundColorCtrl],
    entranceCtrl: ram[RAM.playerEntranceCtrl],
    timerSetting: ram[RAM.gameTimerSetting],
    terrainControl: ram[RAM.terrainControl],
    backgroundScenery: ram[RAM.backgroundScenery],
    cloudTypeOverride: ram[RAM.cloudTypeOverride],
  };

  const enemies = parseEnemies(rom, enemyDataAddr);
  const maxEnemyColumn = enemies.reduce(
    (max, e) => Math.max(max, e.col), -1);

  // Generate columns until the object stream is exhausted, every
  // multi-column object has run out, and the page containing the
  // last object or enemy marker is complete. Past the terminator
  // the parser would happily repeat terrain/scenery forever, so
  // the width is defined from the stream, not from the grid: the
  // page ceiling of the last object/enemy column. That keeps the
  // flagpole castle, warp-zone wall and castle retainer room in
  // frame without a tail of repeated floor.
  const cols = [];
  let terminatorColumn = null;
  let lastObjectColumn = null;
  for (let col = 0; col < maxColumns; col++) {
    const streamByte = rom.prgByte(
      (areaDataAddr + ram[RAM.areaDataOffset]) & 0xffff);
    const lengthsActive =
      ram[RAM.areaObjectLength] !== 0xff ||
      ram[RAM.areaObjectLength + 1] !== 0xff ||
      ram[RAM.areaObjectLength + 2] !== 0xff;
    if (streamByte === 0xfd && terminatorColumn === null) {
      terminatorColumn = col;
    }
    if (streamByte !== 0xfd || lengthsActive) {
      lastObjectColumn = col;
    }
    const needed = Math.ceil(
      (Math.max(lastObjectColumn || 0, maxEnemyColumn) + 1) / 16) * 16;
    if (terminatorColumn !== null && !lengthsActive && col >= needed) {
      break;
    }
    cpu.call(ADDR.areaParserCore);
    const column = [];
    for (let row = 0; row < ROWS; row++) {
      column.push(ram[RAM.metatileBuffer + row]);
    }
    cols.push(column);
    cpu.call(ADDR.incrementColumnPos);
  }
  if (terminatorColumn === null) {
    throw new Error("area object stream never terminated within " +
      maxColumns + " columns (bad area pointer?)");
  }
  const width = Math.ceil(
    (Math.max(lastObjectColumn || 0, maxEnemyColumn) + 1) / 16) * 16;
  const trimmed = cols.slice(0, width);

  const rows = [];
  for (let row = 0; row < ROWS; row++) {
    rows.push(trimmed.map((column) => column[row]));
  }

  return {
    id: target.id,
    world: target.world,
    level: target.level,
    areaNumber: target.areaNumber !== undefined ? target.areaNumber : null,
    areaPointer,
    areaType,
    areaTypeName: AREA_TYPE_NAMES[areaType],
    width,
    height: ROWS,
    rows,
    cols: trimmed,
    header,
    enemies,
    palette: getAreaPalette(rom, areaType),
    stream: { areaDataAddr, enemyDataAddr },
    end: {
      terminatorColumn,
      lastObjectColumn,
      generatedColumns: cols.length,
    },
  };
}

function areaTypeOfPointer(areaPointer) {
  // Same rotation LoadAreaPointer applies: bits 6-5 become the type.
  let a = areaPointer & 0x60;
  let carry = 0;
  for (let i = 0; i < 4; i++) { // ASL then ROL x3, carry starts clear
    const nextCarry = (a & 0x80) !== 0 ? 1 : 0;
    a = ((a << 1) | carry) & 0xff;
    carry = nextCarry;
  }
  return a;
}

// --- metatile graphics --------------------------------------------------
//
// A metatile byte splits into palette group (top two bits) and index
// (low six). The renderer looks the group up in the pointer table at
// $8B08/$8B0C; each entry is four tile indices in stored order:
// top-left, bottom-left, top-right, bottom-right. Tile indices refer
// to the background pattern table (CHR $1000-$1FFF in stock layout).
// Table sizes come from the spacing of the table addresses
// themselves; the last table ends where the first palette stripe
// begins.

function metatileGraphicsTables(rom) {
  const tables = [];
  for (let group = 0; group < 4; group++) {
    const addr = rom.prgByte(ADDR.metatileGraphicsLow + group) |
      (rom.prgByte(ADDR.metatileGraphicsHigh + group) << 8);
    tables.push(addr);
  }
  const ends = [tables[1], tables[2], tables[3], ADDR.areaPaletteStripes[0]];
  return tables.map((addr, group) => ({
    addr,
    count: Math.max(0, (ends[group] - addr) >> 2),
  }));
}

function getMetatileGraphics(romBytes, metatile) {
  const rom = romBytes && romBytes.prgByte ? romBytes : parseRom(romBytes);
  const palette = (metatile >> 6) & 3;
  const index = metatile & 0x3f;
  const table = metatileGraphicsTables(rom)[palette];
  const base = table.addr + index * 4;
  return {
    palette,
    index,
    valid: index < table.count,
    // Stored order: top-left, bottom-left, top-right, bottom-right.
    tiles: [0, 1, 2, 3].map((i) => rom.prgByte(base + i)),
  };
}

// Whole mapping for all 256 metatile bytes, for an editor that wants
// to pre-render an atlas once. Entries past a table's real size are
// marked valid:false (the game never emits them).
function getMetatileGraphicsTable(romBytes) {
  const rom = parseRom(romBytes);
  const out = [];
  for (let m = 0; m < 256; m++) out.push(getMetatileGraphics(rom, m));
  return out;
}

// --- palettes and CHR ---------------------------------------------------

// Parse the VRAM stripe list for an area type into the 32 palette
// bytes it writes at $3F00. Returns { backdrop, palettes, raw } with
// palettes as four background palettes of four NES color numbers.
// Note the game also cycles background palette 3 (question blocks and
// coins) and may override the backdrop for some area styles; this is
// the static palette the area loads with.
function getAreaPalette(romBytes, areaType) {
  const rom = romBytes && romBytes.prgByte ? romBytes : parseRom(romBytes);
  let addr = ADDR.areaPaletteStripes[areaType];
  const raw = new Array(32).fill(0x0f);
  for (let guard = 0; guard < 64; guard++) {
    const hi = rom.prgByte(addr);
    if (hi === 0) break;
    const lo = rom.prgByte(addr + 1);
    const flags = rom.prgByte(addr + 2);
    const count = flags & 0x3f;
    const repeat = (flags & 0x40) !== 0;
    const ppuAddr = (hi << 8) | lo;
    for (let i = 0; i < count; i++) {
      const value = rom.prgByte(addr + 3 + (repeat ? 0 : i));
      const target = ppuAddr + i;
      if (target >= 0x3f00 && target < 0x3f20) raw[target - 0x3f00] = value;
    }
    addr += 3 + (repeat ? 1 : count);
  }
  const palettes = [];
  for (let p = 0; p < 4; p++) palettes.push(raw.slice(p * 4, p * 4 + 4));
  return { backdrop: raw[0], palettes, raw };
}

// File offset of a CHR tile. Background tiles live in the second
// pattern table; in both the stock ROM and the patched build that
// 4 KB sits contiguously at chrOffset + $1000.
function chrTileOffset(romBytes, tileIndex, patternTable = 1) {
  const rom = romBytes && romBytes.prgByte ? romBytes : parseRom(romBytes);
  return rom.chrOffset + patternTable * 0x1000 + tileIndex * 16;
}

// Copy of a tile's 16 CHR bytes (two bitplanes of 8 rows).
function getChrTile(romBytes, tileIndex, patternTable = 1) {
  const rom = romBytes && romBytes.prgByte ? romBytes : parseRom(romBytes);
  const offset = chrTileOffset(rom, tileIndex, patternTable);
  return rom.bytes.slice(offset, offset + 16);
}

// --- metatile classification --------------------------------------------
//
// Coarse kinds for editor rendering and light occlusion, following
// the whitelist in docs/smb-integration-notes.md. This is editor
// policy, not extraction: the grid itself stays raw metatile bytes.

function classifyMetatile(metatile) {
  const m = metatile;
  let kind = "scenery";
  let solid = false;
  if (m === 0x00 || m === 0x23 || m === 0x26 || m === 0x44 || m === 0x67) {
    kind = "blank";
  } else if (m === 0x01) {
    kind = "fill"; solid = true; // black underground fill / ceiling
  } else if (m >= 0x10 && m <= 0x15) {
    kind = "pipe"; solid = true;
  } else if (m >= 0x1c && m <= 0x21) {
    kind = "pipe"; solid = true; // sideways pipe
  } else if (m >= 0x51 && m <= 0x54) {
    kind = "brick"; solid = true;
  } else if (m >= 0x55 && m <= 0x5e) {
    kind = "brick"; solid = true; // brick with item
  } else if (m === 0x5f || m === 0x60) {
    kind = "hidden"; solid = true;
  } else if (m === 0x61 || m === 0x62) {
    kind = "block"; solid = true;
  } else if (m === 0x63) {
    kind = "bridge";
  } else if (m >= 0x64 && m <= 0x66) {
    kind = "cannon"; solid = true;
  } else if (m === 0x68 || m === 0x6a) {
    kind = "halfBrick"; solid = true;
  } else if (m === 0x86 || m === 0x87) {
    kind = "lava"; // water/lava top and body; area type tells which
  } else if (m === 0x88) {
    kind = "cloudTerrain"; solid = true;
  } else if (m === 0x89) {
    kind = "bridge"; solid = true; // Bowser bridge
  } else if (m === 0xc0 || m === 0xc1) {
    kind = "question"; solid = true;
  } else if (m === 0xc2 || m === 0xc3) {
    kind = "coin";
  } else if (m === 0xc4) {
    kind = "block"; solid = true; // used/empty block
  } else if (m === 0xc5) {
    kind = "axe";
  } else if (m >= 0x45 && m <= 0x4b) {
    kind = "castle"; solid = m === 0x47;
  } else if (m === 0x24 || m === 0x25) {
    kind = "flagpole";
  }
  return {
    palette: (m >> 6) & 3,
    index: m & 0x3f,
    kind,
    solid,
    opaque: solid && kind !== "hidden",
  };
}

const api = {
  ROWS,
  LEVELS,
  EDITOR_LEVELS,
  AREA_TYPE_NAMES,
  areaNumberFor,
  parseArea,
  parseEnemies: (romBytes, enemyDataAddr) =>
    parseEnemies(parseRom(romBytes), enemyDataAddr),
  getMetatileGraphics,
  getMetatileGraphicsTable,
  getAreaPalette,
  chrTileOffset,
  getChrTile,
  classifyMetatile,
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = api;
}
global.SMBLevels = api;

})(typeof window !== "undefined" ? window : globalThis);
