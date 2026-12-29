"use strict";

// Browser playtest for the SMB1 lighting demo.
// Emulator: JSNES 3.1.0 (Apache-2.0), vendored in vendor/.
// The bundled demo ROM is original code and art from this project.
// ROMs opened by the user are read locally and never uploaded.

const DEMO_URL = "demo.nes";
const DEMO_NAME = "Lighting demo (original art)";

const romNameEl = document.getElementById("rom-name");
const fpsEl = document.getElementById("fps");
const pauseBtn = document.getElementById("btn-pause");
const stageEl = document.getElementById("stage");

let running = false;
let loaded = false;
let currentName = "";

const browser = new jsnes.Browser({
  container: document.getElementById("nes"),
  onError: (err) => {
    setStatus("Emulator error: " + err.message);
    setRunning(false);
  },
});

function setStatus(text) {
  romNameEl.textContent = text;
}

function setRunning(value) {
  running = value;
  pauseBtn.textContent = running ? "Pause" : "Resume";
}

function loadRomData(data, name) {
  try {
    browser.loadROM(data);
  } catch (err) {
    setStatus("Could not load " + name + ": " + err.message);
    return false;
  }
  loaded = true;
  currentName = name;
  setStatus(name);
  setRunning(true);
  browser.fitInParent();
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

pauseBtn.addEventListener("click", () => {
  if (!loaded) return;
  if (running) {
    browser.stop();
    setRunning(false);
  } else {
    browser.start();
    setRunning(true);
  }
});

document.getElementById("btn-step").addEventListener("click", () => {
  if (!loaded) return;
  if (running) {
    browser.stop();
    setRunning(false);
  }
  try {
    browser.nes.frame();
    if (browser._screen && browser._screen.writeBuffer) {
      browser._screen.writeBuffer();
    }
  } catch (err) {
    setStatus("Emulator error: " + err.message);
  }
});

document.getElementById("btn-reset").addEventListener("click", () => {
  if (!loaded) return;
  try {
    browser.nes.reset();
    if (!running) {
      browser.nes.frame();
      if (browser._screen && browser._screen.writeBuffer) {
        browser._screen.writeBuffer();
      }
    }
    setStatus(currentName);
  } catch (err) {
    setStatus("Reset failed: " + err.message);
  }
});

document.getElementById("btn-demo").addEventListener("click", loadDemo);

document.getElementById("btn-shot").addEventListener("click", () => {
  if (!loaded) return;
  const img = browser.screenshot();
  img.onload = () => {
    const scale = 3;
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth * scale;
    canvas.height = img.naturalHeight * scale;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    a.download = "smb-lighting-" + stamp + ".png";
    a.href = canvas.toDataURL("image/png");
    a.click();
  };
});

document.getElementById("rom-file").addEventListener("change", (e) => {
  loadUserFile(e.target.files[0]);
  e.target.value = "";
});

// Drag and drop a ROM anywhere on the stage.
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

// Space pauses. Arrows and space must not scroll the page.
// JSNES handles its own keys (arrows, Z/X, Enter, Right Ctrl).
document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && !/INPUT|BUTTON|LABEL/.test(document.activeElement.tagName)) {
    e.preventDefault();
    pauseBtn.click();
  }
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
    e.preventDefault();
  }
});

// Touch controls.
document.querySelectorAll(".touch button[data-btn]").forEach((btn) => {
  const button = jsnes.Controller[btn.dataset.btn];
  const down = (e) => {
    e.preventDefault();
    if (loaded) browser.nes.buttonDown(1, button);
  };
  const up = (e) => {
    e.preventDefault();
    if (loaded) browser.nes.buttonUp(1, button);
  };
  btn.addEventListener("pointerdown", down);
  btn.addEventListener("pointerup", up);
  btn.addEventListener("pointercancel", up);
  btn.addEventListener("pointerleave", up);
  btn.addEventListener("contextmenu", (e) => e.preventDefault());
});

window.addEventListener("resize", () => browser.fitInParent());

setInterval(() => {
  fpsEl.textContent = loaded && running ? Math.round(browser.nes.getFPS()) + " fps" : "-- fps";
}, 500);

loadDemo();
