#!/usr/bin/env node
// Tests for web/patcher.js against a locally supplied original ROM.
// The ROM is never committed; pass its path. Optionally pass the
// Python-built ROM to check the JS default build matches it byte
// for byte (build it first with tools/build_patched.py).
//
// Usage: node tools/test_patcher.js <original-rom> [python-built-rom]
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const jsnes = require(path.join(__dirname, "..", "web", "vendor", "jsnes.min.js"));
const { buildPatchedRom, defaultLayout } = require(
  path.join(__dirname, "..", "web", "patcher.js"));

const basePath = process.argv[2];
if (!basePath) {
  console.error("usage: node tools/test_patcher.js <original-rom> [python-built-rom]");
  process.exit(2);
}
const base = new Uint8Array(fs.readFileSync(basePath));
let failures = 0;
function check(name, ok, detail = "") {
  console.log(ok ? "PASS" : "FAIL", name, detail);
  if (!ok) failures++;
}
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

// --- default build matches the Python build byte for byte ---
const defaultRom = buildPatchedRom(base);
console.log("JS default build", defaultRom.length, "bytes sha256", sha(defaultRom));
check("default ROM size", defaultRom.length === 278544);
check("no-layout, empty layout, and defaultLayout() agree",
  sha(buildPatchedRom(base, {})) === sha(defaultRom) &&
  sha(buildPatchedRom(base, defaultLayout())) === sha(defaultRom));
if (process.argv[3]) {
  const pythonRom = fs.readFileSync(process.argv[3]);
  check("JS default build matches Python build byte for byte",
    Buffer.from(defaultRom).equals(pythonRom), sha(pythonRom));
}

// --- validation is honest, nothing is stored inactive ---
function throws(name, layout, pattern) {
  try {
    buildPatchedRom(base, layout);
    check(name, false, "did not throw");
  } catch (err) {
    check(name, pattern.test(err.message), err.message);
  }
}
throws("unsupported level key throws",
  { version: 1, levels: { "1-1": [{ col: 8 }] } }, /unsupported light level/);
throws("unsupported type throws",
  { version: 1, levels: { "1-2": [{ col: 8, type: 2 }] } }, /not supported yet/);
throws("17 lights throw",
  { version: 1, levels: { "1-2": Array.from({ length: 17 }, (_, i) => ({ col: i })) } },
  /capacity is 16/);
throws("intensity out of range throws",
  { version: 1, levels: { "1-2": [{ col: 8, intensity: 4 }] } }, /intensity/);
throws("bad layout version throws",
  { version: 2, levels: {} }, /version/);
check("intensity changes the built ROM",
  sha(buildPatchedRom(base, { levels: { "1-2": [{ col: 8, intensity: 1 }] } })) !==
  sha(buildPatchedRom(base, { levels: { "1-2": [{ col: 8, intensity: 3 }] } })));

// --- emulator warps ---
function warp(rom, area, level, settleFrames = 700) {
  const nes = new jsnes.NES({ onFrame: () => {}, onAudioSample: () => {} });
  nes.loadROM(Buffer.from(rom).toString("binary"));
  const B = jsnes.Controller;
  const m = () => nes.cpu.mem;
  const frames = (n, btns = []) => {
    for (let i = 0; i < n; i++) {
      btns.forEach((b) => nes.buttonDown(1, b));
      nes.frame();
      btns.forEach((b) => nes.buttonUp(1, b));
    }
  };
  frames(120);
  m()[0x75f] = 0; m()[0x760] = area; m()[0x75c] = level;
  frames(10, [B.BUTTON_START]);
  frames(settleFrames);
  return { nes, m, frames };
}
const activeLamps = (m) => [...m().slice(0x6940, 0x6940 + m()[0x690f])];
const bgPalette = (nes) => [...nes.ppu.vramMem.slice(0x3f00, 0x3f10)];

// Edited 1-2: entrance lamp moved col 8 -> 12 must take effect.
{
  const layout = defaultLayout();
  layout.levels["1-2"][0].col = 12;
  const { m } = warp(buildPatchedRom(base, layout), 1, 1);
  console.log("edited 1-2: areaType", m()[0x74e], "active", m()[0x6907],
    "activeLamps", activeLamps(m));
  check("edited 1-2 lighting active", m()[0x6907] === 1 && m()[0x74e] === 2);
  check("edited 1-2 activeLamps includes 12, not 8",
    activeLamps(m).includes(12) && !activeLamps(m).includes(8));
}

// Default 1-2 unchanged: entrance lamp at col 8.
{
  const { m } = warp(defaultRom, 1, 1);
  check("default 1-2 entrance lamp at col 8",
    m()[0x6907] === 1 && activeLamps(m).includes(8),
    "activeLamps " + activeLamps(m));
}

// Lit castle: 1-4 lamps at row 3 (under the ceiling mass, rows
// 0..2) turn the engine on, queue the ramp palette, light Mario.
{
  const layout = defaultLayout();
  layout.levels["1-4"] = [
    { col: 4, row: 3, radius: 12, type: 0, intensity: 3 },
    { col: 20, row: 3, radius: 10, type: 0, intensity: 2 },
  ];
  const { nes, m, frames } = warp(buildPatchedRom(base, layout), 4, 3);
  console.log("lit 1-4: areaType", m()[0x74e], "active", m()[0x6907],
    "activeLamps", activeLamps(m), "marioLev", m()[0x6927],
    "bgPal", bgPalette(nes).map((b) => b.toString(16).padStart(2, "0")).join(" "));
  check("lit castle lighting active", m()[0x6907] === 1 && m()[0x74e] === 3);
  check("lit castle activeLamps includes 4", activeLamps(m).includes(4));
  check("lit castle Mario bright", m()[0x6927] >= 2, "level " + m()[0x6927]);
  check("lit castle fixture drawn", m()[0x270] !== 0xf8, "Y " + m()[0x270]);
  const ramp = [0x0f, 0x1c, 0x0c, 0x0f, 0x0f, 0x2c, 0x1c, 0x0f,
    0x0f, 0x30, 0x2c, 0x1c, 0x0f, 0x38, 0x17, 0x00];
  check("lit castle background palette is the castle ramp",
    JSON.stringify(bgPalette(nes)) === JSON.stringify(ramp));
  frames(300); // colour rotation cycles must not fight the ramp
  check("castle ramp stable after 300 more frames",
    JSON.stringify(bgPalette(nes)) === JSON.stringify(ramp) &&
    m()[0x6907] === 1);
}

// Default castle stays stock: engine inactive, grey/red palette.
{
  const { nes, m } = warp(defaultRom, 4, 3);
  console.log("default 1-4: active", m()[0x6907],
    "bgPal", bgPalette(nes).map((b) => b.toString(16).padStart(2, "0")).join(" "));
  check("default castle lighting inactive", m()[0x6907] === 0);
  check("default castle keeps stock palette",
    bgPalette(nes)[1] === 0x30 && bgPalette(nes)[10] === 0x16);
}

console.log(failures ? failures + " FAILURES" : "ALL CHECKS PASS");
process.exit(failures ? 1 : 0);
