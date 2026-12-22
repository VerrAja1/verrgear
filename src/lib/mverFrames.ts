/**
 * GENERATED FILE — do not edit by hand.
 *
 * Source of truth: `BONGOUMERUSOURCE/config.json` (the `keyboard.*` and
 * `standard.*` virtual-key tables, whose *index* is the frame number) plus the
 * artwork those frames index into. Regenerate with:
 *
 *     node tools/build_mver_assets.mjs
 *
 * The pack carries two characters that must never be drawn together:
 *
 * - `mver` — Bongo Cat. `img/keyboard/`: white line-art desk (its floating
 *   arrow cluster erased by the build script), cat body, white paws. The right
 *   paw rests on the mouse from the first frame: its sprite is re-based on the
 *   mouse layer, so the pointer lean moves paw and mouse together.
 * - `umeru` — Umeru. `img/standard/`: photographed desk with a real mousepad,
 *   her bust and raised hand cropped out of the Live2D atlas (drawn behind the
 *   desk photo, so the desk cuts them off), her mouse arm riding the mouse
 *   layer, and the human keyboard-hand frames from `hand/`.
 *
 * Every sprite is authored on the same 612x354 canvas, so layers stack by box
 * alone. Three boxes are exceptions, and all say so explicitly: `bodyBox` is
 * Umeru's cropped bust in canvas fractions, `raise.box` is her raised hand in
 * canvas fractions, and `right.box` / `armMouse.box` are measured in fractions
 * of the mouse layer because they are children of it.
 */

/** Canvas every sprite in this pack is authored on. */
export const MVER_CANVAS = { width: 612, height: 354 } as const;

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
 * Both sprites are the full authoring canvas, so `box` is the whole canvas
 * re-based on the mouse layer's 104x103 box: negative `left`/`top` and
 * `width`/`height` above 1 are normal. The paw is rendered INSIDE the mouse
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
  /** The character. Full-canvas unless `bodyBox` is set. */
  body: string;
  bodyBox: MverBox | null;
  /**
   * When true the character (body + `raise`) is drawn BEHIND the scene and is
   * clipped by the photo desk; when false it stands in front of the scene.
   */
  bodyBehindScene: boolean;
  /** The raised hand behind the photo desk, or `null`. */
  raise: MverSpriteBox | null;
  /**
   * The arm resting on the mouse, or `null`. Its `box` is expressed in
   * fractions of the mouse layer's own box, because the arm is rendered INSIDE
   * the mouse layer and rides the pointer lean with it.
   */
  armMouse: MverSpriteBox | null;
  leftDir: string;
  keyDir: string;
  /** Resting left paw/hand, or `null` when nothing is drawn at rest. */
  leftIdle: string | null;
  /** The mouse layer — idle sprite plus one glow overlay per mouse button. */
  mouse: { idle: string; left: string; right: string; side: string };
  /** Where the 104x103 mouse box sits on the canvas. */
  mouseBox: MverBox;
  /** The right paw riding the mouse, or `null` for a one-pawed character. */
  right: MverRightPaw | null;
  leftFrames: Record<string, number>;
  keyFrames: Record<string, number>;
}

/** Paths in `DATA` are pack-relative; {@link MVER_PACKS} resolves them. */
type PackData = MverPack;

const DATA: Record<MverPackId, PackData> = {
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
    mouse: {"idle":"mver/mouse.png","left":"mver/mouse_left.png","right":"mver/mouse_right.png","side":"mver/mouse_side.png"},
    mouseBox: {"left":0.14052,"top":0.5452,"width":0.16993,"height":0.29096},
    right: {"idle":"mver/right/0.png","press":"mver/right/1.png","box":{"left":-0.82692,"top":-1.87379,"width":5.88462,"height":3.43689}},
    leftFrames: {
    "AltLeft": 44,
    "AltRight": 44,
    "Backquote": 10,
    "Backspace": 41,
    "CapsLock": 47,
    "ControlLeft": 46,
    "ControlRight": 46,
    "Delete": 40,
    "Digit0": 0,
    "Digit1": 9,
    "Digit2": 8,
    "Digit3": 7,
    "Digit4": 6,
    "Digit5": 5,
    "Digit6": 4,
    "Digit7": 3,
    "Digit8": 2,
    "Digit9": 1,
    "Enter": 42,
    "Escape": 39,
    "F2": 38,
    "KeyA": 33,
    "KeyB": 24,
    "KeyC": 26,
    "KeyD": 35,
    "KeyE": 18,
    "KeyF": 32,
    "KeyG": 31,
    "KeyH": 30,
    "KeyI": 13,
    "KeyJ": 29,
    "KeyK": 28,
    "KeyL": 27,
    "KeyM": 22,
    "KeyN": 23,
    "KeyO": 12,
    "KeyP": 11,
    "KeyQ": 20,
    "KeyR": 17,
    "KeyS": 34,
    "KeyT": 16,
    "KeyU": 14,
    "KeyV": 25,
    "KeyW": 19,
    "KeyX": 36,
    "KeyY": 15,
    "KeyZ": 37,
    "MetaLeft": 49,
    "NumpadEnter": 42,
    "ShiftLeft": 45,
    "ShiftRight": 45,
    "Slash": 21,
    "Space": 43,
    "Tab": 48,
    },
    keyFrames: {
    "AltLeft": 44,
    "AltRight": 44,
    "Backquote": 10,
    "Backspace": 41,
    "CapsLock": 47,
    "ControlLeft": 46,
    "ControlRight": 46,
    "Delete": 40,
    "Digit0": 0,
    "Digit1": 9,
    "Digit2": 8,
    "Digit3": 7,
    "Digit4": 6,
    "Digit5": 5,
    "Digit6": 4,
    "Digit7": 3,
    "Digit8": 2,
    "Digit9": 1,
    "Enter": 42,
    "Escape": 39,
    "F2": 38,
    "KeyA": 33,
    "KeyB": 24,
    "KeyC": 26,
    "KeyD": 35,
    "KeyE": 18,
    "KeyF": 32,
    "KeyG": 31,
    "KeyH": 30,
    "KeyI": 13,
    "KeyJ": 29,
    "KeyK": 28,
    "KeyL": 27,
    "KeyM": 22,
    "KeyN": 23,
    "KeyO": 12,
    "KeyP": 11,
    "KeyQ": 20,
    "KeyR": 17,
    "KeyS": 34,
    "KeyT": 16,
    "KeyU": 14,
    "KeyV": 25,
    "KeyW": 19,
    "KeyX": 36,
    "KeyY": 15,
    "KeyZ": 37,
    "MetaLeft": 49,
    "NumpadEnter": 42,
    "ShiftLeft": 45,
    "ShiftRight": 45,
    "Slash": 21,
    "Space": 43,
    "Tab": 48,
    },
  },
  umeru: {
    scene: "umeru/scene.png",
    body: "umeru/body.png",
    bodyBox: {"left":0.30719,"top":0.11017,"width":0.46405,"height":0.57627},
    bodyBehindScene: true,
    raise: {"sprite":"umeru/raise.png","box":{"left":0.62908,"top":0.38418,"width":0.06536,"height":0.31356}},
    armMouse: {"sprite":"umeru/arm_mouse.png","box":{"left":0.34615,"top":-0.09709,"width":0.75962,"height":0.54369}},
    leftDir: "umeru/left/",
    keyDir: "umeru/key/",
    leftIdle: null,
    mouse: {"idle":"umeru/mouse.png","left":"umeru/mouse_left.png","right":"umeru/mouse_right.png","side":"umeru/mouse_side.png"},
    mouseBox: {"left":0.13562,"top":0.50565,"width":0.16993,"height":0.29096},
    right: null,
    leftFrames: {
    "AltLeft": 44,
    "AltRight": 44,
    "Backquote": 10,
    "Backspace": 41,
    "CapsLock": 47,
    "ControlLeft": 46,
    "ControlRight": 46,
    "Delete": 40,
    "Digit0": 0,
    "Digit1": 9,
    "Digit2": 8,
    "Digit3": 7,
    "Digit4": 6,
    "Digit5": 5,
    "Digit6": 4,
    "Digit7": 3,
    "Digit8": 2,
    "Digit9": 1,
    "Enter": 42,
    "Escape": 39,
    "F2": 38,
    "KeyA": 33,
    "KeyB": 24,
    "KeyC": 26,
    "KeyD": 35,
    "KeyE": 18,
    "KeyF": 32,
    "KeyG": 31,
    "KeyH": 30,
    "KeyI": 13,
    "KeyJ": 29,
    "KeyK": 28,
    "KeyL": 27,
    "KeyM": 22,
    "KeyN": 23,
    "KeyO": 12,
    "KeyP": 11,
    "KeyQ": 20,
    "KeyR": 17,
    "KeyS": 34,
    "KeyT": 16,
    "KeyU": 14,
    "KeyV": 25,
    "KeyW": 19,
    "KeyX": 36,
    "KeyY": 15,
    "KeyZ": 37,
    "MetaLeft": 49,
    "NumpadEnter": 42,
    "ShiftLeft": 45,
    "ShiftRight": 45,
    "Slash": 21,
    "Space": 43,
    "Tab": 48,
    },
    keyFrames: {
    "AltLeft": 44,
    "AltRight": 44,
    "Backquote": 10,
    "Backspace": 41,
    "CapsLock": 47,
    "ControlLeft": 46,
    "ControlRight": 46,
    "Delete": 40,
    "Digit0": 0,
    "Digit1": 9,
    "Digit2": 8,
    "Digit3": 7,
    "Digit4": 6,
    "Digit5": 5,
    "Digit6": 4,
    "Digit7": 3,
    "Digit8": 2,
    "Digit9": 1,
    "Enter": 42,
    "Escape": 39,
    "F2": 38,
    "KeyA": 33,
    "KeyB": 24,
    "KeyC": 26,
    "KeyD": 35,
    "KeyE": 18,
    "KeyF": 32,
    "KeyG": 31,
    "KeyH": 30,
    "KeyI": 13,
    "KeyJ": 29,
    "KeyK": 28,
    "KeyL": 27,
    "KeyM": 22,
    "KeyN": 23,
    "KeyO": 12,
    "KeyP": 11,
    "KeyQ": 20,
    "KeyR": 17,
    "KeyS": 34,
    "KeyT": 16,
    "KeyU": 14,
    "KeyV": 25,
    "KeyW": 19,
    "KeyX": 36,
    "KeyY": 15,
    "KeyZ": 37,
    "MetaLeft": 49,
    "NumpadEnter": 42,
    "ShiftLeft": 45,
    "ShiftRight": 45,
    "Slash": 21,
    "Space": 43,
    "Tab": 48,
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

/** `leftDir + frame + ".png"` — the pressing left paw/hand. */
export function mverLeftUrl(pack: MverPack, frame: number): string {
  return `${pack.leftDir}${frame}.png`;
}

/** `keyDir + frame + ".png"` — the lit key under the paw. */
export function mverKeyUrl(pack: MverPack, frame: number): string {
  return `${pack.keyDir}${frame}.png`;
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
