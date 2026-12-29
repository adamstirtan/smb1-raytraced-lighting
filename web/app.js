"use strict";

// Browser playtest for the SMB1 lighting hack.
// Emulator core: JSNES 3.1.0 (Apache-2.0), vendored in vendor/.
// We deliberately do NOT use jsnes.Browser: its frame timer spawns
// setTimeout catch-up frames and its audio layer runs extra emulation
// frames on every buffer underrun. On some browsers (Safari, 48 kHz
// audio, high-refresh displays) that feedback loop can saturate the
// main thread and freeze the page. This player owns its loop instead:
// capped accumulator, max frames per tick, audio off by default and
// never allowed to drive emulation.
// No Nintendo ROM is bundled or uploaded. The user's patched ROM is
// remembered in IndexedDB in this browser only, so refresh autoloads
// it and auto-warps to 1-2 without the file picker.

const DB_NAME = "smb-lighting-playtest";
const DB_STORE = "roms";
const DB_KEY = "patched-rom";
const DB_ORIGINAL_KEY = "original-rom";
const AUTOWARP_KEY = "smb-lighting-autowarp";
const WARP_TARGETS = {
  "1-1": { label: "1-1", world: 0, area: 0, level: 0 },
  "1-2": { label: "1-2", world: 0, area: 1, level: 1 },
  "1-4": { label: "1-4 castle", world: 0, area: 4, level: 3 },
};
const FRAME_MS = 1000 / 60.098;
const MAX_FRAMES_PER_TICK = 3;
const MAX_FRAME_DT_MS = 100;

const romNameEl = document.getElementById("rom-name");
const fpsEl = document.getElementById("fps");
const pauseBtn = document.getElementById("btn-pause");
const soundBtn = document.getElementById("btn-sound");
const stageEl = document.getElementById("stage");
const loadScreenEl = document.getElementById("load-screen");
const autowarpBtn = document.getElementById("btn-autowarp");
const forgetBtn = document.getElementById("btn-forget");
const containerEl = document.getElementById("nes");

const canvas = document.createElement("canvas");
canvas.width = 256;
canvas.height = 240;
containerEl.appendChild(canvas);
const ctx = canvas.getContext("2d");
const imageData = ctx.createImageData(256, 240);
const pixelBuffer = new ArrayBuffer(imageData.data.length);
const pixelBytes = new Uint8ClampedArray(pixelBuffer);
const pixelWords = new Uint32Array(pixelBuffer);
pixelWords.fill(0xff000000);
ctx.fillStyle = "#000";
ctx.fillRect(0, 0, 256, 240);

// --- Audio (off by default, never drives emulation) ---------------------
// Create the context suspended just to learn the real sample rate, so
// the NES APU generates samples at the rate the hardware consumes.
// Nothing plays until the user turns sound on.
let audioCtx = null;
let audioNode = null;
let soundOn = false;
let sampleRate = 44100;
try {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (AC) {
    audioCtx = new AC();
    sampleRate = audioCtx.sampleRate || sampleRate;
  }
} catch (err) {
  audioCtx = null;
}

const audioBatchL = new Float32Array(128);
const audioBatchR = new Float32Array(128);
let audioBatchPos = 0;

function onAudioSample(left, right) {
  if (!soundOn || !audioNode) return;
  audioBatchL[audioBatchPos] = left;
  audioBatchR[audioBatchPos] = right;
  audioBatchPos++;
  if (audioBatchPos >= 128) flushAudio();
}

function flushAudio() {
  if (audioNode && audioBatchPos > 0) {
    audioNode.port.postMessage({
      type: "samples",
      left: audioBatchL.slice(0, audioBatchPos),
      right: audioBatchR.slice(0, audioBatchPos),
    });
  }
  audioBatchPos = 0;
}

const WORKLET_CODE = `
class PlaytestAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 16384;
    this.bufferL = new Float32Array(this.capacity);
    this.bufferR = new Float32Array(this.capacity);
    this.readPos = 0;
    this.writePos = 0;
    this.count = 0;
    this.port.onmessage = (e) => {
      if (e.data.type !== "samples") return;
      const left = e.data.left, right = e.data.right, len = left.length;
      if (this.count + len > this.capacity) {
        const drop = this.count + len - this.capacity;
        this.readPos = (this.readPos + drop) % this.capacity;
        this.count -= drop;
      }
      for (let i = 0; i < len; i++) {
        this.bufferL[this.writePos] = left[i];
        this.bufferR[this.writePos] = right[i];
        this.writePos = (this.writePos + 1) % this.capacity;
      }
      this.count += len;
    };
  }
  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length < 2) return true;
    const outL = output[0], outR = output[1], size = outL.length;
    // Underrun is silence. Never message the main thread, never ask
    // the emulator to run extra frames to catch up.
    const n = Math.min(this.count, size);
    for (let i = 0; i < n; i++) {
      outL[i] = this.bufferL[this.readPos];
      outR[i] = this.bufferR[this.readPos];
      this.readPos = (this.readPos + 1) % this.capacity;
    }
    for (let i = n; i < size; i++) { outL[i] = 0; outR[i] = 0; }
    this.count -= n;
    return true;
  }
}
registerProcessor("playtest-audio-processor", PlaytestAudioProcessor);
`;

async function setSound(on) {
  if (on && !audioCtx) {
    setStatus(currentName + " (audio not available in this browser)");
    return;
  }
  if (on && !audioNode) {
    try {
      const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      await audioCtx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      audioNode = new AudioWorkletNode(audioCtx, "playtest-audio-processor", {
        outputChannelCount: [2],
      });
      audioNode.connect(audioCtx.destination);
    } catch (err) {
      setStatus(currentName + " (audio failed to start: " + err.message + ")");
      return;
    }
  }
  soundOn = on;
  audioBatchPos = 0;
  if (audioCtx) {
    if (on) audioCtx.resume().catch(() => {});
    else audioCtx.suspend().catch(() => {});
  }
  soundBtn.textContent = soundOn ? "Sound: on" : "Sound: off";
  soundBtn.setAttribute("aria-pressed", String(soundOn));
}

// --- Emulator ------------------------------------------------------------
let loaded = false;
let running = false;
let currentName = "";
let currentBytes = null;
let currentKind = "none"; // patched | stock | other | none
let storedRom = false;
let lastWarp = "1-2";
let warpGeneration = 0;
let framesRun = 0;
let autoWarp = true;
try { autoWarp = localStorage.getItem(AUTOWARP_KEY) !== "off"; } catch (err) {}

const nes = new jsnes.NES({
  onFrame(frameBuffer) {
    for (let i = 0; i < frameBuffer.length; i++) {
      pixelWords[i] = 0xff000000 | frameBuffer[i];
    }
  },
  onAudioSample,
  sampleRate,
});

function drawFrame() {
  imageData.data.set(pixelBytes);
  ctx.putImageData(imageData, 0, 0);
}

function runOneFrame() {
  nes.frame();
  framesRun++;
  flushAudio();
}

function setStatus(text) {
  romNameEl.textContent = text;
}

function setRunning(value) {
  running = value;
  pauseBtn.textContent = running ? "Pause" : "Resume";
  accumulator = 0;
  lastTick = null;
}

// Capped accumulator loop. If the tab janks or the display is slow,
// we drop time instead of spiralling into catch-up frames.
let accumulator = 0;
let lastTick = null;
let fpsFrames = 0;
let fpsWindowStart = performance.now();

function tick(now) {
  requestAnimationFrame(tick);
  if (!loaded || !running) {
    lastTick = null;
    return;
  }
  if (lastTick === null) {
    lastTick = now;
    return;
  }
  let dt = now - lastTick;
  lastTick = now;
  if (dt > MAX_FRAME_DT_MS) dt = MAX_FRAME_DT_MS;
  if (dt < 0) dt = 0;
  accumulator += dt;

  pollGamepad();

  let frames = 0;
  try {
    while (accumulator >= FRAME_MS && frames < MAX_FRAMES_PER_TICK) {
      runOneFrame();
      accumulator -= FRAME_MS;
      frames++;
      fpsFrames++;
    }
  } catch (err) {
    setRunning(false);
    setStatus("Emulator error: " + err.message);
    return;
  }
  if (accumulator >= FRAME_MS) accumulator = 0; // drop backlog, stay live
  if (frames > 0) drawFrame();

  if (now - fpsWindowStart >= 500) {
    fpsEl.textContent = Math.round((fpsFrames * 1000) / (now - fpsWindowStart)) + " fps";
    fpsFrames = 0;
    fpsWindowStart = now;
  }
}
requestAnimationFrame(tick);

document.addEventListener("visibilitychange", () => {
  accumulator = 0;
  lastTick = null;
});

function identifyRom(bytes) {
  const mapper = (bytes[6] >> 4) | (bytes[7] & 0xf0);
  const prgKb = bytes[4] * 16;
  if (mapper === 4 && bytes.length > 200000) return "patched";
  if (mapper === 0 && bytes.length <= 49168) return "stock";
  return "other";
}

function describeRom(name, kind) {
  if (kind === "patched") return name + " — patched lighting ROM";
  if (kind === "stock") return name + " — stock ROM, no lighting in this file";
  return name + " — unrecognised ROM type";
}

function showLoadScreen(show) {
  loadScreenEl.style.display = show ? "grid" : "none";
}

function loadRomData(data, name) {
  try {
    nes.loadROM(data);
  } catch (err) {
    setStatus("Could not load " + name + ": " + err.message);
    return false;
  }
  loaded = true;
  currentName = name;
  currentBytes = data;
  currentKind = identifyRom(data);
  setStatus(describeRom(name, currentKind));
  showLoadScreen(false);
  drawFrame();
  setRunning(!document.getElementById("play-view").hidden);
  return true;
}

// Fast-forward warp: fresh boot, set world/area/level in RAM at the
// title screen, press Start, then run the entrance sequence in
// chunks so the page stays responsive. This is the same RAM warp
// the headless harness uses; lighting state is verified after it.
async function warpTo(targetKey) {
  const target = WARP_TARGETS[targetKey];
  if (!target || !currentBytes) {
    setStatus("Open the patched ROM first, then warp.");
    return false;
  }
  lastWarp = targetKey;
  const generation = ++warpGeneration;
  const wasRunning = running;
  setRunning(false);
  setStatus("Warping to " + target.label + "…");
  try {
    nes.loadROM(currentBytes);
  } catch (err) {
    setStatus("Warp failed: " + err.message);
    return false;
  }
  const chunk = async (count, button) => {
    let done = 0;
    while (done < count) {
      if (generation !== warpGeneration) return false;
      const n = Math.min(90, count - done);
      for (let i = 0; i < n; i++) {
        if (button !== undefined) nes.buttonDown(1, button);
        nes.frame();
        framesRun++;
        if (button !== undefined) nes.buttonUp(1, button);
      }
      done += n;
      drawFrame();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return true;
  };
  if (!(await chunk(120))) return false;
  const mem = nes.cpu.mem;
  mem[0x75f] = target.world;
  mem[0x760] = target.area;
  mem[0x75c] = target.level;
  if (!(await chunk(10, jsnes.Controller.BUTTON_START))) return false;
  if (!(await chunk(760))) return false;
  if (generation !== warpGeneration) return false;
  drawFrame();
  fpsFrames = 0;
  fpsWindowStart = performance.now();
  setStatus(describeRom(currentName, currentKind) + " — warped to " + target.label);
  setRunning(!document.getElementById("play-view").hidden);
  return true;
}

// --- IndexedDB: remember the patched ROM in this browser only ------
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(key = DB_KEY) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(DB_STORE).objectStore(DB_STORE).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}
async function idbPut(value, key = DB_KEY) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function idbDelete(key = DB_KEY) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function isNesRom(bytes) {
  return bytes.length > 16 &&
    bytes[0] === 0x4e && bytes[1] === 0x45 && bytes[2] === 0x53 && bytes[3] === 0x1a;
}

async function loadUserFile(file) {
  if (!file) return;
  const data = new Uint8Array(await file.arrayBuffer());
  if (!isNesRom(data)) {
    setStatus(file.name + " is not an iNES ROM (missing NES header).");
    return;
  }
  const kind = identifyRom(data);
  if (!loadRomData(data, file.name)) return;
  if (kind === "patched") {
    try {
      await idbPut({
        name: file.name,
        bytes: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
        savedAt: Date.now(),
      });
      storedRom = true;
      setStatus(describeRom(file.name, kind) + " — remembered in this browser");
    } catch (err) {
      setStatus(describeRom(file.name, kind) + " — could not store locally: " + err.message);
    }
    if (autoWarp) await warpTo("1-2");
  } else if (kind === "stock") {
    setStatus(file.name + " is the stock ROM (mapper 0, " + data.length +
      " bytes) — no lighting in this file. Open smb1-lighting-patched.nes instead.");
  }
}

async function startup() {
  updateAutowarpBtn();
  showLoadScreen(true);
  setStatus("No ROM stored yet — open the patched ROM once");
  try {
    const saved = await idbGet();
    if (saved && saved.bytes) {
      const data = new Uint8Array(saved.bytes);
      if (isNesRom(data) && loadRomData(data, saved.name || "smb1-lighting-patched.nes")) {
        storedRom = true;
        setStatus(describeRom(currentName, currentKind) + " — autoloaded from this browser");
        if (autoWarp && currentKind === "patched") await warpTo("1-2");
        return;
      }
    }
  } catch (err) {
    setStatus("Stored ROM could not be read (" + err.message + "). Open the patched ROM once.");
  }
}

function updateAutowarpBtn() {
  autowarpBtn.textContent = "Auto-warp 1-2: " + (autoWarp ? "on" : "off");
  autowarpBtn.setAttribute("aria-pressed", String(autoWarp));
}

// --- Controls --------------------------------------------------------------
pauseBtn.addEventListener("click", () => {
  if (loaded) setRunning(!running);
  pauseBtn.blur();
});

soundBtn.addEventListener("click", () => {
  setSound(!soundOn);
  soundBtn.blur();
});

document.getElementById("btn-step").addEventListener("click", (e) => {
  e.currentTarget.blur();
  if (!loaded) return;
  setRunning(false);
  try {
    runOneFrame();
    drawFrame();
  } catch (err) {
    setStatus("Emulator error: " + err.message);
  }
});

document.getElementById("btn-reset").addEventListener("click", (e) => {
  e.currentTarget.blur();
  if (!loaded || !currentBytes) return;
  if (autoWarp) {
    warpTo(lastWarp);
    return;
  }
  try {
    nes.loadROM(currentBytes);
    drawFrame();
    setStatus(describeRom(currentName, currentKind));
    setRunning(true);
  } catch (err) {
    setStatus("Reset failed: " + err.message);
  }
});

document.querySelectorAll(".warp[data-warp]").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.currentTarget.blur();
    warpTo(btn.dataset.warp);
  });
});

autowarpBtn.addEventListener("click", () => {
  autoWarp = !autoWarp;
  try { localStorage.setItem(AUTOWARP_KEY, autoWarp ? "on" : "off"); } catch (err) {}
  updateAutowarpBtn();
  autowarpBtn.blur();
});

forgetBtn.addEventListener("click", async () => {
  forgetBtn.blur();
  warpGeneration++;
  try { await idbDelete(); await idbDelete(DB_ORIGINAL_KEY); } catch (err) {}
  storedRom = false;
  loaded = false;
  currentBytes = null;
  currentKind = "none";
  currentName = "";
  setRunning(false);
  pixelWords.fill(0xff000000);
  drawFrame();
  showLoadScreen(true);
  setStatus("Stored ROM forgotten — open the patched ROM once");
});

document.getElementById("btn-shot").addEventListener("click", (e) => {
  e.currentTarget.blur();
  if (!loaded) return;
  const scale = 3;
  const out = document.createElement("canvas");
  out.width = 256 * scale;
  out.height = 240 * scale;
  const outCtx = out.getContext("2d");
  outCtx.imageSmoothingEnabled = false;
  outCtx.drawImage(canvas, 0, 0, out.width, out.height);
  const a = document.createElement("a");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  a.download = "smb-lighting-" + stamp + ".png";
  a.href = out.toDataURL("image/png");
  a.click();
});

document.getElementById("rom-file").addEventListener("change", (e) => {
  loadUserFile(e.target.files[0]);
  e.target.value = "";
});

["dragenter", "dragover"].forEach((type) =>
  stageEl.addEventListener(type, (e) => {
    e.preventDefault();
    stageEl.classList.add("dragging");
  })
);
["dragleave", "drop"].forEach((type) =>
  stageEl.addEventListener(type, (e) => {
    e.preventDefault();
    stageEl.classList.remove("dragging");
  })
);
stageEl.addEventListener("drop", (e) => {
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  loadUserFile(file);
});

// Keyboard. e.code is layout independent; ignore auto-repeat so a held
// key cannot flood buttonDown or toggle pause repeatedly.
const KEY_MAP = {
  ArrowUp: jsnes.Controller.BUTTON_UP,
  ArrowDown: jsnes.Controller.BUTTON_DOWN,
  ArrowLeft: jsnes.Controller.BUTTON_LEFT,
  ArrowRight: jsnes.Controller.BUTTON_RIGHT,
  KeyZ: jsnes.Controller.BUTTON_B,
  KeyY: jsnes.Controller.BUTTON_B,
  KeyX: jsnes.Controller.BUTTON_A,
  Enter: jsnes.Controller.BUTTON_START,
  ControlRight: jsnes.Controller.BUTTON_SELECT,
};

document.addEventListener("keydown", (e) => {
  if (document.getElementById("play-view").hidden) return;
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (e.code === "Space") {
    if (!/INPUT|LABEL/.test(document.activeElement.tagName)) {
      e.preventDefault();
      if (!e.repeat && loaded) setRunning(!running);
    }
    return;
  }
  const button = KEY_MAP[e.code];
  if (button !== undefined) {
    e.preventDefault();
    if (!e.repeat && loaded) nes.buttonDown(1, button);
  }
});

document.addEventListener("keyup", (e) => {
  if (document.getElementById("play-view").hidden) return;
  const button = KEY_MAP[e.code];
  if (button !== undefined) {
    e.preventDefault();
    if (loaded) nes.buttonUp(1, button);
  }
});

window.addEventListener("blur", () => {
  // Never leave buttons stuck down when focus leaves.
  if (!loaded) return;
  Object.values(KEY_MAP).forEach((button) => nes.buttonUp(1, button));
});

// Gamepad, polled inside the frame loop. Standard mapping, positional:
// bottom button is B, right button is A, like the NES pad layout.
const GAMEPAD_MAP = [
  [0, jsnes.Controller.BUTTON_B],
  [1, jsnes.Controller.BUTTON_A],
  [8, jsnes.Controller.BUTTON_SELECT],
  [9, jsnes.Controller.BUTTON_START],
  [12, jsnes.Controller.BUTTON_UP],
  [13, jsnes.Controller.BUTTON_DOWN],
  [14, jsnes.Controller.BUTTON_LEFT],
  [15, jsnes.Controller.BUTTON_RIGHT],
];
let gamepadPrev = {};

function pollGamepad() {
  if (!navigator.getGamepads) return;
  let pads;
  try {
    pads = navigator.getGamepads();
  } catch (err) {
    return;
  }
  const pad = pads && Array.from(pads).find((p) => p && p.connected);
  if (!pad) return;
  const state = {};
  for (const [index, button] of GAMEPAD_MAP) {
    state[button] = !!(pad.buttons[index] && pad.buttons[index].pressed);
  }
  const ax = pad.axes[0] || 0;
  const ay = pad.axes[1] || 0;
  if (ax < -0.5) state[jsnes.Controller.BUTTON_LEFT] = true;
  if (ax > 0.5) state[jsnes.Controller.BUTTON_RIGHT] = true;
  if (ay < -0.5) state[jsnes.Controller.BUTTON_UP] = true;
  if (ay > 0.5) state[jsnes.Controller.BUTTON_DOWN] = true;
  for (const button of Object.keys(state)) {
    if (state[button] && !gamepadPrev[button]) nes.buttonDown(1, Number(button));
    if (!state[button] && gamepadPrev[button]) nes.buttonUp(1, Number(button));
  }
  gamepadPrev = state;
}

// Touch controls.
document.querySelectorAll(".touch button[data-btn]").forEach((btn) => {
  const button = jsnes.Controller[btn.dataset.btn];
  const down = (e) => {
    e.preventDefault();
    if (loaded) nes.buttonDown(1, button);
  };
  const up = (e) => {
    e.preventDefault();
    if (loaded) nes.buttonUp(1, button);
  };
  btn.addEventListener("pointerdown", down);
  btn.addEventListener("pointerup", up);
  btn.addEventListener("pointercancel", up);
  btn.addEventListener("pointerleave", up);
  btn.addEventListener("contextmenu", (e) => e.preventDefault());
});

// Small handle for automated playtest verification.
window.__playtest = {
  get frames() { return framesRun; },
  get running() { return running; },
  get loaded() { return loaded; },
  get storedRom() { return storedRom; },
  get romKind() { return currentKind; },
  get lastWarp() { return lastWarp; },
  nes,
  warpTo,
  state() {
    const m = nes.cpu.mem;
    return {
      operMode: m[0x770], areaType: m[0x74e],
      world: m[0x75f] + 1, level: m[0x75c] + 1,
      lightingActive: m[0x6907], leftWorldCol: m[0x6905], phase: m[0x6900],
      activeLamps: Array.from(m.slice(0x6940, 0x6940 + m[0x690f])),
      marioLight: m[0x6927], enemyLight: m[0x6929],
      oamLamp: Array.from(m.slice(0x260, 0x280)),
    };
  },
};

// --- Tabs + editor bridge -------------------------------------------
function showView(which) {
  document.getElementById("edit-view").hidden = which !== "edit";
  document.getElementById("play-view").hidden = which !== "play";
  document.getElementById("tab-edit").setAttribute("aria-selected", String(which === "edit"));
  document.getElementById("tab-play").setAttribute("aria-selected", String(which === "play"));
  if (which !== "play" && running) setRunning(false);
  if (which === "play" && loaded) setRunning(true);
}
document.getElementById("tab-edit").addEventListener("click", () => showView("edit"));
document.getElementById("tab-play").addEventListener("click", () => showView("play"));

// Warp to an arbitrary target {world, area, level, label} using the
// same RAM warp as the fixed buttons.
async function warpToTarget(target) {
  const key = target.label;
  WARP_TARGETS[key] = target;
  return warpTo(key);
}

window.__lab = {
  showView, warpToTarget, loadRomData, identifyRom, isNesRom,
  idbGet, idbPut, idbDelete, DB_ORIGINAL_KEY,
  async loadBuiltRom(bytes, target) {
    if (!loadRomData(bytes, "smb1-lighting-patched.nes")) return false;
    try {
      await idbPut({ name: "smb1-lighting-patched.nes",
        bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        savedAt: Date.now() });
      storedRom = true;
    } catch (err) {}
    showView("play");
    if (target) await warpToTarget(target);
    return true;
  },
};

startup();
