/**
 * Overlay character registry.
 *
 * Three artwork sources live under `public/overlays/bongocat`:
 *
 * - `mver/` — **Bongo Cat**, generated from `BONGOUMERUSOURCE/img/keyboard` by
 *   `tools/build_mver_assets.mjs`. White line-art desk, cat body, two white
 *   paws, a drawn mousepad and the shared mouse.
 * - `umeru/` — **Umeru**, generated from `BONGOUMERUSOURCE/img/standard`. Her
 *   photographed desk (cola bottle, stickers, black mousepad), her bust cropped
 *   out of the Live2D atlas, and the human hand frames.
 * - `paw/`, `keys/`, `arrows/` — the split-paw pack derived from the
 *   ayangweb/BongoCat artwork (Apache-2.0, see `NOTICE.md`).
 *
 * The first two are two *different characters* that happen to ship in one pack.
 * They are separate models on purpose: the pack's photo desk belongs to Umeru
 * and its line-art desk belongs to Bongo Cat, and drawing the cat's white body
 * with Umeru's bare human hand on Umeru's desk is exactly the mix this split
 * removes.
 *
 * None of them needs a Live2D/Cubism runtime: stacking full-canvas transparent
 * frames reproduces what the pack shows for a single press, which is why the
 * overlay can be a plain DOM stack of `<img>` elements.
 */

import { MVER_PACKS, mverSpriteUrls, type MverPack } from "./mverFrames";
import type { InputOverlayMode } from "./tauri";

/**
 * Whether the private Mver character bundles are part of this build.
 *
 * The `mver/` (Bongo Cat) and `umeru/` artwork is derived from the third-party
 * Bongo Cat Mver distribution, so it is private to the full build — which sets
 * `VITE_VER_FULL=1` at build time. The open build ships only the Apache-2.0
 * classic/desk models: their tabs never appear, and a saved config that still
 * names a private model falls back to one whose artwork is actually bundled.
 */
export const FULL_MODELS = import.meta.env.VITE_VER_FULL === "1";

/** The mode a fresh config (or an unrecognised saved one) starts on. */
export const DEFAULT_MODE: InputOverlayMode = FULL_MODELS ? "bongo_mver" : "bongo";

export type BongoModelId = "mver" | "umeru" | "classic" | "desk";

export type HandSide = "left" | "right";

export type BongoModelKind = "pack" | "layered";

export interface BongoModel {
  id: BongoModelId;
  label: string;
  /** One-line description shown in the overlay settings. */
  hint: string;
  /**
   * Which renderer draws this model.
   *
   * - `pack` — an Mver bundle. Every key owns one finished pose sprite and the
   *   resting paw is a separate `*-up.png`, so exactly one pose per limb is ever
   *   on screen. `pack` carries the bundle description.
   * - `layered` — the split-paw stack: a cover with the pads lifted off, plus one
   *   pad layer per hand and one `keys/*.png` per key.
   */
  kind: BongoModelKind;
  /** Bundle description, for `kind: "pack"`. */
  pack?: MverPack;
  /**
   * The scene for a `pack` model, or — for `layered` — the scene with every
   * raised paw's pink pad lifted off it.
   *
   * Upstream ships a single `cover.png` that already has the raised paw (pink
   * toe beans inside a black arch) painted over the body, plus full-canvas
   * `keys/*.png` layers that paint a *second* paw down on a key. Drawing both
   * showed two hands at once. The arch cannot be clipped away — it runs into the
   * cat's own back outline — but the pink pad can be lifted off cleanly, so the
   * base carries the body and `paws` carries each hand's pad. The renderer then
   * shows one pad *or* one pressing paw per hand, never both.
   */
  base: string;
  /** Per-hand pad overlay, for the hands a `layered` model actually draws. */
  paws: Partial<Record<HandSide, string>>;
  /** Keys drawn by a paw, keyed by W3C `KeyboardEvent.code`. */
  keySprite: (code: string) => string | null;
}

const BASE = "/overlays/bongocat";

/**
 * BongoCat names its number-row sprites `Num0` … `Num9`, and the backquote key
 * `BackQuote`, while the input hook emits W3C codes (`Digit0`, `Backquote`).
 * Everything else matches the W3C code once the side suffix is handled.
 */
const EXACT = new Map<string, string>([
  ["Backspace", "Backspace"],
  ["CapsLock", "CapsLock"],
  ["Delete", "Delete"],
  ["Enter", "Enter"],
  ["Escape", "Escape"],
  ["Meta", "Meta"],
  ["Slash", "Slash"],
  ["Space", "Space"],
  ["Tab", "Tab"],
  ["AltLeft", "AltLeft"],
  ["AltRight", "AltRight"],
  ["ControlLeft", "ControlLeft"],
  ["ControlRight", "ControlRight"],
  ["ShiftLeft", "ShiftLeft"],
  ["ShiftRight", "ShiftRight"],
]);

/** Arrow sprites only exist for the two-paw desk model. */
const ARROWS = new Map<string, string>([
  ["ArrowLeft", "LeftArrow"],
  ["ArrowRight", "RightArrow"],
  ["ArrowUp", "UpArrow"],
  ["ArrowDown", "DownArrow"],
]);

const LETTER = /^Key([A-Z])$/;
const DIGIT = /^Digit([0-9])$/;

/** Sprite file name for a W3C code, or `null` when BongoCat has no artwork. */
function spriteName(code: string): string | null {
  const letter = LETTER.exec(code);
  if (letter) return `Key${letter[1]}`;

  const digit = DIGIT.exec(code);
  if (digit) return `Num${digit[1]}`;

  if (code === "Backquote") return "BackQuote";
  if (code === "MetaLeft" || code === "MetaRight") return "Meta";
  return EXACT.get(code) ?? null;
}

export const keySpriteUrl = (code: string): string | null => {
  const name = spriteName(code);
  return name ? `${BASE}/keys/${name}.png` : null;
};

export const arrowSpriteUrl = (code: string): string | null => {
  const name = ARROWS.get(code);
  return name ? `${BASE}/arrows/${name}.png` : null;
};

/** The classic BongoCat: left paw on the mousepad, right paw raised. */
export const CLASSIC_MODEL: BongoModel = {
  id: "classic",
  kind: "layered",
  label: "BongoCat — mouse + keyboard",
  hint: "Pose ikonik: satu paw di mousepad, satu di keyboard.",
  base: `${BASE}/paw/classic-base.png`,
  paws: { right: `${BASE}/paw/classic-paws-right.png` },
  keySprite: keySpriteUrl,
};

/** Both paws on the desk, with the arrow cluster the classic pose lacks. */
export const DESK_MODEL: BongoModel = {
  id: "desk",
  kind: "layered",
  label: "BongoCat — dua paw + panah",
  hint: "Dua paw di meja: tombol panah ikut bereaksi.",
  base: `${BASE}/paw/desk-base.png`,
  paws: {
    left: `${BASE}/paw/desk-paws-left.png`,
    right: `${BASE}/paw/desk-paws-right.png`,
  },
  keySprite: (code) => keySpriteUrl(code) ?? arrowSpriteUrl(code),
};

/**
 * **Bongo Cat** — `img/keyboard/` from the pack.
 *
 * The cat's own desk: white line-art, black outlined keyboard, and two white
 * paws with pink toe beans. The floating arrow cluster is replaced by a
 * mousepad drawn by the build script, so the right paw rests on the mouse and
 * the click highlight lights the button instead of standing in for the mouse.
 */
export const MVER_MODEL: BongoModel = {
  id: "mver",
  kind: "pack",
  label: "Bongo Cat",
  hint: "Bongo Cat di mejanya sendiri: paw kiri mengetik, paw kanan di mouse.",
  pack: MVER_PACKS.mver,
  base: MVER_PACKS.mver.scene,
  paws: {},
  keySprite: () => null,
};

/**
 * **Umeru** — `img/standard/` from the pack.
 *
 * Her photographed desk, cola bottle and stickers included, with the mousepad
 * that is already part of the photo. Her bust is cropped out of the Live2D
 * texture atlas, and the hands are the pack's own human `hand/` frames — so
 * nothing on this desk belongs to the cat.
 */
export const UMERU_MODEL: BongoModel = {
  id: "umeru",
  kind: "pack",
  label: "Umeru",
  hint: "Umeru di meja fotonya: mousepad, mouse, dan tangan yang mengetik.",
  pack: MVER_PACKS.umeru,
  base: MVER_PACKS.umeru.scene,
  paws: {},
  keySprite: () => null,
};

/**
 * Every model this build can actually draw. The private Mver packs are only
 * registered in the full build, so the open build can never offer a tab whose
 * artwork is missing.
 */
export const BONGO_MODELS: BongoModel[] = [
  ...(FULL_MODELS ? [MVER_MODEL, UMERU_MODEL] : []),
  CLASSIC_MODEL,
  DESK_MODEL,
];

export function modelById(id: string | undefined | null): BongoModel {
  return BONGO_MODELS.find((model) => model.id === id) ?? BONGO_MODELS[0];
}

/**
 * Every sprite any model can draw, deduplicated.
 *
 * Used to warm the browser cache: the renderer snaps the layer on key down, so a
 * sprite that is still loading would show as a dropped frame.
 */
export function allSpriteUrls(): string[] {
  // In the open build the private packs are not registered and their artwork
  // is not bundled, so their URLs are not warmed either.
  const urls = new Set<string>(FULL_MODELS ? mverSpriteUrls() : []);
  for (const model of BONGO_MODELS) {
    if (model.kind === "layered") {
      urls.add(model.base);
      for (const paw of Object.values(model.paws)) urls.add(paw);
    }
  }
  for (const name of EXACT.values()) urls.add(`${BASE}/keys/${name}.png`);
  for (let letter = 65; letter <= 90; letter += 1) {
    urls.add(`${BASE}/keys/Key${String.fromCharCode(letter)}.png`);
  }
  for (let digit = 0; digit <= 9; digit += 1) {
    urls.add(`${BASE}/keys/Num${digit}.png`);
  }
  urls.add(`${BASE}/keys/BackQuote.png`);
  for (const name of ARROWS.values()) urls.add(`${BASE}/arrows/${name}.png`);
  return [...urls];
}

/** Canvas size every BongoCat sprite is authored at. */
export const BONGO_CANVAS = { width: 612, height: 354 } as const;