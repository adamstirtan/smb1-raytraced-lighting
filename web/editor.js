"use strict";

// Level light editor. Reads level layout + CHR graphics from the
// user's own original ROM, entirely client-side. No Nintendo data
// is bundled in this page; the map you see is drawn from the file
// you open. Layouts are remembered in localStorage; the original
// ROM is remembered in IndexedDB next to the patched playtest ROM.

(function () {
  const $ = (id) => document.getElementById(id);
  const canvas = $("map");
  const ctx = canvas.getContext("2d");
  const statusEl = $("ed-status");
  const wrap = $("map-wrap");
  const panSlider = $("ed-pan");
  const panLabel = $("ed-pan-label");
  const LAYOUT_KEY = "smb-lighting-layout-v1";
  const CELL = 16; // metatile pixels at zoom 1

  // NES master palette (standard RGB approximations).
  const NES_RGB = [
    0x626262,0x001fb2,0x2404c8,0x5200b2,0x730076,0x800024,0x730b00,0x522800,
    0x244400,0x005700,0x005c00,0x005324,0x003c76,0x000000,0x000000,0x000000,
    0xababab,0x0d57ff,0x4b30ff,0x8a13ff,0xbc08d6,0xd21269,0xc72e0c,0x9d5400,
    0x607b00,0x209800,0x00a300,0x009942,0x007db4,0x000000,0x000000,0x000000,
    0xffffff,0x53aeff,0x9085ff,0xd365ff,0xff57ff,0xff5dcf,0xff7757,0xfa9e00,
    0xbdc700,0x7ae700,0x43f611,0x26ef7e,0x2cd5f6,0x4e4e4e,0x000000,0x000000,
    0xffffff,0xb6e1ff,0xced1ff,0xe9c3ff,0xffbcff,0xffbdf4,0xffc6c3,0xffd59a,
    0xe9e681,0xcef481,0xb6fb9a,0xa9fac3,0xa9f0f4,0xb8b8b8,0x000000,0x000000,
  ].map((v) => "#" + v.toString(16).padStart(6, "0"));

  // Stock underground background palettes (for unshaded map) and the
  // lighting brightness ramp (for preview), darkest to brightest.
  const STOCK_PALETTES = [
    [0x0f,0x29,0x1a,0x09],[0x0f,0x3c,0x1c,0x0f],
    [0x0f,0x30,0x21,0x1c],[0x0f,0x27,0x17,0x1c],
  ];
  const RAMP = [
    [0x0f,0x1c,0x0c,0x0f],[0x0f,0x2c,0x1c,0x0f],
    [0x0f,0x30,0x2c,0x1c],[0x0f,0x38,0x28,0x17],
  ];

  const DEFAULT_12 = [8,34,60,86,112,130].map((col) => ({ col, row: 1, radius: 10, type: 0, intensity: 2 }))
    .concat([{ col: 166, row: 1, radius: 11, type: 0, intensity: 2 }]);
  const GENERIC = [8,34,60,86,112,138,164,190]
    .map((col) => ({ col, row: 1, radius: 10, type: 0, intensity: 2 }));

  let originalRom = null;
  let originalName = "";
  let area = null;          // parsed level
  let levelId = "1-2";
  let layout = loadLayout();
  let selected = -1;
  let preview = true;
  let zoom = 2;
  let addMode = false;
  let drag = null;
  let panDrag = null;
  let spaceDown = false;
  let showEnemies = true;
  let undoStack = [];

  function defaultLayout() {
    return { version: 1, levels: { "1-2": structuredClone(DEFAULT_12) } };
  }
  function loadLayout() {
    try {
      const raw = localStorage.getItem(LAYOUT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.levels) return parsed;
      }
    } catch (err) {}
    return defaultLayout();
  }
  function saveLayout() {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch (err) {}
  }
  function lights() {
    if (!layout.levels[levelId]) {
      layout.levels[levelId] = levelId.endsWith("-2")
        ? structuredClone(GENERIC)
        : [4, 30, 56, 82, 108, 134].map((col) =>
            ({ col, row: 3, radius: 10, type: 0, intensity: 2 }));
    }
    return layout.levels[levelId];
  }
  function setStatus(text) { statusEl.textContent = text; }

  // --- Map panning ------------------------------------------------------
  // The map is one wide canvas inside a scroll container. The slider
  // under it is the obvious control; scroll position and slider stay
  // in sync whichever way the user pans (slider, wheel, Space-drag,
  // arrow keys, light list, native scrollbar).
  function syncPan() {
    const max = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
    panSlider.max = String(max);
    panSlider.disabled = max === 0;
    if (document.activeElement !== panSlider) {
      panSlider.value = String(Math.round(wrap.scrollLeft));
    }
    if (area) {
      const col = Math.max(0, Math.min(area.width - 1,
        Math.round((wrap.scrollLeft - 16) / (CELL * zoom))));
      const screens = Math.max(1, Math.ceil(area.width / 16));
      const screen = Math.min(screens, Math.floor(col / 16) + 1);
      panLabel.textContent = `column ${col} of ${area.width} · screen ${screen} of ${screens}`;
    } else {
      panLabel.textContent = "column 0";
    }
  }
  wrap.addEventListener("scroll", syncPan, { passive: true });
  window.addEventListener("resize", syncPan);
  panSlider.addEventListener("input", () => {
    wrap.scrollLeft = Number(panSlider.value);
    syncPan();
  });
  $("ed-pan-start").addEventListener("click", () => { wrap.scrollLeft = 0; syncPan(); });
  $("ed-pan-end").addEventListener("click", () => {
    wrap.scrollLeft = wrap.scrollWidth;
    syncPan();
  });
  function pushUndo() {
    undoStack.push(JSON.stringify(layout));
    if (undoStack.length > 60) undoStack.shift();
  }

  // --- Level list ---------------------------------------------------
  const levelsApi = window.SMBLevels || {};
  const levelList = (levelsApi.EDITOR_LEVELS || [
    { id: "1-2", kind: "underground", world: 1, level: 2, areaNumber: 1 },
    { id: "1-4", kind: "castle", world: 1, level: 4, areaNumber: 4 },
  ]).map((lv) => ({ ...lv, label: lv.id + " " + (lv.kind || "") }));
  const levelSelect = $("ed-level");
  for (const lv of levelList) {
    const opt = document.createElement("option");
    opt.value = lv.id;
    opt.textContent = lv.label || lv.id;
    levelSelect.appendChild(opt);
  }
  levelSelect.value = levelList.some((l) => l.id === "1-2") ? "1-2" : levelList[0].id;
  levelId = levelSelect.value;

  // --- Map rendering --------------------------------------------------
  // area.grid: flat metatile bytes, row-major, area.width x 13.
  // area.metatileTiles: optional array indexed by metatile byte of
  // [tl,tr,bl,br] background tile indices, extracted from the ROM.
  function tilePixels(tileIndex) {
    // Background CHR is the second 4KB of CHR ROM.
    const chrBase = 16 + 32768 + 4096;
    const off = chrBase + tileIndex * 16;
    const px = new Uint8Array(64);
    for (let y = 0; y < 8; y++) {
      const lo = originalRom[off + y];
      const hi = originalRom[off + y + 8];
      for (let x = 0; x < 8; x++) {
        px[y * 8 + x] = ((lo >> (7 - x)) & 1) | (((hi >> (7 - x)) & 1) << 1);
      }
    }
    return px;
  }
  const tileCache = new Map();
  function cachedTile(i) {
    if (!tileCache.has(i)) tileCache.set(i, tilePixels(i));
    return tileCache.get(i);
  }

  function isOccluder(m) {
    if (m === 0x47) return true;
    if (m >= 0x10 && m < 0x16) return true;
    if (m >= 0x51 && m < 0x5f) return true;
    if (m >= 0x61 && m < 0x63) return true;
    if (m >= 0x64 && m < 0x67) return true;
    if (m >= 0xc0 && m < 0xc2) return true;
    if (m === 0xc4) return true;
    return false;
  }

  // Same falloff + Bresenham occlusion as the NES engine.
  function cellLevel(col, row) {
    let best = 0;
    for (const light of lights()) {
      const dx = col - light.col;
      const dy = row - light.row;
      const adx = Math.abs(dx), ady = Math.abs(dy);
      if (adx >= light.radius) continue;
      const d = adx + (ady >> 1);
      let level = 0;
      if (d <= light.radius - 7) level = 3;
      else if (d <= light.radius - 4) level = 2;
      else if (d <= light.radius) level = 1;
      level = Math.min(level, light.intensity ?? 2);
      if (level <= best) continue;
      if (adx >= 2 || ady >= 2) {
        if (occluded(light.col, light.row, col, row)) continue;
      }
      best = level;
    }
    return best;
  }
  function occluded(x0, y0, x1, y1) {
    const dx = x1 - x0, dy = y1 - y0;
    const adx = Math.abs(dx), ady = Math.abs(dy);
    const colMajor = adx >= ady;
    const major = colMajor ? adx : ady;
    const minor = colMajor ? ady : adx;
    const sc = dx < 0 ? -1 : 1, sr = dy < 0 ? -1 : 1;
    let posC = x0, posR = y0;
    let err = minor * 2 - major;
    for (let step = 0; step < major - 1; step++) {
      if (colMajor) {
        posC += sc;
        if (err >= 0) { posR += sr; err -= major * 2; }
      } else {
        posR += sr;
        if (err >= 0) { posC += sc; err -= major * 2; }
      }
      err += minor * 2;
      if (posR >= 0 && posR < 13 && posC >= 0 && posC < area.width) {
        if (isOccluder(area.grid[posR * area.width + posC])) return true;
      }
    }
    return false;
  }

  function render() {
    if (!area || !originalRom) return;
    const w = area.width, h = 13;
    canvas.width = w * CELL * zoom;
    canvas.height = h * CELL * zoom;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const px = zoom; // one CHR pixel
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const m = area.grid[row * w + col];
        if (!m) {
          if (preview) {
            ctx.fillStyle = NES_RGB[RAMP[cellLevel(col, row)][0]];
            ctx.fillRect(col * CELL * zoom, row * CELL * zoom, CELL * zoom, CELL * zoom);
          }
          continue;
        }
        const group = m >> 6;
        const pal = preview ? RAMP[cellLevel(col, row)] : ((area.palette && area.palette.palettes[group]) || STOCK_PALETTES[group]);
        const tiles = area.metatileTiles && area.metatileTiles[m];
        if (!tiles) {
          ctx.fillStyle = NES_RGB[pal[2]];
          ctx.fillRect(col * CELL * zoom, row * CELL * zoom, CELL * zoom, CELL * zoom);
          continue;
        }
        for (let q = 0; q < 4; q++) {
          const pixels = cachedTile(tiles[q]);
          const ox = col * CELL + (q % 2) * 8;
          const oy = row * CELL + ((q / 2) | 0) * 8;
          for (let y = 0; y < 8; y++) {
            for (let x = 0; x < 8; x++) {
              const v = pixels[y * 8 + x];
              ctx.fillStyle = NES_RGB[pal[v]];
              ctx.fillRect((ox + x) * px, (oy + y) * px, px, px);
            }
          }
        }
      }
    }
    // Enemy spawn markers (teal circles, see legend in the rail).
    if (showEnemies && area.enemies) {
      ctx.fillStyle = "rgba(57,194,176,.9)";
      for (const e of area.enemies) {
        ctx.beginPath();
        ctx.arc((e.col * CELL + 8) * zoom, (e.row * CELL + 8) * zoom, 3 * zoom, 0, 7);
        ctx.fill();
      }
    }
    // Lights.
    lights().forEach((light, i) => {
      const cx = (light.col * CELL + 8) * zoom;
      const cy = (light.row * CELL + 8) * zoom;
      if (preview) {
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, light.radius * CELL * zoom * 0.7);
        grad.addColorStop(0, "rgba(242,176,74,.20)");
        grad.addColorStop(1, "rgba(242,176,74,0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, light.radius * CELL * zoom * 0.7, 0, 7);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(cx, cy, 7 * zoom, 0, 7);
      ctx.fillStyle = i === selected ? "#f2b04a" : "rgba(242,176,74,.75)";
      ctx.fill();
      ctx.lineWidth = Math.max(1, zoom);
      ctx.strokeStyle = i === selected ? "#fff" : "#241703";
      ctx.stroke();
      ctx.fillStyle = "#241703";
      ctx.font = `bold ${7 * zoom}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), cx, cy + 0.5);
    });
    renderList();
    renderProps();
    syncPan();
  }

  function renderList() {
    const list = $("ed-list");
    list.innerHTML = "";
    lights().forEach((light, i) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = i === selected ? "selected" : "";
      btn.textContent = `${i + 1}. col ${light.col}, row ${light.row}, radius ${light.radius}`;
      btn.addEventListener("click", () => { select(i, true); });
      li.appendChild(btn);
      list.appendChild(li);
    });
    if (!lights().length) {
      const li = document.createElement("li");
      li.className = "note";
      li.textContent = "No lights. The level will sit at dim ambient.";
      list.appendChild(li);
    }
  }

  function renderProps() {
    const light = lights()[selected];
    $("ed-none").hidden = !!light;
    $("ed-props").hidden = !light;
    if (!light) return;
    $("ed-type").value = String(light.type ?? 0);
    $("ed-radius").value = light.radius;
    $("ed-radius-val").textContent = light.radius;
    $("ed-intensity").value = light.intensity ?? 2;
    $("ed-intensity-val").textContent = light.intensity ?? 2;
    $("ed-pos").textContent =
      `World column ${light.col}, row ${light.row}. ` +
      `Screen ${(light.col / 16).toFixed(1)} of the level.`;
  }

  function select(i, scroll) {
    selected = i;
    render();
    if (scroll && lights()[i]) {
      wrap.scrollLeft = Math.max(0, lights()[i].col * CELL * zoom - wrap.clientWidth / 2);
      syncPan();
    }
  }

  function parseCurrent() {
    if (!originalRom) return;
    try {
      const parsed = levelsApi.parseArea(originalRom, levelId);
      const grid = new Uint8Array(parsed.width * 13);
      for (let r = 0; r < 13; r++)
        for (let c = 0; c < parsed.width; c++) grid[r * parsed.width + c] = parsed.rows[r][c];
      const gfxTable = levelsApi.getMetatileGraphicsTable(originalRom);
      const metatileTiles = gfxTable.map((g) =>
        g && g.valid ? [g.tiles[0], g.tiles[2], g.tiles[1], g.tiles[3]] : null);
      const lv = levelList.find((l) => l.id === levelId) || {};
      area = { ...parsed, grid, metatileTiles,
        enemies: (parsed.enemies || []).filter((e) => e.kind === "enemy")
          .map((e) => ({ ...e, row: Math.min(12, e.row) })),
        warp: { world: (lv.world || 1) - 1, area: lv.areaNumber ?? 1,
                level: (lv.level || 2) - 1, label: levelId } };
    } catch (err) {
      setStatus("Could not parse level " + levelId + ": " + err.message);
      return;
    }
    selected = lights().length ? 0 : -1;
    render();
    wrap.scrollLeft = 0;
    syncPan();
    setStatus(`${levelId}: ${area.width} columns wide, ${lights().length} lights. ` +
      "Drag the slider under the map to pan. Click a tile to place a light, drag amber lamps to move them. " +
      "Teal circles are enemy spawn markers.");
  }

  // --- ROM loading ----------------------------------------------------
  async function loadOriginal(data, name, remember) {
    const lab = window.__lab;
    if (!lab.isNesRom(data)) { setStatus(name + " is not an iNES ROM."); return; }
    const kind = lab.identifyRom(data);
    if (kind === "patched") {
      setStatus(name + " is the patched build. The editor needs the original 40 KB ROM.");
      return;
    }
    if (kind !== "stock") {
      setStatus(name + " does not look like the stock SMB1 ROM (mapper 0, 40 KB).");
      return;
    }
    originalRom = data;
    originalName = name;
    tileCache.clear();
    $("ed-load-screen").style.display = "none";
    document.getElementById("rom-name").textContent = name + " — original ROM, editor ready";
    if (remember) {
      try {
        await lab.idbPut({ name, bytes: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), savedAt: Date.now() },
          lab.DB_ORIGINAL_KEY);
      } catch (err) {}
    }
    parseCurrent();
  }

  $("ed-rom-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) loadOriginal(new Uint8Array(await file.arrayBuffer()), file.name, true);
  });

  // --- Pointer editing --------------------------------------------------
  function eventCell(e) {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);
    return {
      col: Math.floor(x / (CELL * zoom)),
      row: Math.floor(y / (CELL * zoom)),
      px: x / zoom, py: y / zoom,
    };
  }
  function lightAt(cell) {
    let best = -1, bestDist = 1e9;
    lights().forEach((light, i) => {
      const d = Math.hypot(light.col * CELL + 8 - cell.px, light.row * CELL + 8 - cell.py);
      if (d < 12 && d < bestDist) { best = i; bestDist = d; }
    });
    return best;
  }
  function enemyAt(cell) {
    if (!showEnemies || !area || !area.enemies) return null;
    for (const e of area.enemies) {
      if (Math.hypot(e.col * CELL + 8 - cell.px, e.row * CELL + 8 - cell.py) < 10) return e;
    }
    return null;
  }
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => {
    if (!area) return;
    canvas.focus();
    // Pan drag: hold Space, or middle / right mouse button. This is
    // checked first so a pan never places or moves a light.
    if (spaceDown || e.button === 1 || e.button === 2) {
      e.preventDefault();
      panDrag = { x: e.clientX, scrollLeft: wrap.scrollLeft };
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add("panning");
      return;
    }
    if (e.button !== 0) return;
    const cell = eventCell(e);
    const hit = lightAt(cell);
    if (hit >= 0 && !addMode) {
      selected = hit;
      drag = { index: hit, moved: false };
      canvas.setPointerCapture(e.pointerId);
      render();
      return;
    }
    if (lights().length >= 16) {
      setStatus("16 lights is the per-level capacity. Delete one before adding another.");
      return;
    }
    // Place a new light on the clicked tile.
    pushUndo();
    const light = {
      col: Math.max(0, Math.min(area.width - 1, cell.col)),
      row: Math.max(0, Math.min(12, cell.row)),
      radius: 10, type: 0, intensity: 2,
    };
    lights().push(light);
    lights().sort((a, b) => a.col - b.col);
    selected = lights().indexOf(light);
    addMode = false;
    $("ed-add").classList.remove("armed");
    saveLayout();
    render();
    setStatus(`Light placed at column ${light.col}, row ${light.row}. Drag to move, radius in the side panel.`);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (panDrag) {
      wrap.scrollLeft = panDrag.scrollLeft - (e.clientX - panDrag.x);
      syncPan();
      return;
    }
    if (!area) return;
    if (!drag) {
      // Hover hints: cursor + tooltip name what is under the pointer.
      const cell = eventCell(e);
      const hit = lightAt(cell);
      const enemy = hit < 0 ? enemyAt(cell) : null;
      canvas.style.cursor = spaceDown ? "grab" : hit >= 0 ? "grab" : "crosshair";
      canvas.title = hit >= 0
        ? `Light ${hit + 1} at column ${lights()[hit].col}, row ${lights()[hit].row}. Drag to move.`
        : enemy
          ? `Enemy spawn marker (type id ${enemy.type}) at column ${enemy.col}, row ${enemy.row}. Not a light.`
          : "";
      return;
    }
    const cell = eventCell(e);
    const light = lights()[drag.index];
    const col = Math.max(0, Math.min(area.width - 1, cell.col));
    const row = Math.max(0, Math.min(12, cell.row));
    if (col !== light.col || row !== light.row) {
      if (!drag.moved) { pushUndo(); drag.moved = true; }
      light.col = col; light.row = row;
      render();
    }
  });
  function endPan() {
    panDrag = null;
    canvas.classList.remove("panning");
  }
  canvas.addEventListener("pointerup", () => {
    if (panDrag) { endPan(); return; }
    if (drag && drag.moved) {
      const light = lights()[drag.index];
      lights().sort((a, b) => a.col - b.col);
      selected = lights().indexOf(light);
      saveLayout();
      render();
    }
    drag = null;
  });
  canvas.addEventListener("pointercancel", () => { endPan(); drag = null; });
  // Horizontal wheel / trackpad swipe, and Shift+vertical wheel, pan
  // the map. Plain vertical wheel is left alone so the page rails
  // still scroll normally.
  canvas.addEventListener("wheel", (e) => {
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (!e.shiftKey && !horizontal) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1;
    wrap.scrollLeft += (e.shiftKey && !horizontal ? e.deltaY : e.deltaX) * unit;
    syncPan();
  }, { passive: false });
  canvas.addEventListener("keydown", (e) => {
    if ((e.key === "Delete" || e.key === "Backspace") && selected >= 0) {
      e.preventDefault();
      deleteSelected();
      return;
    }
    if (e.code === "Space") {
      e.preventDefault();
      spaceDown = true;
      canvas.classList.add("pan-ready");
      canvas.style.cursor = "grab";
      return;
    }
    const step = CELL * zoom * (e.shiftKey ? 16 : 8);
    if (e.key === "ArrowRight") { e.preventDefault(); wrap.scrollLeft += step; }
    else if (e.key === "ArrowLeft") { e.preventDefault(); wrap.scrollLeft -= step; }
    else if (e.key === "Home") { e.preventDefault(); wrap.scrollLeft = 0; }
    else if (e.key === "End") { e.preventDefault(); wrap.scrollLeft = wrap.scrollWidth; }
    else return;
    syncPan();
  });
  canvas.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      spaceDown = false;
      canvas.classList.remove("pan-ready");
      canvas.style.cursor = "";
    }
  });
  window.addEventListener("blur", () => {
    spaceDown = false;
    canvas.classList.remove("pan-ready");
    endPan();
  });
  function deleteSelected() {
    if (selected < 0) return;
    pushUndo();
    lights().splice(selected, 1);
    selected = Math.min(selected, lights().length - 1);
    saveLayout();
    render();
    setStatus("Light deleted. Undo brings it back.");
  }

  // --- Toolbar ------------------------------------------------------------
  levelSelect.addEventListener("change", () => {
    levelId = levelSelect.value;
    parseCurrent();
  });
  $("ed-add").addEventListener("click", (e) => {
    addMode = !addMode;
    e.currentTarget.classList.toggle("armed", addMode);
    setStatus(addMode ? "Click a tile in the map to place the light." :
      "Add mode off. Clicking a tile still places a light.");
  });
  $("ed-undo").addEventListener("click", () => {
    const prev = undoStack.pop();
    if (!prev) { setStatus("Nothing to undo."); return; }
    layout = JSON.parse(prev);
    selected = Math.min(selected, lights().length - 1);
    saveLayout();
    render();
    setStatus("Undone.");
  });
  $("ed-preview").addEventListener("click", (e) => {
    preview = !preview;
    e.currentTarget.textContent = "Preview: " + (preview ? "on" : "off");
    e.currentTarget.setAttribute("aria-pressed", String(preview));
    render();
  });
  $("ed-zoom").addEventListener("input", (e) => {
    // Keep the column at the centre of the view centred across zoom.
    const centreCol = (wrap.scrollLeft + wrap.clientWidth / 2) / (CELL * zoom);
    zoom = Number(e.target.value);
    render();
    wrap.scrollLeft = Math.max(0, centreCol * CELL * zoom - wrap.clientWidth / 2);
    syncPan();
  });
  $("ed-enemies").addEventListener("change", (e) => {
    showEnemies = e.target.checked;
    render();
    setStatus(showEnemies
      ? "Enemy spawn markers shown: the teal circles are where enemies appear."
      : "Enemy spawn markers hidden.");
  });
  $("ed-delete").addEventListener("click", deleteSelected);
  $("ed-radius").addEventListener("input", (e) => {
    const light = lights()[selected];
    if (!light) return;
    light.radius = Number(e.target.value);
    saveLayout(); render();
  });
  $("ed-intensity").addEventListener("input", (e) => {
    const light = lights()[selected];
    if (!light) return;
    light.intensity = Number(e.target.value);
    saveLayout(); render();
  });
  $("ed-type").addEventListener("change", (e) => {
    const light = lights()[selected];
    if (light) { light.type = Number(e.target.value); saveLayout(); render(); }
  });
  $("ed-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(layout, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "smb-lighting-layout.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $("ed-import-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || !parsed.levels) throw new Error("missing levels object");
      pushUndo();
      layout = parsed;
      selected = lights().length ? 0 : -1;
      saveLayout();
      render();
      setStatus("Layout loaded from " + file.name + ".");
    } catch (err) {
      setStatus("Could not load layout: " + err.message);
    }
  });

  // --- Build ----------------------------------------------------------------
  async function buildRom() {
    if (!originalRom) {
      setStatus("Open the original ROM first, then build.");
      return null;
    }
    const patcher = window.SmbLightingPatcher ||
      (window.buildPatchedRom ? { buildPatchedRom: window.buildPatchedRom } : null);
    if (!patcher || !patcher.buildPatchedRom) {
      setStatus("Patcher module did not load. Hard refresh and try again.");
      return null;
    }
    // Make sure every edited level is present in the layout object.
    lights();
    saveLayout();
    setStatus("Building patched ROM in your browser…");
    const bytes = await patcher.buildPatchedRom(originalRom, layout);
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  }
  $("ed-build").addEventListener("click", async () => {
    try {
      const bytes = await buildRom();
      if (!bytes) return;
      const blob = new Blob([bytes], { type: "application/octet-stream" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "smb1-lighting-patched.nes";
      a.click();
      URL.revokeObjectURL(a.href);
      setStatus(`Built smb1-lighting-patched.nes (${bytes.length} bytes) with your ${levelId} layout. Downloaded.`);
    } catch (err) {
      setStatus("Build failed: " + err.message);
    }
  });
  $("ed-build-play").addEventListener("click", async () => {
    try {
      const bytes = await buildRom();
      if (!bytes) return;
      const lv = levelList.find((l) => l.id === levelId) || {};
      const target = lv.warp || area?.warp || { world: 0, area: 1, level: 1, label: levelId };
      setStatus("Built. Loading into the emulator, warped to " + levelId + "…");
      await window.__lab.loadBuiltRom(bytes, { ...target, label: levelId });
    } catch (err) {
      setStatus("Build failed: " + err.message);
    }
  });

  // --- Startup ---------------------------------------------------------------
  (async function startup() {
    try {
      const saved = await window.__lab.idbGet(window.__lab.DB_ORIGINAL_KEY);
      if (saved && saved.bytes) {
        await loadOriginal(new Uint8Array(saved.bytes), saved.name || "original.nes", false);
        if (originalRom) setStatus(`Original ROM autoloaded from this browser. Editing ${levelId}, ${lights().length} lights.`);
        return;
      }
    } catch (err) {}
    setStatus("Load the original ROM to start placing lights. Your layout is remembered either way.");
  })();

  // Verification handle.
  window.__editor = {
    get levelId() { return levelId; },
    get area() { return area; },
    get layout() { return layout; },
    get selected() { return selected; },
    get hasRom() { return !!originalRom; },
    get showEnemies() { return showEnemies; },
    get scrollLeft() { return wrap.scrollLeft; },
    lights, render, parseCurrent, buildRom, loadOriginal, syncPan,
    setLevel(id) { levelId = id; levelSelect.value = id; parseCurrent(); },
  };
})();
