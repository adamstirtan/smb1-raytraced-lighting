// Build the MMC3 lighting-patched SMB1 ROM in the browser from the
// user's own original ROM, injecting an edited light layout.
//
// This is a JavaScript port of tools/build_patched.py. With the
// default layout its output is byte-for-byte identical to the
// Python build (tools/test_patcher.js checks the hashes). The
// assembled lighting engine comes from web/engine-blob.js, which
// tools/gen_engine_blob.py generates from src/lighting.s and
// src/stage2.s; load that script before this one.
//
// API:
//   buildPatchedRom(baseBytes, lightLayout) -> Uint8Array
//     baseBytes: the original 40976-byte SMB1 ROM (Uint8Array,
//       ArrayBuffer, or plain array). Patch sites are asserted
//       against the expected stock bytes, so the wrong ROM fails
//       loudly instead of producing a corrupt result.
//     lightLayout: optional, see below. Omit it (or pass {}) for
//       the default layout exactly as the Python build ships.
//   defaultLayout() -> a fresh copy of the default layout, for
//     seeding the editor.
//   DEFAULT_LAYOUT, CAPACITY_PER_LEVEL, SLOT_COUNT: constants.
//
// Layout model:
//   {
//     version: 1,
//     levels: {
//       "1-2": [{ col, row, radius, type, intensity }, ...],
//       "1-4": [...]
//     }
//   }
// Keys are "<world>-2" (underground) and "<world>-4" (castle) for
// worlds 1..8, plus "generic-underground" for the bonus-area
// table. Any other key throws: those areas have no light table,
// and silently storing lights that can never turn on would lie.
// Levels absent from the layout keep their embedded defaults
// (1-2 hand-placed, other underground generic spacing, castles
// empty), so a partial layout only overrides what it names.
//
// Light fields: col is the world metatile column (0..255,
// required), row the metatile row (0..12, default 1, just under
// the top brick row; the fixture hangs from the block above, so
// row 0 lights have no fixture), radius the glow reach (1..32,
// default 10), type 0 only in this phase (fixed lamp; other types
// throw rather than being stored inactive), intensity 1..3
// (default 2, the original falloff; 1 dims, 3 brightens by
// shifting the effective distance two metatiles). At most 16
// lights per level; more throws. Entries are sorted by col, then
// row, before injection; the input layout is not mutated.
//
// Castle honesty: a castle level with lights runs the same
// engine as underground, with the brightness ramp palette queued
// dynamically. Material colours there are sacrificed for the ramp
// exactly as underground, and lava is not emissive. A castle with
// an empty (or absent) table stays completely stock, because the
// stock castle palette stripe in ROM is never touched. An empty
// underground table still runs the engine at ambient level.
(function (global) {
  "use strict";

  // Underground background palettes redefined as brightness ramp.
  // Keep in sync with PALETTE_RAMP in tools/build_patched.py, and
  // with levels 0..2 of castleRamp in src/lighting.s.
  var PALETTE_RAMP = [
    0x0f, 0x1c, 0x0c, 0x0f, // ambient: dim but readable, mood
    0x0f, 0x2c, 0x1c, 0x0f, // glow at the edge of a lamp pool
    0x0f, 0x30, 0x2c, 0x1c, // lit
    0x0f, 0x38, 0x28, 0x17, // bright, warm lamp pool
  ];

  // Original ceiling lamp fixture, 16x16 across four 8x8 sprites,
  // indices 0-3. Palette 1 colours: 1 cyan, 2 pale yellow, 3 brown.
  var LAMP_ART = [
    ".......33.......",
    ".......33.......",
    "....33333333....",
    "..333333333333..",
    ".33222222222233.",
    "3322222222222233",
    "3322222222222233",
    ".33222222222233.",
    "..333333333333..",
    "....22222222....",
    "................",
    ".....2....2.....",
    "................",
    "................",
    "................",
    "................",
  ];

  var CAPACITY_PER_LEVEL = 16;
  var SLOT_COUNT = 17;
  var GENERIC_SLOT = 16;

  function defaultLayout() {
    return {
      version: 1,
      levels: {
        "1-2": [
          { col: 8, row: 1, radius: 10, type: 0, intensity: 2 },
          { col: 34, row: 1, radius: 10, type: 0, intensity: 2 },
          { col: 60, row: 1, radius: 10, type: 0, intensity: 2 },
          { col: 86, row: 1, radius: 10, type: 0, intensity: 2 },
          { col: 112, row: 1, radius: 10, type: 0, intensity: 2 },
          { col: 130, row: 1, radius: 10, type: 0, intensity: 2 },
          { col: 166, row: 1, radius: 11, type: 0, intensity: 2 },
        ],
        "1-4": [],
      },
    };
  }
  var DEFAULT_LAYOUT = defaultLayout();
  Object.freeze(DEFAULT_LAYOUT.levels["1-2"]);
  Object.freeze(DEFAULT_LAYOUT.levels["1-4"]);
  Object.freeze(DEFAULT_LAYOUT.levels);
  Object.freeze(DEFAULT_LAYOUT);

  function getEngine() {
    if (global.SmbLightingEngineBlob) return global.SmbLightingEngineBlob;
    if (typeof require === "function") {
      try {
        return require("./engine-blob.js");
      } catch (err) {
        // fall through to the clear error below
      }
    }
    throw new Error(
      "SmbLightingEngineBlob is missing: load web/engine-blob.js " +
        "before web/patcher.js (regenerate it with `make engine-blob`)");
  }

  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function decodeBase64(text) {
    var clean = text.replace(/[^A-Za-z0-9+/=]/g, "");
    var out = [];
    var acc = 0;
    var bits = 0;
    for (var i = 0; i < clean.length; i++) {
      var ch = clean[i];
      if (ch === "=") break;
      var val = B64.indexOf(ch);
      if (val < 0) throw new Error("invalid base64 in engine blob");
      acc = (acc << 6) | val;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push((acc >> bits) & 0xff);
      }
    }
    return new Uint8Array(out);
  }

  function encodeTile(rows) {
    // One 8x8 tile, rows of 8 characters, indices 0-3.
    var out = [];
    for (var plane = 0; plane < 2; plane++) {
      for (var r = 0; r < rows.length; r++) {
        var byte = 0;
        for (var x = 0; x < 8; x++) {
          var ch = rows[r][x];
          var idx = ch === "." ? 0 : ch.charCodeAt(0) - 48;
          if ((idx >> plane) & 1) byte |= 1 << (7 - x);
        }
        out.push(byte);
      }
    }
    return out;
  }

  function hex(bytes) {
    return Array.prototype.map
      .call(bytes, function (b) {
        return ("0" + b.toString(16)).slice(-2);
      })
      .join(" ");
  }

  // Patch one stock quarter, asserting the original bytes first,
  // exactly as tools/build_patched.py does.
  function patch(prg, addr, expected, replacement, label, base) {
    base = base || 0x8000;
    var off = addr - base;
    var actual = prg.slice(off, off + expected.length);
    for (var i = 0; i < expected.length; i++) {
      if (actual[i] !== expected[i]) {
        throw new Error(
          "patch assertion failed at $" + addr.toString(16).toUpperCase() +
            " (" + label + "): expected " + hex(expected) +
            ", found " + hex(actual) +
            ". This is not the targeted SMB1 ROM revision.");
      }
    }
    prg.set(replacement, off);
  }

  function slotForLevelKey(key) {
    if (key === "generic-underground") return GENERIC_SLOT;
    var m = /^([1-8])-([24])$/.exec(key);
    if (!m) {
      throw new Error(
        'unsupported light level "' + key + '": only "<world>-2" ' +
          '(underground), "<world>-4" (castle) for worlds 1..8, and ' +
          '"generic-underground" have light tables');
    }
    var world = Number(m[1]) - 1;
    return world * 2 + (m[2] === "4" ? 1 : 0);
  }

  function intField(light, name, fallback, min, max, where) {
    var value = light[name] === undefined ? fallback : light[name];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new RangeError(
        where + ": " + name + " must be an integer " + min + ".." + max +
          ", got " + JSON.stringify(light[name]));
    }
    return value;
  }

  function normalizeLight(light, where) {
    if (!light || typeof light !== "object") {
      throw new TypeError(where + ": light must be an object");
    }
    if (light.col === undefined) {
      throw new RangeError(where + ": col is required");
    }
    var type = intField(light, "type", 0, 0, 15, where);
    if (type !== 0) {
      throw new RangeError(
        where + ": type " + type + " is not supported yet; " +
          "only type 0 (fixed lamp) exists in this phase");
    }
    return {
      col: intField(light, "col", 0, 0, 255, where),
      row: intField(light, "row", 1, 0, 12, where),
      radius: intField(light, "radius", 10, 1, 32, where),
      type: type,
      intensity: intField(light, "intensity", 2, 1, 3, where),
    };
  }

  // Overwrite the named table slots in a copy of the RAM code blob.
  function injectLayout(ramCode, engine, lightLayout) {
    if (lightLayout === undefined || lightLayout === null) return;
    if (typeof lightLayout !== "object") {
      throw new TypeError("lightLayout must be an object");
    }
    if (lightLayout.version !== undefined && lightLayout.version !== 1) {
      throw new RangeError(
        "unsupported light layout version " +
          JSON.stringify(lightLayout.version) + "; expected 1");
    }
    var levels = lightLayout.levels || {};
    if (typeof levels !== "object") {
      throw new TypeError("lightLayout.levels must be an object");
    }
    var off = engine.lightTableOffset;
    var magic = String.fromCharCode(
      ramCode[off], ramCode[off + 1], ramCode[off + 2], ramCode[off + 3]);
    if (magic !== "SMBL" || ramCode[off + 4] !== engine.version ||
        ramCode[off + 5] !== engine.slotCount ||
        ramCode[off + 6] !== engine.capacityPerLevel ||
        ramCode[off + 7] !== engine.entrySize) {
      throw new Error(
        "engine blob light table header mismatch; regenerate " +
          "web/engine-blob.js with `make engine-blob`");
    }
    Object.keys(levels).forEach(function (key) {
      var slot = slotForLevelKey(key);
      var lights = levels[key];
      if (!Array.isArray(lights)) {
        throw new TypeError('lightLayout.levels["' + key + '"] must be an array');
      }
      if (lights.length > engine.capacityPerLevel) {
        throw new RangeError(
          'level "' + key + '" has ' + lights.length + " lights; " +
            "capacity is " + engine.capacityPerLevel + " per level");
      }
      var normalized = lights.map(function (light, i) {
        return normalizeLight(light, 'level "' + key + '" light ' + i);
      });
      normalized.sort(function (a, b) {
        return a.col - b.col || a.row - b.row;
      });
      var slotOff = off + 8 + slot * engine.slotSize;
      ramCode.fill(0, slotOff, slotOff + engine.slotSize);
      ramCode[slotOff] = normalized.length;
      normalized.forEach(function (light, i) {
        var e = slotOff + 1 + i * engine.entrySize;
        ramCode[e] = light.col;
        ramCode[e + 1] = light.row;
        ramCode[e + 2] = light.radius;
        ramCode[e + 3] = (light.intensity << 4) | light.type;
      });
    });
  }

  function buildPatchedRom(baseBytes, lightLayout) {
    var base =
      baseBytes instanceof Uint8Array
        ? baseBytes
        : new Uint8Array(baseBytes);
    if (base.length !== 40976) {
      throw new Error(
        "base ROM size " + base.length + ", expected 40976 " +
          "(the original 32KB PRG + 8KB CHR SMB1 ROM)");
    }
    if (base[0] !== 0x4e || base[1] !== 0x45 || base[2] !== 0x53 ||
        base[3] !== 0x1a) {
      throw new Error("base ROM has no NES header");
    }
    var engine = getEngine();
    var ramCode = decodeBase64(engine.ramCodeBase64);
    var stage2 = decodeBase64(engine.stage2Base64);
    if (ramCode.length !== engine.ramCodeLength ||
        stage2.length !== engine.stage2Length) {
      throw new Error("engine blob length mismatch; regenerate it");
    }
    injectLayout(ramCode, engine, lightLayout);

    var stockPrg = base.slice(16, 16 + 32768);
    var stockChr = base.slice(16 + 32768, 16 + 32768 + 8192);
    var quarters = [];
    for (var q = 0; q < 4; q++) {
      quarters.push(stockPrg.slice(q * 8192, (q + 1) * 8192));
    }

    // --- patches to stock quarters (mirrors build_patched.py) ---
    var q0 = quarters[0];
    var q3 = quarters[3];
    // Stock reset entry jumps to the fixed init stub.
    patch(q0, 0x8000, [0x78, 0xd8, 0xa9], [0x4c, 0x92, 0xe3],
      "stock reset entry");
    // Per-frame hook: JSR OperModeExecutionTree -> JSR $6000 wrapper.
    patch(q0, 0x8175, [0x20, 0x12, 0x82], [0x20, 0x00, 0x60], "frame hook");
    // Underground palette stripe: replace 16 background palette bytes.
    patch(q0, 0x8cec, [0x3f, 0x00, 0x20], [0x3f, 0x00, 0x20], "palette header");
    patch(q0, 0x8cef,
      [0x0f, 0x29, 0x1a, 0x09, 0x0f, 0x3c, 0x1c, 0x0f,
       0x0f, 0x30, 0x21, 0x1c, 0x0f, 0x27, 0x17, 0x1c],
      PALETTE_RAMP, "underground palette ramp");
    // Color rotation: constant bright-ramp color, and underground
    // base palette 3 becomes the bright level.
    patch(q0, 0x89c3, [0x27, 0x27, 0x27, 0x17, 0x07, 0x17],
      [PALETTE_RAMP[13], PALETTE_RAMP[13], PALETTE_RAMP[13],
       PALETTE_RAMP[13], PALETTE_RAMP[13], PALETTE_RAMP[13]],
      "color rotate table");
    patch(q0, 0x89d9, [0x0f, 0x07, 0x17, 0x1c],
      PALETTE_RAMP.slice(12, 16), "color rotation underground base");
    // Brick shatter envelope reference -> identical Bowser flame
    // data, freeing $FFEA-$FFF9 for the init stub.
    patch(q3, 0xf64a, [0xb9, 0xea, 0xff], [0xb9, 0xca, 0xff],
      "brick shatter envelope reference", 0xe000);
    // Init stub part 1 in residual misc object code, plus RTI.
    patch(q3, 0xe392,
      [0x8a, 0x18, 0x69, 0x0d, 0xaa, 0xa0, 0x1b, 0x4c, 0xa3, 0xe3],
      [0xa2, 0x07, 0x4c, 0xea, 0xff, 0x40, 0xea, 0xea, 0xea, 0xea],
      "init stub part 1", 0xe000);
    // Init stub part 2: for X=7..0, select register X, write 2X.
    patch(q3, 0xffea,
      [0x15, 0x16, 0x16, 0x17, 0x17, 0x18, 0x19, 0x19,
       0x1a, 0x1a, 0x1c, 0x1d, 0x1d, 0x1e, 0x1e, 0x1f],
      [0x8e, 0x00, 0x80, 0x8a, 0x0a, 0x8d, 0x01, 0x80,
       0xca, 0x10, 0xf5, 0x4c, 0x00, 0x80, 0xea, 0xea],
      "init stub part 2", 0xe000);
    // Vectors: NMI stock, RESET init stub, IRQ RTI stub.
    patch(q3, 0xfffa, [0x82, 0x80, 0x00, 0x80, 0xf0, 0xff],
      [0x82, 0x80, 0x92, 0xe3, 0x97, 0xe3], "vectors", 0xe000);

    // --- PRG banks, 32 x 8KB ---
    var banks = [];
    for (var i = 0; i < 32; i++) banks.push(quarters[i % 4].slice());
    banks[0] = q0;
    banks[14] = quarters[1].slice();
    banks[30] = quarters[2].slice();
    banks[31] = q3;
    var lightingBank = new Uint8Array(8192).fill(0xff);
    lightingBank.set(stage2, 0);
    lightingBank.set(ramCode, 0x100);
    banks[12] = lightingBank;

    // --- CHR banks, 16 x 1KB (see build_patched.py for the map) ---
    var chrBanks = [];
    for (var c = 0; c < 16; c++) {
      chrBanks.push(stockChr.slice((c % 8) * 1024, ((c % 8) + 1) * 1024));
    }
    chrBanks[4] = stockChr.slice(4 * 1024, 5 * 1024);
    chrBanks[6] = stockChr.slice(5 * 1024, 6 * 1024);
    chrBanks[8] = stockChr.slice(6 * 1024, 7 * 1024);
    chrBanks[10] = stockChr.slice(7 * 1024, 8 * 1024);
    var spriteHi = stockChr.slice(2 * 1024, 4 * 1024);
    [[0xf2, 0, 0], [0xf4, 8, 0], [0xf3, 0, 8], [0xf5, 8, 8]].forEach(
      function (spec) {
        var tile = spec[0], half = spec[1], top = spec[2];
        var rows = LAMP_ART.slice(top, top + 8).map(function (row) {
          return row.slice(half, half + 8);
        });
        spriteHi.set(encodeTile(rows), (tile - 0x80) * 16);
      });
    chrBanks[12] = spriteHi.slice(0, 1024);
    chrBanks[13] = spriteHi.slice(1024);

    // NES 2.0 header: 256KB PRG, 16KB CHR, mapper 4, vertical
    // mirroring, battery bit so emulators map PRG RAM, NTSC.
    var header = new Uint8Array([
      0x4e, 0x45, 0x53, 0x1a, 16, 2, 0x43, 0x08,
      0x00, 0x00, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    var out = new Uint8Array(16 + 32 * 8192 + 16 * 1024);
    out.set(header, 0);
    banks.forEach(function (bank, i) {
      out.set(bank, 16 + i * 8192);
    });
    chrBanks.forEach(function (bank, i) {
      out.set(bank, 16 + 32 * 8192 + i * 1024);
    });
    return out;
  }

  var api = {
    buildPatchedRom: buildPatchedRom,
    defaultLayout: defaultLayout,
    DEFAULT_LAYOUT: DEFAULT_LAYOUT,
    CAPACITY_PER_LEVEL: CAPACITY_PER_LEVEL,
    SLOT_COUNT: SLOT_COUNT,
  };
  global.SmbLightingPatcher = api;
  global.buildPatchedRom = buildPatchedRom;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
