import { useEffect, useMemo, type ReactNode } from "react";
import {
  allSpriteUrls,
  modelById,
  BONGO_CANVAS,
  type BongoModel,
  type BongoModelId,
} from "../lib/overlayAssets";
import { MVER_PACKS, mverKeyUrl, mverLeftUrl, type MverPack } from "../lib/mverFrames";
import type { OverlayAdjust } from "../lib/tauri";

/**
 * The BongoCat overlay character.
 *
 * Every sprite in every pack is authored on the *same* 612×354 canvas, so the
 * renderer is a stack of full-canvas transparent layers sharing one identical
 * box (`inset-0`, `w-full h-full`, `object-contain`, `transform-origin: 50% 50%`).
 * A pressed paw therefore lands on the exact pixel the artist drew it on.
 *
 * Three rules keep the hands readable, and they hold for both packs:
 *
 * 1. **One pose per hand, never two.** The hand is either resting or pressing —
 *    the pressing pose *replaces* the resting one, it is never drawn over it.
 *    That single rule is what removes the overlapping / ghosting second paw.
 * 2. **Never shake the character.** A click or a key press does not translate,
 *    scale or re-layout the stage, the body or the keyboard layer. The only node
 *    that follows the cursor is the mouse layer itself, with a clamped,
 *    whole-percent `translate3d` so it cannot drift or jitter.
 * 3. **Effects stay inside their hitbox.** The click feedback is the pressed
 *    button's own artwork, confined to that button — never a glow around the
 *    whole mouse, the canvas or the cat.
 */

export interface BongoCatProps {
  model?: BongoModelId;
  /** W3C codes currently held down, including `MouseLeft`-style entries. */
  pressed: Set<string>;
  pointer?: { x: number; y: number; dx?: number; dy?: number } | null;
  glowColor?: string;
  /** When on, the mouse layer follows the real cursor inside the mousepad. */
  showTrail?: boolean;
  /** Custom-mode override: a single image instead of the cat. */
  customUrl?: string;
  /** User position/scale adjustments; omitted fields use neutral defaults. */
  adjust?: OverlayAdjust;
  /** Extra classes for the sized wrapper. */
  className?: string;
}

const MOUSE_CODES = ["MouseLeft", "MouseRight", "MouseMiddle", "MouseX1", "MouseX2"];

/** Keys the desk model draws with the *left* paw (`arrows/*` artwork). */
const LEFT_HAND_CODES = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

type HandSide = "left" | "right";

/** Keyboard region of the desk pose, as a fraction of the canvas. */
const DESK_HOTSPOT = { left: 0.44, top: 0.52, width: 0.56, height: 0.48 } as const;

/** The mouse + resting paw on the mousepad, as fractions of the canvas. */
const MOUSE_BOX = { left: 0.1, top: 0.47, width: 0.16, height: 0.27 } as const;

/**
 * The two clickable regions of the mouse, as fractions *of the mouse box*.
 * They are the actual button hitboxes, so the highlight can never be larger than
 * the button it belongs to — no circle ever covers the whole mouse or the canvas.
 * Only left and right exist: the brief scopes the highlight to the primary and
 * secondary buttons.
 */
const MOUSE_BUTTONS = {
  MouseLeft: { left: 0.06, top: 0.2, width: 0.4, height: 0.58 },
  MouseRight: { left: 0.55, top: 0.2, width: 0.38, height: 0.58 },
} as const;

/**
 * How far the mouse layer may follow the cursor, in % of its own box. These are
 * hard limits: the offset is clamped to them *after* the delta term is added, so
 * the layer can never be dragged off the mousepad artwork.
 */
const TRACK_X_PERCENT = 6;
const TRACK_Y_PERCENT = 5;

/**
 * The Mver mousepad is wider than the split-paw one, so its mouse gets a longer,
 * separately clamped travel: 18 % of 104 px ≈ 19 px each way, still well inside
 * the pad — both pads leave at least 19 px of slack horizontally and 19 px
 * vertically around the 104×103 mouse canvas.
 */
const MVER_TRACK_X_PERCENT = 18;
const MVER_TRACK_Y_PERCENT = 12;

/**
 * Reference span the pixel `dx`/`dy` from the input hook are normalised against.
 * The hook reports raw pixels between throttled samples; dividing by a fixed
 * reference turns them into a screen-size-independent fraction, which is what
 * "normalized cursor delta" means here.
 */
const DELTA_REFERENCE_SPAN = 1920;

/** Gain applied to the normalized delta term. Bounded by clamping below. */
const DELTA_GAIN = 90;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finite(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Sanitised adjustment numbers, clamped to the exact bounds the Rust config
 * enforces so the in-app preview and the OBS Browser Source can never disagree
 * about an out-of-range value.
 */
function adjustNumbers(adjust?: OverlayAdjust) {
  return {
    offsetX: clamp(finite(adjust?.offsetX, 0), -60, 60),
    offsetY: clamp(finite(adjust?.offsetY, 0), -60, 60),
    scale: clamp(finite(adjust?.scale, 1), 0.4, 2.5),
    handOffsetX: clamp(finite(adjust?.handOffsetX, 0), -50, 50),
    handOffsetY: clamp(finite(adjust?.handOffsetY, 0), -50, 50),
    l2dOffsetX: clamp(finite(adjust?.l2dOffsetX, 0), -50, 50),
    l2dOffsetY: clamp(finite(adjust?.l2dOffsetY, 0), -50, 50),
    l2dScale: clamp(finite(adjust?.l2dScale, 1), 0.4, 2.5),
  };
}

/** Whole-canvas CSS transform (translate in % of the canvas + uniform scale). */
function wholeTransform(adjust?: OverlayAdjust): string {
  const a = adjustNumbers(adjust);
  return `translate(${a.offsetX}%, ${a.offsetY}%) scale(${a.scale})`;
}

/** Character-layer transform (`l2dOffset*` + `l2dScale`). */
function characterTransform(adjust?: OverlayAdjust): string {
  const a = adjustNumbers(adjust);
  return `translate(${a.l2dOffsetX}%, ${a.l2dOffsetY}%) scale(${a.l2dScale})`;
}

/** Typing-hand transform (`handOffset*`). */
function handTransform(adjust?: OverlayAdjust): string {
  const a = adjustNumbers(adjust);
  return `translate(${a.handOffsetX}%, ${a.handOffsetY}%)`;
}

/**
 * Clamped, whole-percent offset for the mouse layer.
 *
 * The offset has two bounded terms and **no accumulator**, so it can neither
 * drift nor oscillate:
 *
 * 1. *Position* — how far the cursor sits from screen centre (`pointer.x/y` are
 *    the hook's normalised 0..1 screen coordinates). This is what makes the paw
 *    lean toward the cursor and come back to rest when the cursor is centred.
 * 2. *Delta* — the normalised `dx`/`dy` between samples, which gives the paw its
 *    reaction to motion instead of only to absolute position.
 *
 * Both are clamped to the mousepad bounds and rounded to a whole percent. That
 * rounding is deliberate: a sub-pixel percentage made the sprite shimmer while
 * the cursor moved. Only the mouse layer ever reads this — the stage, the body
 * and the keyboard layer are never translated.
 */
function mouseOffset(
  pointer: { x: number; y: number; dx?: number; dy?: number } | null | undefined,
  enabled: boolean,
  maxX: number = TRACK_X_PERCENT,
  maxY: number = TRACK_Y_PERCENT,
): { x: number; y: number } {
  if (!enabled || !pointer) return { x: 0, y: 0 };

  const npx = clamp(pointer.x * 2 - 1, -1, 1);
  const npy = clamp(pointer.y * 2 - 1, -1, 1);

  const ndx = clamp((pointer.dx ?? 0) / DELTA_REFERENCE_SPAN, -1, 1);
  const ndy = clamp((pointer.dy ?? 0) / DELTA_REFERENCE_SPAN, -1, 1);

  return {
    x: clamp(Math.round(npx * maxX + ndx * DELTA_GAIN), -maxX, maxX),
    y: clamp(Math.round(npy * maxY + ndy * DELTA_GAIN), -maxY, maxY),
  };
}

/** Warms the HTTP cache so switching layers never shows a half-loaded frame. */
let warmed = false;
function warmSprites() {
  if (warmed || typeof window === "undefined") return;
  warmed = true;
  for (const url of allSpriteUrls()) {
    const image = new Image();
    image.decoding = "async";
    image.src = url;
  }
}

/**
 * Shared layer geometry. Every sprite is authored on the same 612×354 canvas, so
 * the base, the paws and the key layer must use one identical box: same inset,
 * same size, same `object-contain`, same `transform-origin`. Any divergence here
 * is what produced the wrist seam / offset paw.
 */
const layerStyle = {
  position: "absolute" as const,
  inset: 0,
  width: "100%",
  height: "100%",
  objectFit: "contain" as const,
  transformOrigin: "50% 50%",
};

function Stage({
  className,
  children,
  transform,
}: {
  className: string;
  children: ReactNode;
  transform?: string;
}) {
  return (
    <div
      className={`relative select-none overflow-hidden ${className}`}
      style={{ aspectRatio: `${BONGO_CANVAS.width} / ${BONGO_CANVAS.height}` }}
    >
      {/* The outer stage is never transformed, so no click or mouse move can
          shake it. User adjustments scale/translate the inner art only. */}
      <div
        className="relative h-full w-full"
        style={transform ? { transform, transformOrigin: "50% 50%" } : undefined}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * The mouse + its pressed-button highlight, for the split-paw pack.
 *
 * This is the *only* node that receives a pointer transform. The body, the desk
 * and the keyboard layer live outside it and never move for a mouse event.
 */
function MouseLayer({
  accent,
  pressed,
  track,
}: {
  accent: string;
  pressed: Set<string>;
  track: { x: number; y: number };
}) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute"
      style={{
        left: `${MOUSE_BOX.left * 100}%`,
        top: `${MOUSE_BOX.top * 100}%`,
        width: `${MOUSE_BOX.width * 100}%`,
        height: `${MOUSE_BOX.height * 100}%`,
        zIndex: 40,
        transform: `translate3d(${track.x}%, ${track.y}%, 0)`,
        transformOrigin: "50% 50%",
        willChange: "transform",
      }}
    >
      {(Object.keys(MOUSE_BUTTONS) as Array<keyof typeof MOUSE_BUTTONS>).map((code) => {
        const box = MOUSE_BUTTONS[code];
        const visible = pressed.has(code);
        return (
          <div
            key={code}
            className="absolute rounded-[2px] transition-opacity duration-75"
            style={{
              left: `${box.left * 100}%`,
              top: `${box.top * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
              opacity: visible ? 1 : 0,
              // Flat wash inside the button hitbox only — no glow, no halo, and
              // no shadow, so nothing bleeds past the region that is actually down.
              background: `${accent}b3`,
            }}
          />
        );
      })}
    </div>
  );
}

/**
 * The primary renderer: one **Mver bundle** — Bongo Cat or Umeru.
 *
 * The pack (`img/keyboard`, `img/standard`) already solved one-paw-per-press by
 * baking a finished pose into every frame sprite, and it keeps the resting pose
 * in a separate `*-up.png`. So each limb mounts **one** image at a time: the
 * frame for the newest held key, or the resting pose when nothing mapped is
 * down. Swapping the `src` of a single element is what makes two overlapping
 * paws physically impossible — and why there is no crossfade, since a fade
 * between two poses is exactly what reads as ghosting.
 *
 * The bundles are deliberately separate, because the pack ships two characters
 * that must never be drawn together. `mver` is Bongo Cat on the pack's white
 * line-art desk with his own cat paws; `umeru` is Umeru on the pack's
 * *photographed* desk with her own human hands. Mixing them — a cat's white body
 * on Umeru's photo desk with a bare human arm poking out — is the bug this
 * split fixes. Which art a model draws comes from `active.pack`, so the two can
 * never borrow each other's frames.
 *
 * The mouse is the one thing both characters share, and the click highlight is
 * an **overlay**: `mouse_left/right/side` are 104×103 like `mouse.png`, so they
 * are drawn *on top of* the mouse to light the button. They are not alternates
 * for it — swapping the mouse out for a bare glow is what made the mouse appear
 * to vanish on click.
 *
 * Bongo Cat's right paw is mounted **inside** the mouse layer, already resting on
 * the mouse, so the one transform that follows the cursor drags paw and mouse
 * together. A click only swaps that paw's pose (rest → press); no key ever pulls
 * it off the mouse, and there is no mousepad to sit on.
 */
function PackCat({
  active,
  pressed,
  pointer,
  showTrail,
  adjust,
  className,
}: {
  active: BongoModel;
  pressed: Set<string>;
  pointer?: { x: number; y: number; dx?: number; dy?: number } | null;
  showTrail: boolean;
  adjust?: OverlayAdjust;
  className: string;
}) {
  // `modelById` guarantees a pack for `kind: "pack"`; the fallback keeps the
  // component total instead of throwing mid-render.
  const pack: MverPack = active.pack ?? MVER_PACKS.mver;

  const { leftFrame, clicking } = useMemo(() => {
    let left: number | null = null;
    const codes = [...pressed];

    // Newest press that the pack has a frame for owns the pose. Keys without a
    // frame (F1, F3…F12, and anything outside the pack's key set) keep the
    // resting pose instead of blanking the hand.
    for (let index = codes.length - 1; index >= 0; index -= 1) {
      const code = codes[index];
      if (code.startsWith("Mouse")) continue;
      const found = pack.leftFrames[code];
      if (found === undefined) continue;
      left = found;
      break;
    }

    // The right paw never leaves the mouse: a mouse button is the only thing
    // that changes its pose, and it only swaps the resting pose for the click.
    const clicking =
      pressed.has("MouseLeft") ||
      pressed.has("MouseRight") ||
      pressed.has("MouseMiddle") ||
      pressed.has("MouseX1") ||
      pressed.has("MouseX2");

    return { leftFrame: left, clicking };
  }, [pressed, pack]);

  // Which key is lit under the paw. Independent of the paw: the keyboard still
  // lights up for a key the pack has a highlight for but no pose.
  const keyFrame = useMemo(() => {
    const codes = [...pressed];
    for (let index = codes.length - 1; index >= 0; index -= 1) {
      const code = codes[index];
      if (code.startsWith("Mouse")) continue;
      const found = pack.keyFrames[code];
      if (found !== undefined) return found;
    }
    return null;
  }, [pressed, pack]);

  /**
   * The button glows that are lit right now.
   *
   * Every lit button gets its own overlay, so a left+right chord shows both —
   * and the mouse underneath is always drawn, which is the point.
   */
  const glows = useMemo(() => {
    const lit: string[] = [];
    if (pressed.has("MouseLeft")) lit.push(pack.mouse.left);
    if (pressed.has("MouseRight")) lit.push(pack.mouse.right);
    if (pressed.has("MouseX1") || pressed.has("MouseX2")) lit.push(pack.mouse.side);
    return lit;
  }, [pressed, pack]);

  const track = mouseOffset(
    pointer,
    showTrail,
    MVER_TRACK_X_PERCENT,
    MVER_TRACK_Y_PERCENT,
  );

  const leftSrc = leftFrame === null ? pack.leftIdle : mverLeftUrl(pack, leftFrame);
  const rightSrc = pack.right ? (clicking ? pack.right.press : pack.right.idle) : null;

  // The character group holds the bust and (for Umeru) the raised hand. It is
  // drawn BEHIND the scene when the pack asks for it — Umeru's photo desk is
  // opaque only below its diagonal back edge, so it cuts her off there exactly
  // like the reference — and in front for Bongo Cat.
  const character = (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0"
      style={{
        zIndex: pack.bodyBehindScene ? 5 : 30,
        transform: characterTransform(adjust),
        transformOrigin: "50% 50%",
      }}
    >
      {pack.bodyBox ? (
        <div
          className="absolute"
          style={{
            left: `${pack.bodyBox.left * 100}%`,
            top: `${pack.bodyBox.top * 100}%`,
            width: `${pack.bodyBox.width * 100}%`,
            height: `${pack.bodyBox.height * 100}%`,
          }}
        >
          <img src={pack.body} alt="" draggable={false} className="h-full w-full object-contain" />
        </div>
      ) : (
        <img
          src={pack.body}
          alt=""
          draggable={false}
          className="h-full w-full object-contain"
          style={{
            filter: pack.bodyBehindScene
              ? undefined
              : "drop-shadow(0 8px 18px rgba(0,0,0,0.35))",
          }}
        />
      )}
      {pack.raise && (
        <div
          className="absolute"
          style={{
            left: `${pack.raise.box.left * 100}%`,
            top: `${pack.raise.box.top * 100}%`,
            width: `${pack.raise.box.width * 100}%`,
            height: `${pack.raise.box.height * 100}%`,
          }}
        >
          <img
            src={pack.raise.sprite}
            alt=""
            draggable={false}
            className="h-full w-full object-contain"
          />
        </div>
      )}
    </div>
  );

  return (
    <Stage className={className} transform={wholeTransform(adjust)}>
      {pack.bodyBehindScene && character}

      {/* The scene: desk and keyboard. */}
      <img
        src={pack.scene}
        alt={`Bongo Cat overlay (${active.label})`}
        draggable={false}
        className="pointer-events-none"
        style={{ ...layerStyle, zIndex: 10 }}
      />

      {/* Key highlight for the held key. Omitted entirely when nothing is down. */}
      {keyFrame !== null && (
        <img
          src={mverKeyUrl(pack, keyFrame)}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="pointer-events-none"
          style={{ ...layerStyle, zIndex: 20 }}
        />
      )}

      {!pack.bodyBehindScene && character}

      {/* The mouse follows the cursor — the only node that gets a transform, and
          the pieces resting on it (right paw / Umeru's mouse arm) are children
          of it, so they travel together. The mouse body is always mounted; the
          button glows stack on top of it. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute"
        style={{
          left: `${pack.mouseBox.left * 100}%`,
          top: `${pack.mouseBox.top * 100}%`,
          width: `${pack.mouseBox.width * 100}%`,
          height: `${pack.mouseBox.height * 100}%`,
          zIndex: 45,
          transform: `translate3d(${track.x}%, ${track.y}%, 0)`,
          transformOrigin: "50% 50%",
          willChange: "transform",
        }}
      >
        <img
          src={pack.mouse.idle}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-contain"
        />
        {glows.map((src) => (
          <img
            key={src}
            src={src}
            alt=""
            draggable={false}
            className="absolute inset-0 h-full w-full object-contain"
          />
        ))}

        {/* Umeru's mouse arm: box is measured in fractions of this mouse layer,
            so the hand stays on the mouse through the pointer lean. */}
        {pack.armMouse && (
          <div
            className="absolute"
            style={{
              left: `${pack.armMouse.box.left * 100}%`,
              top: `${pack.armMouse.box.top * 100}%`,
              width: `${pack.armMouse.box.width * 100}%`,
              height: `${pack.armMouse.box.height * 100}%`,
            }}
          >
            <img
              src={pack.armMouse.sprite}
              alt=""
              draggable={false}
              className="h-full w-full object-contain"
            />
          </div>
        )}

        {/* Bongo Cat's right paw, drawn above the mouse and its glows. Its box
            is the whole 612×354 canvas re-based on this 104×103 layer, so the
            paw lands on the pixel the artist drew it on while inheriting the
            lean. */}
        {pack.right && rightSrc && (
          <div
            className="pointer-events-none absolute"
            style={{
              left: `${pack.right.box.left * 100}%`,
              top: `${pack.right.box.top * 100}%`,
              width: `${pack.right.box.width * 100}%`,
              height: `${pack.right.box.height * 100}%`,
            }}
          >
            <img
              src={rightSrc}
              alt=""
              draggable={false}
              className="h-full w-full object-contain"
            />
          </div>
        )}
      </div>

      {/* Exactly one pose for the keyboard hand: the pressing frame OR the
          resting pose. Shifted by the hand offset control. */}
      {leftSrc && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            zIndex: 50,
            transform: handTransform(adjust),
            transformOrigin: "50% 50%",
          }}
        >
          <img
            src={leftSrc}
            alt=""
            draggable={false}
            className="pointer-events-none"
            style={layerStyle}
          />
        </div>
      )}
    </Stage>
  );
}

/** The split-paw pack: body + one pad per hand + one pressing paw. */
function LayeredCat({
  active,
  pressed,
  pointer,
  glowColor,
  showTrail,
  adjust,
  className,
}: {
  active: BongoModel;
  pressed: Set<string>;
  pointer?: { x: number; y: number; dx?: number; dy?: number } | null;
  glowColor?: string;
  showTrail: boolean;
  adjust?: OverlayAdjust;
  className: string;
}) {
  const accent = glowColor || "#2dd4bf";

  const { keyLayer, keySide } = useMemo(() => {
    let layer: string | null = null;
    let side: HandSide | null = null;
    const codes = [...pressed];
    // Newest press that has artwork owns the paw; the keyboard still lights up
    // for keys the pack has no sprite for (comma, semicolon, …).
    for (let index = codes.length - 1; index >= 0; index -= 1) {
      const code = codes[index];
      if (code.startsWith("Mouse")) continue;
      const sprite = active.keySprite(code);
      if (!sprite) continue;
      side = active.id === "desk" && LEFT_HAND_CODES.has(code) ? "left" : "right";
      layer = sprite;
      break;
    }
    return { keyLayer: layer, keySide: side };
  }, [pressed, active]);

  const keyDown = keySide !== null;
  const track = mouseOffset(pointer, showTrail);

  return (
    <Stage className={className} transform={wholeTransform(adjust)}>
      {/* Keyboard backlight: a soft accent wash under the keys on any press. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute transition-opacity duration-100"
        style={{
          left: `${(active.id === "desk" ? DESK_HOTSPOT.left : 0.42) * 100}%`,
          top: `${(active.id === "desk" ? DESK_HOTSPOT.top : 0.5) * 100}%`,
          width: `${(active.id === "desk" ? DESK_HOTSPOT.width : 0.58) * 100}%`,
          height: `${(active.id === "desk" ? DESK_HOTSPOT.height : 0.5) * 100}%`,
          background: `radial-gradient(ellipse at center, ${accent}1a 0%, transparent 70%)`,
          opacity: keyDown ? 1 : 0,
          zIndex: 10,
        }}
      />

      {/* Body + desk. The raised pads are deliberately NOT part of this layer,
          so a hand can never be painted twice. */}
      <img
        src={active.base}
        alt={`BongoCat (${active.id})`}
        draggable={false}
        className="pointer-events-none"
        style={{
          ...layerStyle,
          zIndex: 20,
          filter: "drop-shadow(0 8px 18px rgba(0,0,0,0.45))",
        }}
      />

      {/* A hand shows its resting pad OR its pressing paw — never both.
          The pad for the hand that is currently down is skipped here, and the
          key sprite below takes its place in the same coordinate space. */}
      {(["left", "right"] as const).map((side) => {
        const url = active.paws[side];
        if (!url || side === keySide) return null;
        return (
          <img
            key={side}
            src={url}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="pointer-events-none"
            style={{ ...layerStyle, zIndex: 25 }}
          />
        );
      })}

      {/* Exactly one pressing paw, in the same coordinate space as the base,
          so the wrist meets the body with no gap and no second hand. */}
      {keyLayer && (
        <img
          src={keyLayer}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="pointer-events-none"
          style={{ ...layerStyle, zIndex: 30 }}
        />
      )}

      {/* Mouse click: confined to the pressed button's own hitbox. */}
      <MouseLayer accent={accent} pressed={pressed} track={track} />
    </Stage>
  );
}

export function BongoCat({
  model,
  pressed,
  pointer,
  glowColor,
  showTrail = false,
  customUrl,
  adjust,
  className = "",
}: BongoCatProps) {
  const active = modelById(model);

  useEffect(warmSprites, []);

  // Custom mode replaces the cat with the uploaded states, most specific first.
  if (customUrl) {
    const anyDown = MOUSE_CODES.some((code) => pressed.has(code)) || pressed.size > 0;
    return (
      <Stage className={className} transform={wholeTransform(adjust)}>
        <img
          src={customUrl}
          alt="Custom overlay character"
          draggable={false}
          style={{ ...layerStyle, opacity: anyDown ? 1 : 0.94 }}
        />
      </Stage>
    );
  }

  return active.kind === "pack" ? (
    <PackCat
      active={active}
      pressed={pressed}
      pointer={pointer}
      showTrail={showTrail}
      adjust={adjust}
      className={className}
    />
  ) : (
    <LayeredCat
      active={active}
      pressed={pressed}
      pointer={pointer}
      glowColor={glowColor}
      showTrail={showTrail}
      adjust={adjust}
      className={className}
    />
  );
}