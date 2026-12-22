"""
Give each BongoCat model one hand per side, by splitting the raised paws' pink
toe beans off the cover art into per-hand layers.

Why beans and not the whole paw: the black arch around a pad is not a separate
object — it runs into the cat's own back outline, so clipping, masking or
filling it tears the silhouette (that is what produced the grey rectangle in the
earlier attempt). What makes the shape read as a second hand is the pink pad,
and each pad sits on flat white body with white on every side, so replacing it
with body white is invisible.

Splitting per hand matters for the two-pad `desk` model: one shared bean layer
would blank the idle hand's pad whenever the other hand pressed a key.

Source art, byte-for-byte unchanged:
  cover-classic.png   upstream standard/cover.png   (one raised pad  -> right)
  cover-desk.png      upstream keyboard/cover.png   (two raised pads -> left + right)

Output per model, all 612x354 RGBA in the same coordinate space as every other
sprite, under public/overlays/bongocat/paw/:
  <model>-base.png           cover with every toe bean filled to body white
  <model>-paws-left.png      only that hand's beans, transparent elsewhere
  <model>-paws-right.png     only that hand's beans, transparent elsewhere

Exactly one pose per hand is mounted at a time:
  hand idle    -> <model>-paws-<side>
  hand pressing-> keys/<Code>.png  (or arrows/<Code>.png on desk)
The base is shared, so two paws can never both be visible for the same hand.

The proof asserts base under every paw layer reproduces the original cover pixel
for pixel, which is what guarantees the idle frame did not change.
"""

from __future__ import annotations

from collections import deque
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public" / "overlays" / "bongocat"
OUT_DIR = PUBLIC / "paw"

W, H = 612, 354

MODELS = [
    ("classic", PUBLIC / "cover-classic.png"),
    ("desk", PUBLIC / "cover-desk.png"),
]

PINK_MIN_R = 165
PINK_MIN_SPREAD = 12
EDGE_GROW = 2
MIN_PAD_PX = 80

# Each toe bean is its own blob, so beans are grouped into pads by dilating the
# pink mask until a pad's beans fuse. Pads sit hundreds of px apart, so this
# merges beans within one pad without ever joining two hands.
MERGE_RADIUS = 16


def is_pink(p) -> bool:
    r, g, b, a = p
    if a <= 200 or r < PINK_MIN_R:
        return False
    return (r - g) >= PINK_MIN_SPREAD and (r - b) >= PINK_MIN_SPREAD


def pinkish(p) -> bool:
    r, g, b, a = p
    return a > 40 and (r - g) >= 6 and (r - b) >= 6 and r > 150


def is_white(p) -> bool:
    r, g, b, a = p
    return a > 200 and r > 195 and g > 195 and b > 195


def is_ink(p) -> bool:
    r, g, b, a = p
    return a > 200 and r < 150 and g < 150 and b < 150


def grow(mask: bytearray, rounds: int) -> bytearray:
    for _ in range(rounds):
        nxt = bytearray(mask)
        for y in range(H):
            row = y * W
            for x in range(W):
                if mask[row + x]:
                    continue
                if (
                    (x > 0 and mask[row + x - 1])
                    or (x < W - 1 and mask[row + x + 1])
                    or (y > 0 and mask[row - W + x])
                    or (y < H - 1 and mask[row + W + x])
                ):
                    nxt[row + x] = 1
        mask = nxt
    return mask


def components(mask: bytearray) -> list[list[int]]:
    seen = bytearray(W * H)
    out: list[list[int]] = []
    for start in range(W * H):
        if not mask[start] or seen[start]:
            continue
        comp: list[int] = []
        q = deque([start])
        seen[start] = 1
        while q:
            i = q.popleft()
            comp.append(i)
            x, y = i % W, i // W
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if 0 <= nx < W and 0 <= ny < H:
                    j = ny * W + nx
                    if mask[j] and not seen[j]:
                        seen[j] = 1
                        q.append(j)
        if len(comp) >= MIN_PAD_PX:
            out.append(comp)
    return out


def pad_groups(pink: bytearray) -> list[list[int]]:
    """Group individual toe beans into whole pads, one group per hand."""
    merged = grow(bytearray(pink), MERGE_RADIUS)
    groups: list[list[int]] = []
    for blob in components(merged):
        beans = [i for i in blob if pink[i]]
        if len(beans) >= MIN_PAD_PX:
            groups.append(beans)
    return groups


def split(name: str, cover: Path) -> None:
    img = Image.open(cover).convert("RGBA")
    if img.size != (W, H):
        raise SystemExit(f"{name}: expected {W}x{H}, got {img.size}")
    src = img.load()

    pink = bytearray(W * H)
    for y in range(H):
        row = y * W
        for x in range(W):
            if is_pink(src[x, y]):
                pink[row + x] = 1

    comps = pad_groups(pink)
    if not comps:
        raise SystemExit(f"{name}: no toe beans found — wrong cover?")

    comps.sort(key=lambda c: sum(i % W for i in c) / len(c))
    sides = ["right"] if len(comps) == 1 else ["left", "right"]
    if len(comps) != len(sides):
        raise SystemExit(f"{name}: expected 1 or 2 pads, found {len(comps)}")

    base = img.copy()
    bpx = base.load()
    all_sweep = bytearray(W * H)
    layers: dict[str, Image.Image] = {}

    for side, comp in zip(sides, comps):
        own = bytearray(W * H)
        for i in comp:
            own[i] = 1
        own = grow(own, EDGE_GROW)
        # Never sweep ink: the arch and the cat's outline stay exactly as drawn.
        for i in range(W * H):
            if own[i] and is_ink(src[i % W, i // W]):
                own[i] = 0

        layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        lpx = layer.load()
        for i in range(W * H):
            if not own[i]:
                continue
            x, y = i % W, i // W
            s = src[x, y]
            lpx[x, y] = s
            bpx[x, y] = (255, 255, 255, s[3])
            all_sweep[i] = 1
        layers[side] = layer

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    base.save(OUT_DIR / f"{name}-base.png")
    for side, layer in layers.items():
        layer.save(OUT_DIR / f"{name}-paws-{side}.png")

    # Idle frame must be byte-identical to the original cover.
    proof = base.copy()
    for layer in layers.values():
        proof.alpha_composite(layer)
    qpx = proof.load()
    diff = 0
    worst = 0
    for y in range(H):
        for x in range(W):
            a, b = src[x, y], qpx[x, y]
            d = max(abs(a[i] - b[i]) for i in range(4))
            if d:
                diff += 1
                worst = max(worst, d)

    leftover = sum(1 for y in range(H) for x in range(W) if pinkish(bpx[x, y]))

    print(
        f"{name:8s} pads {len(comps)} ({', '.join(sides)})  swept {sum(all_sweep):4d} px  "
        f"leftover-pink {leftover}  idle-proof diff {diff} (max {worst})"
    )
    if diff:
        raise SystemExit(f"{name}: idle recomposition is not exact — refusing to ship")
    if leftover:
        raise SystemExit(f"{name}: {leftover} pink px survived — refusing to ship")


def main() -> None:
    for name, cover in MODELS:
        if not cover.exists():
            raise SystemExit(f"missing source art: {cover}")
        split(name, cover)
    print(f"\nwrote layers to {OUT_DIR}")


if __name__ == "__main__":
    main()