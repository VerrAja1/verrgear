#!/usr/bin/env node
/**
 * Regenerate `src-tauri/src/overlay_sprites.rs` from the artwork on disk.
 *
 * The local Browser Source endpoint (`overlay_stream`) serves these bytes straight
 * out of the binary, so a bundled build never has to find a `dist` folder or a
 * packed resource directory at runtime. Every `public/overlays/bongocat/**\/*.png`
 * is embedded with `include_bytes!`, keyed by its path below `overlays/bongocat`.
 *
 * The table is generated rather than hand-maintained because it has to stay in
 * lockstep with `src/lib/overlayAssets.ts`: when the pack gains a model (as the
 * Bongo Cat Mver frames in `mver/` did) a missing entry is a 404 inside OBS and
 * looks exactly like "the overlay is broken".
 *
 * Run with:  node tools/build_overlay_sprites.mjs
 */

import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artRoot = join(root, "public", "overlays", "bongocat");
const fullOutFile = join(root, "src-tauri", "src", "overlay_sprites.rs");
const openOutFile = join(
  root,
  "src-tauri",
  "src",
  "stubs",
  "overlay_sprites_open.rs",
);

/**
 * Sprite bundles derived from the third-party Bongo Cat Mver distribution
 * (`BONGOUMERUSOURCE/`). Their licence is unverified, so they are private to
 * the full build: the public repository carries only the Apache-2.0 artwork
 * (see `public/overlays/bongocat/NOTICE.md`), and `overlay_sprites_open.rs`
 * embeds exactly that.
 */
const PRIVATE_BUNDLES = ["mver/", "umeru/"];

const isOpenSprite = (name) => !PRIVATE_BUNDLES.some((b) => name.startsWith(b));

/** Every PNG below `dir`, as paths relative to `dir`, forward slashes, sorted. */
function walk(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walk(full, base));
    } else if (entry.toLowerCase().endsWith(".png")) {
      out.push(relative(base, full).split(sep).join("/"));
    }
  }
  return out;
}

const names = walk(artRoot).sort((a, b) => {
  // Group by folder, then by name, with numeric suffixes compared as numbers so
  // `hand/2.png` sorts before `hand/10.png` instead of after it.
  const [da, ...ra] = a.split("/");
  const [db, ...rb] = b.split("/");
  if (da !== db) return da.localeCompare(db);
  const na = ra.join("/");
  const nb = rb.join("/");
  return na.localeCompare(nb, "en", { numeric: true });
});

if (names.length === 0) {
  console.error(`[sprites] tidak ada PNG di ${artRoot}`);
  process.exit(1);
}

const rows = (names, prefix) =>
  names
    .map(
      (name) =>
        `    Sprite { name: ${JSON.stringify(name)}, bytes: include_bytes!("${prefix}public/overlays/bongocat/${name}") },`,
    )
    .join("\n");

/** Tests that hold for every variant: the table is well-formed and unescapable. */
const COMMON_TESTS = `    #[test]
    fn an_unknown_or_traversal_name_finds_nothing() {
        assert!(find("../secret.png").is_none());
        assert!(find("keys/../../cover.png").is_none());
        assert!(find("").is_none());
        assert!(find("keys/KeyZz.png").is_none());
    }`;

/** Tests that hold whenever the Mver character bundles are embedded. */
const PRO_PACK_TESTS = `    #[test]
    fn the_bongo_cat_and_umeru_packs_are_present() {
        // Bongo Cat — line-art desk with the arrows erased, cat body, cat paws.
        // The right paw rests on the mouse: exactly two poses (rest + click).
        assert!(find("mver/scene.png").is_some());
        assert!(find("mver/body.png").is_some());
        assert!(find("mver/left-up.png").is_some());
        assert!(find("mver/left/0.png").is_some());
        assert!(find("mver/left/49.png").is_some());
        assert!(find("mver/right/0.png").is_some());
        assert!(find("mver/right/1.png").is_some());
        assert!(find("mver/key/0.png").is_some());
        assert!(find("mver/mouse_left.png").is_some());
        // The human hand is Umeru's, never Bongo's.
        assert!(find("mver/hand/0.png").is_none());

        // Umeru — photo desk, cropped bust + raised arm from the Live2D atlas,
        // mouse arm riding the mouse layer, human hands (no cat paws).
        assert!(find("umeru/scene.png").is_some());
        assert!(find("umeru/body.png").is_some());
        assert!(find("umeru/raise.png").is_some());
        assert!(find("umeru/arm_mouse.png").is_some());
        assert!(find("umeru/left/0.png").is_some());
        assert!(find("umeru/key/0.png").is_some());
        assert!(find("umeru/mouse_left.png").is_some());
        assert!(find("umeru/paw/0.png").is_none());

        // No stale paths remain: the drawn mousepad, the hovering right paw and
        // the arrow-key poses / highlights are all retired with the arrow cluster.
        assert!(find("mver/pad.png").is_none());
        assert!(find("mver/right-up.png").is_none());
        assert!(find("mver/right/2.png").is_none());
        assert!(find("mver/right/3.png").is_none());
        assert!(find("mver/key/50.png").is_none());
        assert!(find("mver/key/53.png").is_none());
        assert!(find("mver/mousebg.png").is_none());
        assert!(find("mver/keyboard/0.png").is_none());
        assert!(find("mver/paw/0.png").is_none());
    }`;

function fileBody({ names, header, extraTests, prefix }) {
  return `//! Embedded BongoCat sprite bytes for the local Browser Source endpoint.
//!
//! The desktop overlay loads these PNGs from \`public/\` over HTTP, which only
//! works because Vite is serving them. A bundled build has no \`dist\` on disk and
//! a packed resource directory is one more thing to get wrong at runtime, so the
//! bytes are compiled into the binary instead. They are the same unmodified
//! files: \`overlay_sprites::find\` is keyed by the path below \`overlays/bongocat\`.
//!
//! ${header}
//!
//! GENERATED FILE — do not edit by hand. Regenerate with
//! \`node tools/build_overlay_sprites.mjs\` after changing the artwork or running
//! \`tools/build_mver_assets.mjs\`. ${names.length} sprites are embedded.

pub struct Sprite {
    /// Path below \`public/overlays/bongocat\`, using forward slashes.
    pub name: &'static str,
    pub bytes: &'static [u8],
}

pub static SPRITES: &[Sprite] = &[
${rows(names, prefix)}
];

/// The sprite bytes for a request path, or \`None\` when the name is unknown.
///
/// Matching is an exact lookup in the table above, so a caller can never reach a
/// file outside the vendored artwork with \`..\` or an absolute path.
pub fn find(name: &str) -> Option<&'static [u8]> {
    SPRITES.iter().find(|sprite| sprite.name == name).map(|sprite| sprite.bytes)
}

pub fn names() -> Vec<&'static str> {
    SPRITES.iter().map(|sprite| sprite.name).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_sprite_is_a_png_and_no_name_is_duplicated() {
        let mut seen = std::collections::HashSet::new();
        for sprite in SPRITES {
            assert!(seen.insert(sprite.name), "duplicate sprite {}", sprite.name);
            assert!(
                sprite.bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]),
                "{} is not a PNG",
                sprite.name
            );
            assert!(!sprite.bytes.is_empty());
        }
    }

    #[test]
    fn the_two_covers_and_a_sample_key_are_present() {
        assert!(find("cover-classic.png").is_some());
        assert!(find("cover-desk.png").is_some());
        assert!(find("keys/KeyA.png").is_some());
        assert!(find("keys/Space.png").is_some());
        assert!(find("arrows/UpArrow.png").is_some());
    }

${extraTests}
    ${COMMON_TESTS}
}
`;
}

// --- Full variant: every sprite on disk (private tree, compiled with --features pro).
const fullFile = fileBody({
  names,
  prefix: "../../",
  header:
    "Full build: embeds every bundle on disk, including the private Mver\n//! character packs (`mver/`, `umeru/`). This file is NOT part of the public\n//! repository — only the open variant below is.",
  extraTests: PRO_PACK_TESTS,
});

// --- Open variant: Apache-2.0 artwork only. This is the tracked public file.
const openNames = names.filter(isOpenSprite);
if (openNames.length === 0) {
  console.error(`[sprites] tidak ada PNG publik di ${artRoot}`);
  process.exit(1);
}
const openFile = fileBody({
  names: openNames,
  // The open variant lives in src/stubs/, one level deeper than the full one.
  prefix: "../../../",
  header:
    "Open-core build: embeds only the Apache-2.0 artwork from ayangweb/BongoCat\n//! (see public/overlays/bongocat/NOTICE.md). The Mver character bundles are\n//! private to the full build and are not part of the public repository.",
  extraTests: `    #[test]
    fn the_private_mver_bundles_are_absent() {
        assert!(find("mver/scene.png").is_none());
        assert!(find("umeru/scene.png").is_none());
    }`,
});

mkdirSync(dirname(openOutFile), { recursive: true });
writeFileSync(fullOutFile, fullFile, "utf8");
writeFileSync(openOutFile, openFile, "utf8");
console.log(
  `[sprites] ${names.length} sprite (penuh) -> src-tauri/src/overlay_sprites.rs; ` +
    `${openNames.length} sprite (open) -> src-tauri/src/stubs/overlay_sprites_open.rs`,
);