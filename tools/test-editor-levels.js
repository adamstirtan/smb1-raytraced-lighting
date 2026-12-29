#!/usr/bin/env node
// Headless checks for web/editor-levels.js against a user-supplied ROM.
// No ROM or extracted level data is written into the repo: ASCII maps
// go to the output directory (default /tmp/smb-editor-levels).
//
// Usage: node tools/test-editor-levels.js <stock-rom> [patched-rom] [outdir]
//
// Checks: every editor level (1-2, 4-2, all castles) and in fact all
// 32 main areas parse; known landmarks land where they should
// (1-2 question blocks, warp-zone pipes, 1-4 lava/bridge/axe);
// widths are page-aligned and cover every enemy marker; every grid
// metatile has a valid graphics entry; and the mini 6502 core's grid
// matches the vendored JSNES CPU running the same parser routines
// column for column. If a patched ROM is given, its grids must match
// the stock ROM's exactly.
const fs = require("fs");
const path = require("path");
const levels = require(path.join(__dirname, "..", "web", "editor-levels.js"));

const romPath = process.argv[2];
const patchedPath = process.argv[3] || null;
const outDir = process.argv[4] || "/tmp/smb-editor-levels";
if (!romPath) {
  console.error("usage: node tools/test-editor-levels.js <rom> [patched-rom] [outdir]");
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
const rom = fs.readFileSync(romPath);

let failures = 0;
function check(name, ok, detail = "") {
  console.log(ok ? "PASS" : "FAIL", name, detail);
  if (!ok) failures++;
}

const GLYPH = {
  blank: ".", fill: "#", pipe: "P", brick: "B", block: "X",
  question: "?", coin: "o", lava: "~", castle: "C", scenery: ",",
  hidden: "h", bridge: "=", axe: "A", flagpole: "F", cannon: "K",
  halfBrick: "b", cloudTerrain: "c",
};
function asciiMap(area) {
  const lines = [];
  for (let row = 0; row < area.height; row++) {
    lines.push(area.rows[row]
      .map((m) => GLYPH[levels.classifyMetatile(m).kind] || "?")
      .join(""));
  }
  return lines.join("\n") + "\n";
}

// All 32 main areas parse, with sane shape.
const parsed = new Map();
for (const lv of levels.LEVELS) {
  const area = levels.parseArea(rom, lv.id);
  parsed.set(lv.id, area);
  const shapeOk = area.height === 13 && area.rows.length === 13 &&
    area.rows.every((r) => r.length === area.width) &&
    area.cols.length === area.width && area.width % 16 === 0;
  const enemiesOk = area.enemies.every((e) => e.col < area.width);
  const graphicsOk = area.rows.flat().every(
    (m) => levels.getMetatileGraphics(rom, m).valid);
  check(lv.id + " parses (" + area.areaTypeName + ", width " + area.width + ")",
    shapeOk && enemiesOk && graphicsOk,
    "enemies " + area.enemies.length);
}

// Editor levels have the expected types.
for (const lv of levels.EDITOR_LEVELS) {
  check(lv.id + " is " + lv.kind,
    parsed.get(lv.id).areaTypeName === lv.kind);
}

// 1-2 landmarks: ceiling/floor, entrance question blocks at
// cols 10-14 row 7, warp-zone pipes near the end.
const u = parsed.get("1-2");
check("1-2 question blocks cols 10-14 row 7",
  [10, 11, 12, 13, 14].every(
    (c) => levels.classifyMetatile(u.rows[7][c]).kind === "question"),
  [10, 11, 12, 13, 14].map((c) => u.rows[7][c].toString(16)).join(" "));
check("1-2 ceiling row 0 and floor rows 11-12 are brick at entrance",
  [6, 7, 8, 9].every((c) => levels.classifyMetatile(u.rows[0][c]).solid) &&
  [0, 1, 2, 3, 4, 5].every((c) =>
    levels.classifyMetatile(u.rows[11][c]).solid &&
    levels.classifyMetatile(u.rows[12][c]).solid));
const warpPipes = [178, 182, 186].every((c) =>
  levels.classifyMetatile(u.rows[8][c]).kind === "pipe" &&
  levels.classifyMetatile(u.rows[8][c + 1]).kind === "pipe");
check("1-2 warp-zone pipes at cols 178/182/186", warpPipes);
check("1-2 warp-zone enemy marker present",
  u.enemies.some((e) => e.type === 0x34 && e.col > 160));

// 1-4 landmarks: lava pits, Bowser bridge, axe, retainer.
const c = parsed.get("1-4");
const lavaCols = c.rows[11]
  .map((m, i) => [m, i])
  .filter(([m]) => levels.classifyMetatile(m).kind === "lava")
  .map(([, i]) => i);
check("1-4 lava pits in floor row", lavaCols.length >= 10,
  "lava cols " + lavaCols.join(","));
const bridgeCols = c.rows[8]
  .map((m, i) => [m, i]).filter(([m]) => m === 0x89).map(([, i]) => i);
const axeCols = c.rows.flatMap((row, r) =>
  row.map((m, i) => [m, i, r]).filter(([m]) => m === 0xc5).map(([, i]) => i));
check("1-4 bridge then axe",
  bridgeCols.length >= 8 && axeCols.length === 1 &&
  axeCols[0] === Math.max(...bridgeCols) + 1,
  "bridge " + bridgeCols[0] + "-" + bridgeCols[bridgeCols.length - 1] +
  ", axe " + axeCols[0]);
check("1-4 retainer marker past the axe",
  c.enemies.some((e) => e.type === 0x35 && e.col > axeCols[0]));

// Metatile graphics + CHR + palette sanity.
const brick = levels.getMetatileGraphics(rom, 0x54);
check("metatile $54 graphics entry",
  brick.palette === 1 && brick.tiles.length === 4 &&
  brick.tiles.every((t) => levels.getChrTile(rom, t).some((b) => b !== 0)),
  "tiles " + brick.tiles.join(","));
const palette = levels.getAreaPalette(rom, 2);
check("underground palette stripe parses",
  palette.palettes.length === 4 &&
  palette.palettes.every((p) => p.length === 4 && p[0] === palette.backdrop),
  "backdrop $" + palette.backdrop.toString(16));

// Cross-check the mini CPU against JSNES running the same routines.
try {
  const jsnes = require(path.join(__dirname, "..", "web", "vendor", "jsnes.min.js"));
  for (const lv of levels.EDITOR_LEVELS) {
    const area = parsed.get(lv.id);
    const nes = new jsnes.NES({ onFrame: () => {}, onAudioSample: () => {} });
    nes.loadROM(rom.toString("binary"));
    const cpu = nes.cpu;
    const m = cpu.mem;
    cpu.resetPending = false;
    m.fill(0, 0, 0x800);
    m[0x75f] = lv.world - 1;
    m[0x760] = lv.areaNumber;
    const call = (addr) => {
      cpu.REG_SP = 0xfb;
      m[0x1fd] = 0xff; m[0x1fc] = 0xfd;
      cpu.REG_PC = addr;
      for (let i = 0; i < 400000 && cpu.REG_PC !== 0xfffe; i++) {
        cpu.needNmi = false;
        cpu.irqFlags = 0;
        cpu.emulate(false);
      }
      if (cpu.REG_PC !== 0xfffe) throw new Error("no return from $" + addr.toString(16));
    };
    call(0x9c03); // LoadAreaPointer
    call(0x8fe4); // InitializeArea
    let mismatches = 0;
    for (let col = 0; col < area.width; col++) {
      call(0x93fc); // AreaParserCore
      for (let row = 0; row < 13; row++) {
        if (m[0x6a1 + row] !== area.cols[col][row]) mismatches++;
      }
      call(0x92db); // IncrementColumnPos
    }
    check(lv.id + " grid matches JSNES CPU parser",
      mismatches === 0, area.width * 13 + " cells, " + mismatches + " mismatches");
  }
} catch (err) {
  check("JSNES cross-check ran", false, err.message);
}

// Patched ROM, if given, must yield identical grids.
if (patchedPath) {
  const patched = fs.readFileSync(patchedPath);
  for (const lv of levels.EDITOR_LEVELS) {
    const a = parsed.get(lv.id);
    const b = levels.parseArea(patched, lv.id);
    const same = a.width === b.width &&
      a.rows.every((row, r) => row.every((v, i) => v === b.rows[r][i]));
    check(lv.id + " patched ROM grid identical to stock", same);
  }
}

// ASCII maps for eyeballing, outside the repo.
for (const id of ["1-2", "1-4"]) {
  const file = path.join(outDir, "map-" + id + ".txt");
  fs.writeFileSync(file, asciiMap(parsed.get(id)));
  console.log("map", file);
}

console.log(failures ? failures + " FAILURES" : "all checks passed");
process.exit(failures ? 1 : 0);
