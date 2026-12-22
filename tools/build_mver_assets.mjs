#!/usr/bin/env node
/**
 * Wire the art in `BONGOUMERUSOURCE/` into the overlay renderer.
 *
 * The pack is the original **Bongo Cat Mver** distribution, and it ships *two*
 * characters that were never meant to share a stage:
 *
 *   img/keyboard/  — Bongo Cat himself. White line-art desk, black outlined
 *                    keyboard, a floating arrow cluster, and two white paws
 *                    with pink toe beans (`lefthand/`, `righthand/`).
 *
 *   img/standard/  — **Umeru**. A photographed desk (cola bottle, stickers,
 *                    wooden top, black mousepad), plus *human* arms/hands in
 *                    `hand/`. Her face and hoodie live in the Live2D model
 *                    `cat_model/demomodel.1024/texture_00.png`.
 *
 * Mixing them is what made the overlay look wrong: Bongo Cat's white body with
 * a pale human hand poking out of it, sitting on a photo desk that is not his.
 * So each character gets its own bundle, and each bundle only ever references
 * its own folder:
 *
 *   mver/   Bongo Cat  — line-art desk with the arrow cluster erased, cat body,
 *                        cat paws; the right paw rests on the mouse and rides
 *                        with it
 *   umeru/  Umeru      — photo desk, Umeru body, human hand, photo mousepad
 *
 * Both bundles share the same *rig*: every sprite is authored on one 612x354
 * canvas, so a layer lands on the exact pixel the artist drew it on. Both also
 * get the same mouse (`img/standard/mouse*.png`), and the click highlight is an
 * **overlay** — `mouse_left/right/side` share the 104x103 canvas with
 * `mouse.png`, so they light the button on top instead of replacing the mouse.
 *
 * Three things cannot be copied and are generated here instead:
 *
 *   1. `mver/scene.png` — the pack's line-art desk paints a floating four-key
 *      arrow cluster on the desk, exactly where the mouse now lives. The
 *      cluster (and the antialias specks around it) is flood-filled out of a
 *      copy of `img/keyboard/bg.png`; the keyboard, cat body and desk line stay
 *      pixel-for-pixel untouched, and the source in BONGOUMERUSOURCE is never
 *      modified.
 *   2. `umeru/body.png` — Umeru ships as a packed Live2D texture atlas, so her
 *      bust has to be cropped out of the sheet.
 *   3. The key -> frame tables. `config.json` stores Windows virtual-key codes
 *      while the input hook reports W3C `KeyboardEvent.code`, so one map is
 *      emitted for the app (`src/lib/mverFrames.ts`) and one for the OBS page
 *      (`src-tauri/src/mver_frames.json`). Without the second the OBS overlay
 *      would disagree with the in-app window about everything.
 *
 * Run with:  node tools/build_mver_assets.mjs
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { decodePng, encodePng } from "./png.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "BONGOUMERUSOURCE");
const outRoot = join(root, "public", "overlays", "bongocat");
const outTs = join(root, "src", "lib", "mverFrames.ts");
const outJson = join(root, "src-tauri", "src", "mver_frames.json");

/** Every sprite in every bundle is authored on this canvas. */
const CANVAS = { width: 612, height: 354 };

/**
 * The floating four-key arrow cluster `img/keyboard/bg.png` paints on the desk,
 * in canvas pixels. The cluster's own ink lives in x 78…257, y 192…290; the box
 * adds a few pixels of slack for the antialias specks around it while stopping
 * well short of the keyboard (x ≥ 310) and of the desk's back edge.
 *
 * Erasure is component-based (see `eraseComponents`): the desk line runs
 * through this box, so a plain rectangle fill would notch it.
 */
const ARROW_ERASE = { left: 60, top: 180, right: 265, bottom: 310 };

/** `keyboard.keyboard` indices 50..53 are the four arrow highlights. */
const ARROW_KEY_FRAMES = [50, 51, 52, 53];

/**
 * Where the 104x103 mouse sprite sits in each scene.
 *
 * Bongo: tucked under his right paw, so the paw is on the mouse from the very
 * first frame; the paw sprite is re-based onto this box so the pointer lean
 * drags mouse and paw together.
 * Umeru: on the mousepad that is already part of her photograph. The box was
 * matched against the reference capture, transparent padding included.
 */
const BONGO_MOUSE = { left: 86, top: 193, width: 104, height: 103 };
const UMERU_MOUSE = { left: 83, top: 179, width: 104, height: 103 };

/**
 * Umeru is cut out of her Live2D atlas (`texture_00.png`) as three separate
 * pieces, each crop being the exact bounding box of one connected component on
 * the sheet. The window is deliberately narrow: the same texture also holds a
 * loose hand sketch, a black ring, cyan blobs and a long black stroke used by
 * other parts of the model, and none of those belong on the desk.
 */
const UMERU_ATLAS = "img/standard/cat_model/demomodel.1024/texture_00.png";
const UMERU_BUST_CROP = { left: 513, top: 45, width: 285, height: 205 };
const UMERU_RAISE_CROP = { left: 868, top: 123, width: 41, height: 114 };
const UMERU_ARM_CROP = { left: 324, top: 129, width: 92, height: 65 };

/**
 * Where each piece lands on the 612x354 canvas, measured from the reference
 * capture of the standard Mver mode.
 *
 * - The bust and the raised hand belong BEHIND the photograph: `mousebg.png`
 *   is opaque only below its diagonal back edge and transparent above it, so
 *   the desk cuts them off at the chest and the sleeve, exactly like the
 *   reference. The mouse arm, in contrast, lies ON TOP of the photographed desk
 *   with its hand resting on the mouse, so it rides the mouse layer.
 * - Boxes are authored at the measured scale (bust 0.997, raised 0.97, mouse
 *   arm 0.86), so the browser draws them at their intended pixel size.
 */
const UMERU_BODY_BOX = { left: 188, top: 39, width: 284, height: 204 };
const UMERU_RAISE_BOX = { left: 385, top: 136, width: 40, height: 111 };
const UMERU_ARM_BOX = { left: 119, top: 169, width: 79, height: 56 };

if (!existsSync(join(src, "config.json"))) {
  console.error("[mver] BONGOUMERUSOURCE/config.json tidak ditemukan — lewati.");
  process.exit(1);
}

const config = JSON.parse(readFileSync(join(src, "config.json"), "utf8"));

/** Windows virtual-key code to every W3C code the global hook can report. */
function vkToCodes(vk) {
  if (vk >= 0x30 && vk <= 0x39) return [`Digit${vk - 0x30}`];
  if (vk >= 0x41 && vk <= 0x5a) return [`Key${String.fromCharCode(vk)}`];
  if (vk >= 0x70 && vk <= 0x87) return [`F${vk - 0x6f}`];
  if (vk >= 0x60 && vk <= 0x69) return [`Numpad${vk - 0x60}`];
  switch (vk) {
    case 8: return ["Backspace"];
    case 9: return ["Tab"];
    case 13: return ["Enter", "NumpadEnter"];
    case 16: return ["ShiftLeft", "ShiftRight"];
    case 17: return ["ControlLeft", "ControlRight"];
    case 18: return ["AltLeft", "AltRight"];
    case 19: return ["Pause"];
    case 20: return ["CapsLock"];
    case 27: return ["Escape"];
    case 32: return ["Space"];
    case 33: return ["PageUp"];
    case 34: return ["PageDown"];
    case 35: return ["End"];
    case 36: return ["Home"];
    case 37: return ["ArrowLeft"];
    case 38: return ["ArrowUp"];
    case 39: return ["ArrowRight"];
    case 40: return ["ArrowDown"];
    case 44: return ["PrintScreen"];
    case 45: return ["Insert"];
    case 46: return ["Delete"];
    case 91: return ["MetaLeft"];
    case 92: return ["MetaRight"];
    case 93: return ["ContextMenu"];
    case 106: return ["NumpadMultiply"];
    case 107: return ["NumpadAdd"];
    case 109: return ["NumpadSubtract"];
    case 110: return ["NumpadDecimal"];
    case 111: return ["NumpadDivide"];
    case 144: return ["NumLock"];
    case 145: return ["ScrollLock"];
    case 160: return ["ShiftLeft"];
    case 161: return ["ShiftRight"];
    case 162: return ["ControlLeft"];
    case 163: return ["ControlRight"];
    case 164: return ["AltLeft"];
    case 165: return ["AltRight"];
    case 186: return ["Semicolon"];
    case 187: return ["Equal"];
    case 188: return ["Comma"];
    case 189: return ["Minus"];
    case 190: return ["Period"];
    case 191: return ["Slash"];
    case 192: return ["Backquote"];
    case 219: return ["BracketLeft"];
    case 220: return ["Backslash"];
    case 221: return ["BracketRight"];
    case 222: return ["Quote"];
    default: return [];
  }
}

/**
 * Build a W3C `code` -> frame map from one `config.json` table.
 *
 * The array *index* is the sprite number and the single value is the virtual-key
 * code that sprite paints. When two W3C codes share a virtual key (left and
 * right Shift, `Enter` and `NumpadEnter`) both names map to the same frame.
 */
function frameMap(table, { skip = [] } = {}) {
  const byCode = new Map();
  const unmapped = [];
  if (!Array.isArray(table)) return { byCode, unmapped };

  for (let index = 0; index < table.length; index += 1) {
    if (skip.includes(index)) continue;
    const entry = table[index];
    const vk = Array.isArray(entry) ? entry[0] : entry;
    if (typeof vk !== "number") continue;
    const codes = vkToCodes(vk);
    if (codes.length === 0) {
      unmapped.push(`frame ${index}: vk ${vk}`);
      continue;
    }
    for (const code of codes) {
      if (!byCode.has(code)) byCode.set(code, index);
    }
  }
  return { byCode, unmapped };
}

function sortedEntries(byCode) {
  return [...byCode.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function toRecord(byCode) {
  return Object.fromEntries(sortedEntries(byCode));
}

/** Generate a bundle's `left/`, `right/` and `key/` frame folders. */
function copyFrames(fromDir, toDir, limit, copied, skip = []) {
  mkdirSync(toDir, { recursive: true });
  for (let index = 0; index < limit; index += 1) {
    if (skip.includes(index)) continue;
    const from = join(fromDir, `${index}.png`);
    if (!existsSync(from)) continue;
    copyFileSync(from, join(toDir, `${index}.png`));
    copied.count += 1;
  }
}

function fail(message) {
  console.error(`[mver] ${message}`);
  process.exit(1);
}

/**
 * Flood-fill `png` in place: every inked pixel whose connected component sits
 * entirely inside `box` and is at most `maxPixels` pixels large is repainted
 * opaque white.
 *
 * The arrow keys in `img/keyboard/bg.png` are separate closed shapes of roughly
 * 400–1000 pixels floating below the desk line, while the desk line and the
 * desk outline form one component tens of thousands of pixels large that merely
 * passes through the box. Testing the component's *bounding box* against `box`
 * and its *size* against `maxPixels` therefore erases the arrows and the
 * antialias dust beside them, and nothing else.
 */
function eraseComponents(png, box, maxPixels) {
  const { width, height, data } = png;
  const ink = (x, y) => {
    const i = (y * width + x) * 4;
    if (data[i + 3] === 0) return false;
    return !(data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255);
  };
  const seen = new Uint8Array(width * height);
  const erased = [];
  for (let sy = 0; sy < height; sy += 1) {
    for (let sx = 0; sx < width; sx += 1) {
      if (seen[sy * width + sx] || !ink(sx, sy)) continue;
      const stack = [[sx, sy]];
      seen[sy * width + sx] = 1;
      const pixels = [];
      let minX = sx;
      let maxX = sx;
      let minY = sy;
      let maxY = sy;
      while (stack.length > 0) {
        const [x, y] = stack.pop();
        pixels.push([x, y]);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (seen[ny * width + nx] || !ink(nx, ny)) continue;
          seen[ny * width + nx] = 1;
          stack.push([nx, ny]);
        }
      }
      const inside =
        minX >= box.left && maxX <= box.right && minY >= box.top && maxY <= box.bottom;
      if (inside && pixels.length <= maxPixels) erased.push(pixels);
    }
  }
  for (const pixels of erased) {
    for (const [x, y] of pixels) {
      const i = (y * width + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = 255;
    }
  }
  return png;
}

/**
 * Crop one atlas piece out of `png`: the largest 8-connected opaque component
 * inside `box` (alpha > 8), returned as a PNG of `box`'s size with every pixel
 * outside that component made transparent. The sheet packs neighbouring
 * drawables close together and ships stray antialias specks, so a plain crop
 * would drag their pixels onto the desk.
 */
function cropComponent(png, box) {
  const { width, height, data } = png;
  const seen = new Uint8Array(width * height);
  let best = null;
  const alphaAt = (x, y) => data[(y * width + x) * 4 + 3];
  for (let sy = box.top; sy < box.top + box.height; sy += 1) {
    for (let sx = box.left; sx < box.left + box.width; sx += 1) {
      if (seen[sy * width + sx] || alphaAt(sx, sy) <= 8) continue;
      const stack = [[sx, sy]];
      seen[sy * width + sx] = 1;
      const pixels = [];
      while (stack.length > 0) {
        const [x, y] = stack.pop();
        pixels.push([x, y]);
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (!dx && !dy) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx < box.left || nx >= box.left + box.width) continue;
            if (ny < box.top || ny >= box.top + box.height) continue;
            const k = ny * width + nx;
            if (seen[k] || alphaAt(nx, ny) <= 8) continue;
            seen[k] = 1;
            stack.push([nx, ny]);
          }
        }
      }
      if (!best || pixels.length > best.length) best = pixels;
    }
  }
  if (!best) fail(`potongan atlas kosong di ${box.left},${box.top}`);
  const keep = new Set(best.map(([x, y]) => `${x},${y}`));
  const out = new Uint8Array(box.width * box.height * 4);
  for (let y = 0; y < box.height; y += 1) {
    for (let x = 0; x < box.width; x += 1) {
      if (!keep.has(`${box.left + x},${box.top + y}`)) continue;
      const si = ((box.top + y) * width + (box.left + x)) * 4;
      const di = (y * box.width + x) * 4;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
      out[di + 3] = data[si + 3];
    }
  }
  return { width: box.width, height: box.height, data: out, pixels: best.length };
}

// The bundles are fully generated, so the whole tree is rebuilt. Anything left
// behind by an older build would otherwise be embedded into the binary by
// `tools/build_overlay_sprites.mjs` and served to OBS forever.
for (const dir of ["mver", "umeru"]) {
  rmSync(join(outRoot, dir), { recursive: true, force: true });
}
mkdirSync(outRoot, { recursive: true });

const copied = { count: 0 };
const notes = [];

// ---------------------------------------------------------------------------
// Bongo Cat — line-art desk with the arrows erased, cat body, cat paws
// ---------------------------------------------------------------------------

const bongoDir = join(outRoot, "mver");
mkdirSync(bongoDir, { recursive: true });

const bongoScene = join(src, "img", "keyboard", "bg.png");
const bongoBody = join(src, "img", "keyboard", "cat.png");
const bongoLeftDir = join(src, "img", "keyboard", "lefthand");
const bongoRightDir = join(src, "img", "keyboard", "righthand");
const bongoKeyDir = join(src, "img", "keyboard", "keyboard");

for (const path of [bongoScene, bongoBody]) {
  if (!existsSync(path)) fail(`hilang: ${path.replace(root, "")}`);
}

// The arrow cluster is painted into the desk art, so it is erased from a copy
// instead of from the source: the pack in BONGOUMERUSOURCE stays untouched.
const bongoSceneArt = eraseComponents(decodePng(readFileSync(bongoScene)), ARROW_ERASE, 2000);
writeFileSync(
  join(bongoDir, "scene.png"),
  encodePng(bongoSceneArt.width, bongoSceneArt.height, bongoSceneArt.data),
);
copyFileSync(bongoBody, join(bongoDir, "body.png"));
copyFileSync(join(bongoLeftDir, "leftup.png"), join(bongoDir, "left-up.png"));
copied.count += 3;

const bongoLeft = frameMap(config?.keyboard?.lefthand);
const bongoKeys = frameMap(config?.keyboard?.keyboard, { skip: ARROW_KEY_FRAMES });
if (bongoLeft.byCode.size === 0) fail("config.json tidak punya keyboard.lefthand");

// Only two right-paw poses belong to this scene: frame 0 is the paw resting on
// the mouse and frame 1 is the click. The pack's frames 2 and 3, and its
// `rightup.png`, are arrow-key poses / a paw hovering in mid-air — neither
// exists once the arrows are gone, and the right paw never leaves the mouse.
copyFrames(bongoLeftDir, join(bongoDir, "left"), 64, copied);
copyFrames(bongoRightDir, join(bongoDir, "right"), 2, copied);
copyFrames(bongoKeyDir, join(bongoDir, "key"), 64, copied, ARROW_KEY_FRAMES);

// ---------------------------------------------------------------------------
// Umeru — photo desk, cropped Umeru body, human hand
// ---------------------------------------------------------------------------

const umeruDir = join(outRoot, "umeru");
mkdirSync(umeruDir, { recursive: true });

const umeruScene = join(src, "img", "standard", "mousebg.png");
const umeruLeftDir = join(src, "img", "standard", "hand");
const umeruKeyDir = join(src, "img", "standard", "keyboard");

for (const path of [umeruScene, join(src, UMERU_ATLAS)]) {
  if (!existsSync(path)) fail(`hilang: ${path.replace(root, "")}`);
}
copyFileSync(umeruScene, join(umeruDir, "scene.png"));
copied.count += 1;

const atlas = decodePng(readFileSync(join(src, UMERU_ATLAS)));
const umeruParts = [
  ["body.png", UMERU_BUST_CROP, "bust"],
  ["raise.png", UMERU_RAISE_CROP, "tangan naik"],
  ["arm_mouse.png", UMERU_ARM_CROP, "lengan mouse"],
];
for (const [name, box, label] of umeruParts) {
  const part = cropComponent(atlas, box);
  writeFileSync(join(umeruDir, name), encodePng(part.width, part.height, part.data));
  copied.count += 1;
  notes.push(
    `Umeru ${label}: ${part.width}x${part.height} (${part.pixels} px) dari atlas @${box.left},${box.top}`,
  );
}

const umeruLeft = frameMap(config?.standard?.hand);
const umeruKeys = frameMap(config?.standard?.keyboard);
if (umeruLeft.byCode.size === 0) fail("config.json tidak punya standard.hand");

copyFrames(umeruLeftDir, join(umeruDir, "left"), 64, copied);
copyFrames(umeruKeyDir, join(umeruDir, "key"), 64, copied);

// ---------------------------------------------------------------------------
// The mouse — shared by both bundles
// ---------------------------------------------------------------------------

const mouseFiles = {
  idle: "mouse.png",
  left: "mouse_left.png",
  right: "mouse_right.png",
  side: "mouse_side.png",
};
for (const name of Object.values(mouseFiles)) {
  for (const dir of [bongoDir, umeruDir]) {
    const from = join(src, "img", "standard", name);
    if (!existsSync(from)) fail(`hilang: img/standard/${name}`);
    copyFileSync(from, join(dir, name));
    copied.count += 1;
  }
}

// ---------------------------------------------------------------------------
// Emit the shared pack description
// ---------------------------------------------------------------------------

const fraction = (box) => ({
  left: Number((box.left / CANVAS.width).toFixed(5)),
  top: Number((box.top / CANVAS.height).toFixed(5)),
  width: Number((box.width / CANVAS.width).toFixed(5)),
  height: Number((box.height / CANVAS.height).toFixed(5)),
});

/** A canvas box expressed in fractions of the 104x103 mouse layer instead. */
const mouseFraction = (box, mouse) => ({
  left: Number(((box.left - mouse.left) / mouse.width).toFixed(5)),
  top: Number(((box.top - mouse.top) / mouse.height).toFixed(5)),
  width: Number((box.width / mouse.width).toFixed(5)),
  height: Number((box.height / mouse.height).toFixed(5)),
});

/**
 * The right paw's box, re-based on the mouse layer.
 *
 * The paw frames are authoring-canvas sprites (612x354) exactly like the mouse,
 * but the paw has to *travel with the mouse*. Making it a child of the mouse
 * layer does that with one box: the full canvas expressed in fractions of the
 * 104x103 mouse box, so negative left/top and width/height above 1 are expected.
 * The pointer lean is a percentage of the mouse layer's own box, which is the
 * very box this is measured against — so paw and mouse stay locked together at
 * any pointer position.
 */
const bongoRightBox = {
  left: Number((-BONGO_MOUSE.left / BONGO_MOUSE.width).toFixed(5)),
  top: Number((-BONGO_MOUSE.top / BONGO_MOUSE.height).toFixed(5)),
  width: Number((CANVAS.width / BONGO_MOUSE.width).toFixed(5)),
  height: Number((CANVAS.height / BONGO_MOUSE.height).toFixed(5)),
};

const packs = {
  mver: {
    scene: "mver/scene.png",
    body: "mver/body.png",
    bodyBox: null,
    bodyBehindScene: false,
    raise: null,
    armMouse: null,
    leftDir: "mver/left/",
    keyDir: "mver/key/",
    leftIdle: "mver/left-up.png",
    mouse: {
      idle: "mver/mouse.png",
      left: "mver/mouse_left.png",
      right: "mver/mouse_right.png",
      side: "mver/mouse_side.png",
    },
    mouseBox: fraction(BONGO_MOUSE),
    // `config.keyboard.righthand` is `[[40],[37],[39],[38]]` = arrow Down/Left/
    // Right/Up. With the arrow cluster gone: frame 0 is the paw resting on the
    // mouse, frame 1 is the click. Nothing else moves the right paw.
    right: {
      idle: "mver/right/0.png",
      press: "mver/right/1.png",
      box: bongoRightBox,
    },
    leftFrames: toRecord(bongoLeft.byCode),
    keyFrames: toRecord(bongoKeys.byCode),
  },
  umeru: {
    scene: "umeru/scene.png",
    body: "umeru/body.png",
    bodyBox: fraction(UMERU_BODY_BOX),
    // The photograph is opaque below its diagonal back edge and transparent
    // above, so the bust and the raised hand sit BEHIND it and are cut off by
    // the desk exactly like the reference. The mouse arm is on top of the desk.
    bodyBehindScene: true,
    raise: { sprite: "umeru/raise.png", box: fraction(UMERU_RAISE_BOX) },
    armMouse: {
      sprite: "umeru/arm_mouse.png",
      box: mouseFraction(UMERU_ARM_BOX, UMERU_MOUSE),
    },
    leftDir: "umeru/left/",
    keyDir: "umeru/key/",
    // The pack has no resting *human* hand on the keyboard — `standard/up.png`
    // is still a cat paw, and putting that next to Umeru is the mix this split
    // exists to remove. Her idle hands are the raised hand and the mouse arm.
    leftIdle: null,
    mouse: {
      idle: "umeru/mouse.png",
      left: "umeru/mouse_left.png",
      right: "umeru/mouse_right.png",
      side: "umeru/mouse_side.png",
    },
    mouseBox: fraction(UMERU_MOUSE),
    right: null,
    leftFrames: toRecord(umeruLeft.byCode),
    keyFrames: toRecord(umeruKeys.byCode),
  },
};

writeFileSync(outJson, `${JSON.stringify({ packs }, null, 2)}\n`, "utf8");

const record = (map) =>
  sortedEntries(map)
    .map(([code, index]) => `    ${JSON.stringify(code)}: ${index},`)
    .join("\n");

const file = `/**
 * GENERATED FILE — do not edit by hand.
 *
 * Source of truth: \`BONGOUMERUSOURCE/config.json\` (the \`keyboard.*\` and
 * \`standard.*\` virtual-key tables, whose *index* is the frame number) plus the
 * artwork those frames index into. Regenerate with:
 *
 *     node tools/build_mver_assets.mjs
 *
 * The pack carries two characters that must never be drawn together:
 *
 * - \`mver\` — Bongo Cat. \`img/keyboard/\`: white line-art desk (its floating
 *   arrow cluster erased by the build script), cat body, white paws. The right
 *   paw rests on the mouse from the first frame: its sprite is re-based on the
 *   mouse layer, so the pointer lean moves paw and mouse together.
 * - \`umeru\` — Umeru. \`img/standard/\`: photographed desk with a real mousepad,
 *   her bust and raised hand cropped out of the Live2D atlas (drawn behind the
 *   desk photo, so the desk cuts them off), her mouse arm riding the mouse
 *   layer, and the human keyboard-hand frames from \`hand/\`.
 *
 * Every sprite is authored on the same 612x354 canvas, so layers stack by box
 * alone. Three boxes are exceptions, and all say so explicitly: \`bodyBox\` is
 * Umeru's cropped bust in canvas fractions, \`raise.box\` is her raised hand in
 * canvas fractions, and \`right.box\` / \`armMouse.box\` are measured in fractions
 * of the mouse layer because they are children of it.
 */

/** Canvas every sprite in this pack is authored on. */
export const MVER_CANVAS = { width: ${CANVAS.width}, height: ${CANVAS.height} } as const;

export type MverPackId = "mver" | "umeru";

/** A layer box, as fractions of {@link MVER_CANVAS}. */
export interface MverBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The paw that rests on the mouse.
 *
 * Both sprites are the full authoring canvas, so \`box\` is the whole canvas
 * re-based on the mouse layer's 104x103 box: negative \`left\`/\`top\` and
 * \`width\`/\`height\` above 1 are normal. The paw is rendered INSIDE the mouse
 * layer, above the mouse and its button glows, which is what makes it ride the
 * pointer lean without a second transform.
 */
export interface MverRightPaw {
  /** Resting pose — the paw is on the mouse from the very first frame. */
  idle: string;
  /** Pose while a mouse button is held. */
  press: string;
  box: MverBox;
}

/**
 * A cropped sprite positioned on the canvas: Umeru's raised hand behind the
 * photo desk, and her mouse arm riding the mouse layer.
 */
export interface MverSpriteBox {
  sprite: string;
  box: MverBox;
}

export interface MverPack {
  /** The scene: desk and keyboard (for Umeru, her photo desk with its pad). */
  scene: string;
  /** The character. Full-canvas unless \`bodyBox\` is set. */
  body: string;
  bodyBox: MverBox | null;
  /**
   * When true the character (body + \`raise\`) is drawn BEHIND the scene and is
   * clipped by the photo desk; when false it stands in front of the scene.
   */
  bodyBehindScene: boolean;
  /** The raised hand behind the photo desk, or \`null\`. */
  raise: MverSpriteBox | null;
  /**
   * The arm resting on the mouse, or \`null\`. Its \`box\` is expressed in
   * fractions of the mouse layer's own box, because the arm is rendered INSIDE
   * the mouse layer and rides the pointer lean with it.
   */
  armMouse: MverSpriteBox | null;
  leftDir: string;
  keyDir: string;
  /** Resting left paw/hand, or \`null\` when nothing is drawn at rest. */
  leftIdle: string | null;
  /** The mouse layer — idle sprite plus one glow overlay per mouse button. */
  mouse: { idle: string; left: string; right: string; side: string };
  /** Where the 104x103 mouse box sits on the canvas. */
  mouseBox: MverBox;
  /** The right paw riding the mouse, or \`null\` for a one-pawed character. */
  right: MverRightPaw | null;
  leftFrames: Record<string, number>;
  keyFrames: Record<string, number>;
}

/** Paths in \`DATA\` are pack-relative; {@link MVER_PACKS} resolves them. */
type PackData = MverPack;

const DATA: Record<MverPackId, PackData> = {
  mver: {
    scene: ${JSON.stringify(packs.mver.scene)},
    body: ${JSON.stringify(packs.mver.body)},
    bodyBox: null,
    bodyBehindScene: false,
    raise: null,
    armMouse: null,
    leftDir: ${JSON.stringify(packs.mver.leftDir)},
    keyDir: ${JSON.stringify(packs.mver.keyDir)},
    leftIdle: ${JSON.stringify(packs.mver.leftIdle)},
    mouse: ${JSON.stringify(packs.mver.mouse)},
    mouseBox: ${JSON.stringify(packs.mver.mouseBox)},
    right: ${JSON.stringify(packs.mver.right)},
    leftFrames: {
${record(bongoLeft.byCode)}
    },
    keyFrames: {
${record(bongoKeys.byCode)}
    },
  },
  umeru: {
    scene: ${JSON.stringify(packs.umeru.scene)},
    body: ${JSON.stringify(packs.umeru.body)},
    bodyBox: ${JSON.stringify(packs.umeru.bodyBox)},
    bodyBehindScene: true,
    raise: ${JSON.stringify(packs.umeru.raise)},
    armMouse: ${JSON.stringify(packs.umeru.armMouse)},
    leftDir: ${JSON.stringify(packs.umeru.leftDir)},
    keyDir: ${JSON.stringify(packs.umeru.keyDir)},
    leftIdle: null,
    mouse: ${JSON.stringify(packs.umeru.mouse)},
    mouseBox: ${JSON.stringify(packs.umeru.mouseBox)},
    right: null,
    leftFrames: {
${record(umeruLeft.byCode)}
    },
    keyFrames: {
${record(umeruKeys.byCode)}
    },
  },
};

/** Sprite root every pack path above is relative to. */
const ROOT = "/overlays/bongocat/";

/** Resolve a pack path to a URL the renderer can fetch. */
export function packUrl(path: string): string {
  return ROOT + path;
}

/** Turn one pack's relative paths into sprite URLs. */
function resolvePack(data: PackData): MverPack {
  const resolveSprite = (part: MverSpriteBox | null): MverSpriteBox | null =>
    part ? { sprite: ROOT + part.sprite, box: part.box } : null;
  return {
    ...data,
    scene: ROOT + data.scene,
    body: ROOT + data.body,
    raise: resolveSprite(data.raise),
    armMouse: resolveSprite(data.armMouse),
    leftDir: ROOT + data.leftDir,
    keyDir: ROOT + data.keyDir,
    leftIdle: data.leftIdle ? ROOT + data.leftIdle : null,
    mouse: {
      idle: ROOT + data.mouse.idle,
      left: ROOT + data.mouse.left,
      right: ROOT + data.mouse.right,
      side: ROOT + data.mouse.side,
    },
    right: data.right
      ? {
          idle: ROOT + data.right.idle,
          press: ROOT + data.right.press,
          box: data.right.box,
        }
      : null,
  };
}

export const MVER_PACKS: Record<MverPackId, MverPack> = {
  mver: resolvePack(DATA.mver),
  umeru: resolvePack(DATA.umeru),
};

/** \`leftDir + frame + ".png"\` — the pressing left paw/hand. */
export function mverLeftUrl(pack: MverPack, frame: number): string {
  return \`\${pack.leftDir}\${frame}.png\`;
}

/** \`keyDir + frame + ".png"\` — the lit key under the paw. */
export function mverKeyUrl(pack: MverPack, frame: number): string {
  return \`\${pack.keyDir}\${frame}.png\`;
}

/**
 * Every sprite any pack can draw.
 *
 * Used to warm the browser cache: the renderer swaps a layer on key down, so a
 * sprite that is still loading would show as a dropped frame.
 */
export function mverSpriteUrls(): string[] {
  const urls = new Set<string>();
  for (const pack of Object.values(MVER_PACKS)) {
    urls.add(pack.scene);
    urls.add(pack.body);
    if (pack.raise) urls.add(pack.raise.sprite);
    if (pack.armMouse) urls.add(pack.armMouse.sprite);
    if (pack.leftIdle) urls.add(pack.leftIdle);
    if (pack.right) {
      urls.add(pack.right.idle);
      urls.add(pack.right.press);
    }
    for (const url of Object.values(pack.mouse)) urls.add(url);

    for (const frame of new Set(Object.values(pack.leftFrames))) {
      urls.add(mverLeftUrl(pack, frame));
    }
    for (const frame of new Set(Object.values(pack.keyFrames))) {
      urls.add(mverKeyUrl(pack, frame));
    }
  }
  return [...urls];
}
`;

writeFileSync(outTs, file, "utf8");

const unmapped = [
  ...bongoLeft.unmapped.map((entry) => `bongo left ${entry}`),
  ...umeruLeft.unmapped.map((entry) => `umeru hand ${entry}`),
];

const frames = (map) => new Set(map.values()).size;

console.log(
  `[mver] ${copied.count} PNG ditulis ke public/overlays/bongocat/{mver,umeru}\n` +
    `       bongo: ${frames(bongoLeft.byCode)} paw kiri, 2 pose paw kanan di mouse, ` +
    `${frames(bongoKeys.byCode)} sorotan tombol\n` +
    `       umeru: ${frames(umeruLeft.byCode)} tangan, ${frames(umeruKeys.byCode)} sorotan tombol`,
);
for (const note of notes) console.log(`[mver] ${note}`);
if (unmapped.length > 0) {
  console.log(`[mver] frame tanpa padanan W3C (diabaikan): ${unmapped.join(", ")}`);
}