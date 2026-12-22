# BongoCat overlay assets

These sprites are the artwork that ships with **BongoCat** by ayangweb, recovered
from the `standard` and `keyboard` models so VERR GEAR can draw a reactive cat
overlay with no Live2D runtime, no network access and no upload step.

- Upstream: <https://github.com/ayangweb/BongoCat>
- Commit: `47a73ed1765b13fdd674ec356d51b5b16a6b5a5b` (2026-10-28)
- License: Apache License 2.0 — full text in `LICENSE-APACHE-2.0.txt`

## What was taken, and what was changed

| File | Origin | Change |
| --- | --- | --- |
| `cover-classic.png` | `resources/models/standard/resources/cover.png` | Renamed only. |
| `cover-desk.png` | `resources/models/keyboard/resources/cover.png` | Renamed only. |
| `keys/*.png` | `resources/models/standard/resources/left-keys/*.png` | Renamed only (file names are the upstream names). |
| `arrows/*.png` | `resources/models/keyboard/resources/right-keys/*.png` | Renamed only. |

No pixels were edited. The sprites are used unmodified: `cover-*.png` is the cat
at rest and each `keys/*.png` / `arrows/*.png` is a full-canvas transparent
layer that paints the paw against the pressed key plus that key's highlight.

## Derived layers in `paw/`

`paw/` holds layers derived from the two covers by
`tools/split_bongocat_paw.py`. They are **not** redistributed upstream art in
their own right; each is a straight copy of a region of the cover above.

| File | Derivation |
| --- | --- |
| `classic-base.png` | `cover-classic.png` with the right hand's pink pad filled to body white. |
| `classic-paws-right.png` | The right hand's pink pad, lifted out of `cover-classic.png` verbatim. |
| `desk-base.png` | `cover-desk.png` with both hands' pink pads filled to body white. |
| `desk-paws-left.png` | The left hand's pink pad, lifted out of `cover-desk.png` verbatim. |
| `desk-paws-right.png` | The right hand's pink pad, lifted out of `cover-desk.png` verbatim. |

Only the toe-bean pixels are moved, and the fill colour is the body's own flat
white, so nothing is redrawn and no outline is touched. Upstream's raised pad is
not a separate object — its black arch continues into the cat's back outline —
which is why the pad is split at the beans: those are what make the shape read
as a second hand. The script asserts that base composited under the pad layers
reproduces the original cover pixel for pixel, and refuses to write the files if
that ever stops being true.

The renderer mounts one pad **or** one pressing paw per hand, so a key press can
never leave two paws on the same arm.

Note that the upstream `standard` and `keyboard` models ship byte-identical
`left-keys` artwork apart from `AltRight.png`, which differs by a single pixel
of paw position. VERR GEAR therefore keeps one shared `keys/` set for both
covers rather than duplicating 53 files; the difference is not visible at any
render size the overlay supports.

## Why Apache 2.0 attribution lives here

Apache 2.0 section 4 requires that recipients of a derivative work receive a copy
of the license and notice of any modified files. The files above are
redistributed unmodified under new names inside a packaged application, so the
license text is bundled beside them and this file records the provenance.