#!/usr/bin/env node
// Headless playtest harness using the vendored JSNES from web/.
// Boots a patched ROM, warps to 1-2, verifies fixed level lamps,
// sprite lighting, block-break occlusion, timing, and screenshots.
// Usage: node tools/playtest.js <rom> [outdir]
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
const m = () => nes.cpu.mem;
let failures = 0;
function check(name, ok, detail = '') {
  console.log((ok ? 'PASS' : 'FAIL'), name, detail);
  if (!ok) failures++;
}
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
    buf[i * 3] = v & 0xff; buf[i * 3 + 1] = (v >> 8) & 0xff; buf[i * 3 + 2] = (v >> 16) & 0xff;
  }
  fs.writeFileSync(path.join(outDir, name + '.ppm'),
    Buffer.concat([Buffer.from('P6\n256 240\n255\n'), buf]));
  console.log('shot', name);
}
const camCol = () => m()[0x71a] * 16 + (m()[0x71c] >> 4);
const marioCol = () => m()[0x6d] * 16 + ((m()[0x86] + 8) >> 4);
function state(tag) {
  console.log(tag, 'mode', m()[0x770], 'areaType', m()[0x74e],
    'world', m()[0x75f] + 1, 'level', m()[0x75c] + 1,
    'camCol', camCol(), 'marioCol', marioCol(),
    'active', m()[0x6907], 'actLamps', [...m().slice(0x6940, 0x6940 + m()[0x690f])],
    'marioLev', m()[0x6927], '/', m()[0x6928],
    'enemyLev', m()[0x6929], '/', m()[0x692a]);
}
function solid(col, row) {
  if (row < 0 || row > 12) return false;
  const ring = col & 31;
  const base = ring < 16 ? 0x500 : 0x5d0;
  return m()[base + row * 16 + (ring & 15)] !== 0;
}
function floorBrightness() {
  // Average brightness of floor tiles under the question blocks.
  let sum = 0, n = 0;
  for (let y = 212; y < 228; y++) for (let x = 168; x < 216; x++) {
    const v = fb[y * 256 + x];
    sum += (v & 0xff) + ((v >> 8) & 0xff) + ((v >> 16) & 0xff); n++;
  }
  return sum / n;
}

// Title, then warp to 1-2.
frames(120); shot('title'); state('title');
m()[0x75f] = 0; m()[0x760] = 1; m()[0x75c] = 1;
frames(10, [B.BUTTON_START]);
frames(700);
state('entrance');
shot('entrance-lamp');
check('underground lighting active', m()[0x6907] === 1 && m()[0x74e] === 2);
check('entrance lamp at world col 8 active', [...m().slice(0x6940, 0x6943)].includes(8));
check('Mario dim at entrance', m()[0x6927] <= 1, 'level ' + m()[0x6927]);
check('two entrance Goombas spawned and lit',
  [0, 1].every((s) => m()[0x0f + s] && m()[0x16 + s] === 0x06) && m()[0x6929] >= 1,
  'enemyLev ' + m()[0x6929]);

// Idle timing: game frame counter should advance every frame.
let advanced = 0, prev = m()[0x09];
for (let i = 0; i < 600; i++) { m()[0x79e] = 0xff; nes.frame(); if (m()[0x09] !== prev) advanced++; prev = m()[0x09]; }
check('idle timing 600 frames', advanced >= 598, advanced + '/600');

// Block-break shaft: clear question blocks from block buffer, the
// same change a real break makes, floor below should brighten.
const before = floorBrightness();
for (let c = 10; c <= 14; c++) for (const r of [6, 7]) {
  const ring = c & 31, base = ring < 16 ? 0x500 : 0x5d0;
  m()[base + r * 16 + (ring & 15)] = 0;
}
for (let i = 0; i < 140; i++) { m()[0x79e] = 0xff; nes.frame(); }
const after = floorBrightness();
shot('block-shaft');
check('block removal brightens floor below', after > before + 5,
  before.toFixed(1) + ' -> ' + after.toFixed(1));

// Bot: run right, jump obstacles and pits, to the second lamp.
let jumpHold = 0, cooldown = 0, darkShot = false, approachShot = false;
let lastMarioPx = 0, stuckFrames = 0;
let scrollAdvanced = 0; prev = m()[0x09]; let scrollFrames = 0;
for (let i = 0; i < 4200 && marioCol() < 32; i++) {
  const col = marioCol();
  const footRow = Math.min(12, Math.max(0, ((m()[0xce] + 16 - 32) >> 4)));
  const obstacle = solid(col + 1, footRow - 1) || solid(col + 1, footRow - 2);
  const pit = !solid(col + 2, 11) && !solid(col + 2, 12);
  const marioPx = m()[0x6d] * 256 + m()[0x86];
  if (marioPx <= lastMarioPx) stuckFrames++; else stuckFrames = 0;
  lastMarioPx = marioPx;
  if (((obstacle || pit) || stuckFrames > 18) && cooldown === 0) { jumpHold = 22; cooldown = 36; stuckFrames = 0; }
  const btns = [B.BUTTON_RIGHT, B.BUTTON_B];
  if (jumpHold > 0) { btns.push(B.BUTTON_A); jumpHold--; }
  if (cooldown > 0) cooldown--;
  m()[0x79e] = 0xff; // harness invincibility so enemies do not end the run
  frames(1, btns);
  scrollFrames++;
  if (m()[0x09] !== prev) scrollAdvanced++;
  prev = m()[0x09];
  if (!darkShot && camCol() >= 12) { darkShot = true; state('dark stretch'); shot('dark-stretch'); }
  if (!approachShot && camCol() >= 22) { approachShot = true; state('second lamp approach'); shot('second-lamp-approach'); }
  if (m()[0x770] !== 1) break;
}
state('bot end');
check('bot reached second lamp area', marioCol() >= 30, 'marioCol ' + marioCol());
check('scroll timing', scrollAdvanced >= scrollFrames - 4,
  scrollAdvanced + '/' + scrollFrames);
for (let i = 0; i < 70; i++) { m()[0x79e] = 0xff; nes.frame(); } // settle
state('second lamp settled');
shot('second-lamp');
check('second lamp at world col 34 active', [...m().slice(0x6940, 0x6943)].includes(34));
check('Mario brighter under second lamp', m()[0x6927] >= 2, 'level ' + m()[0x6927]);

// Power-up regression, fresh instances. The mushroom in enemy
// slot 5 froze the game: sampleSprites kept its slot counter in
// a scratch variable that cellLevel overwrote with distance, and
// distance 4 from the entrance lamp looped slot 5 forever.
// Mario is placed under the block (the two entrance Goombas are
// verified above and walk away left; invincibility covers contact).
function powerupTest(name, col, big, expectId) {
  let fb2 = null;
  const n2 = new jsnes.NES({ onFrame: (f) => { fb2 = f; }, onAudioSample: () => {} });
  n2.loadROM(rom);
  const mm = () => n2.cpu.mem;
  const fr = (btns = []) => {
    mm()[0x79e] = 0xff;
    btns.forEach((b) => n2.buttonDown(1, b));
    n2.frame();
    btns.forEach((b) => n2.buttonUp(1, b));
  };
  const frs = (n, btns = []) => { for (let i = 0; i < n; i++) fr(btns); };
  frs(120);
  mm()[0x75f] = 0; mm()[0x760] = 1; mm()[0x75c] = 1;
  frs(10, [B.BUTTON_START]);
  frs(700);
  if (big) { mm()[0x756] = 1; mm()[0x754] = 0; mm()[0xce] = 160; }
  mm()[0x6d] = 0; mm()[0x86] = col * 16; mm()[0x57] = 0; mm()[0x705] = 0;
  frs(50);
  const coinsBefore = mm()[0x75e];
  frs(30, [B.BUTTON_A]); // jump, hit the block
  let saw = false, advanced = 0, prevCtr = mm()[0x09];
  for (let i = 0; i < 180; i++) {
    fr([]);
    if (mm()[0x0f + 5] && mm()[0x16 + 5] === expectId) saw = true;
    if (mm()[0x09] !== prevCtr) advanced++;
    prevCtr = mm()[0x09];
    if (i === 10 && name === 'mushroom') {
      const buf = Buffer.alloc(256 * 240 * 3);
      for (let p = 0; p < 256 * 240; p++) {
        const v = fb2[p];
        buf[p * 3] = v & 0xff; buf[p * 3 + 1] = (v >> 8) & 0xff; buf[p * 3 + 2] = (v >> 16) & 0xff;
      }
      fs.writeFileSync(path.join(outDir, 'mushroom-emerging.ppm'),
        Buffer.concat([Buffer.from('P6\n256 240\n255\n'), buf]));
      console.log('shot mushroom-emerging');
    }
  }
  check(name + ' emerges without freeze', advanced >= 160, advanced + '/180 frames advanced');
  if (expectId) check(name + ' spawned in slot 5', saw);
  return { n2, mm, fr, frs, coinsBefore };
}
{
  const t = powerupTest('mushroom', 10, false, 0x2e);
  t.frs(240, [B.BUTTON_RIGHT]); // chase it down and collect
  check('mushroom collected, Mario big', t.mm()[0x756] >= 1, 'status ' + t.mm()[0x756]);
}
{
  // Flower shares object id $2e with the mushroom; type is elsewhere.
  const t = powerupTest('fire flower', 10, true, 0x2e);
  // Flower sits on the blocks; place Mario on it to collect.
  t.mm()[0x6d] = t.mm()[0x6e + 5]; t.mm()[0x86] = t.mm()[0x87 + 5];
  t.mm()[0xce] = t.mm()[0xcf + 5];
  t.frs(60);
  check('fire flower collected', t.mm()[0x756] >= 2, 'status ' + t.mm()[0x756]);
}
{
  const t = powerupTest('coin block', 11, false, 0);
  check('coin block tallied', t.mm()[0x75e] > t.coinsBefore,
    t.coinsBefore + ' -> ' + t.mm()[0x75e]);
}

console.log(failures ? failures + ' FAILURES' : 'ALL CHECKS PASS', 'screenshots in', outDir);
process.exit(failures ? 1 : 0);
