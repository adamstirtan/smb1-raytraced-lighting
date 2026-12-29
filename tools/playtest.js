#!/usr/bin/env node
// Headless playtest harness using the vendored JSNES from web/.
// Boots a ROM, warps to World 1-2 by setting RAM before Start
// (WorldNumber/AreaNumber/LevelNumber), runs scripted input, and
// writes PPM screenshots plus a state report. Convert PPM to JPG
// with any image tool. Usage:
//   node tools/playtest.js <rom> [outdir]
const fs = require('fs');
const path = require('path');
const jsnes = require(path.join(__dirname, '..', 'web', 'vendor', 'jsnes.min.js'));

const romPath = process.argv[2];
const outDir = process.argv[3] || '/tmp/smb-lighting-playtest';
fs.mkdirSync(outDir, { recursive: true });
const rom = fs.readFileSync(romPath, 'binary');
let fb = null;
const nes = new jsnes.NES({ onFrame: (f) => { fb = f; }, onAudioSample: () => {} });
nes.loadROM(rom);
const B = jsnes.Controller;
const mem = () => nes.cpu.mem;

function frames(n, btns = []) {
  for (let i = 0; i < n; i++) {
    btns.forEach((b) => nes.buttonDown(1, b));
    nes.frame();
    btns.forEach((b) => nes.buttonUp(1, b));
  }
}
function shot(name) {
  const buf = Buffer.alloc(256 * 240 * 3);
  for (let i = 0; i < 256 * 240; i++) {
    const v = fb[i];
    buf[i * 3] = v & 0xff;
    buf[i * 3 + 1] = (v >> 8) & 0xff;
    buf[i * 3 + 2] = (v >> 16) & 0xff;
  }
  fs.writeFileSync(path.join(outDir, name + '.ppm'),
    Buffer.concat([Buffer.from('P6\n256 240\n255\n'), buf]));
  console.log('shot', name);
}
function state(tag) {
  const m = mem();
  console.log(tag,
    'OperMode', m[0x770], 'AreaType', m[0x74e],
    'World', m[0x75f] + 1, 'Level', m[0x75c] + 1,
    'PlayerPage', m[0x6d], 'PlayerX', m[0x86],
    'ScreenLeft', m[0x71a], m[0x71c],
    'FrameCtr', m[0x09], 'AddrCtrl', m[0x773],
    'Buf1Offset', m[0x300]);
}

frames(120);
state('title');
shot('title');
// Warp to 1-2: set area before pressing Start.
mem()[0x75f] = 0; mem()[0x760] = 1; mem()[0x75c] = 1;
frames(10, [B.BUTTON_START]);
frames(900);
state('underground');
shot('underground-start');
// Let the lamp swing: screenshots a quarter period apart.
// Phase advances one per underground frame, period 256 frames.
frames(32); shot('lamp-swing-a');
frames(64); shot('lamp-swing-b');
frames(64); shot('lamp-swing-c');
state('after swing');
// Play right with run button, jumping periodically.
for (let i = 0; i < 40; i++) {
  frames(24, [B.BUTTON_RIGHT, B.BUTTON_B]);
  frames(18, [B.BUTTON_RIGHT, B.BUTTON_B, B.BUTTON_A]);
}
state('after play right');
shot('played-right');
frames(64); shot('played-right-lamp');
console.log('done, screenshots in', outDir);
