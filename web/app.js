"use strict";

// Browser playtest for the SMB1 lighting demo.
// Emulator core: JSNES 3.1.0 (Apache-2.0), vendored in vendor/.
// We deliberately do NOT use jsnes.Browser: its frame timer spawns
// setTimeout catch-up frames and its audio layer runs extra emulation
// frames on every buffer underrun. On some browsers (Safari, 48 kHz
// audio, high-refresh displays) that feedback loop can saturate the
// main thread and freeze the page. This player owns its loop instead:
// capped accumulator, max frames per tick, audio off by default and
// never allowed to drive emulation.
// The bundled demo ROM is original code and art from this project.
// ROMs opened by the user are read locally and never uploaded.

const DEMO_URL = "demo.nes";
const DEMO_NAME = "Lighting demo (original art)";
const FRAME_MS = 1000 / 60.098;
const MAX_FRAMES_PER_TICK = 3;
const MAX_FRAME_DT_MS = 100;

const romNameEl = document.getElementById("rom-name");
const fpsEl = document.getElementById("fps");
const pauseBtn = document.getElementById("btn-pause");
const soundBtn = document.getElementById("btn-sound");
const stageEl = document.getElementById("stage");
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
let framesRun = 0;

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

function loadRomData(data, name) {
  try {
    nes.loadROM(data);
  } catch (err) {
    setStatus("Could not load " + name + ": " + err.message);
    return false;
  }
  loaded = true;
  currentName = name;
  setStatus(name);
  setRunning(true);
  return true;
}

async function loadDemo() {
  setStatus("Loading demo…");
  try {
    const res = await fetch(DEMO_URL);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = new Uint8Array(await res.arrayBuffer());
    loadRomData(data, DEMO_NAME);
  } catch (err) {
    setStatus("Demo failed to load (" + err.message + "). Serve this folder over HTTP, file:// blocks fetch.");
  }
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
  // Read and run entirely in this tab. Nothing is uploaded.
  loadRomData(data, file.name + " (local file)");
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
  if (!loaded) return;
  try {
    nes.reset();
    if (!running) {
      runOneFrame();
      drawFrame();
    }
    setStatus(currentName);
  } catch (err) {
    setStatus("Reset failed: " + err.message);
  }
});

document.getElementById("btn-demo").addEventListener("click", (e) => {
  e.currentTarget.blur();
  loadDemo();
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
  nes,
};

loadDemo();
